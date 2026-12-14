// Pump.fun + Jupiter: everything Britcoin needs from them.
//
//   BRIT launches on Pump.fun paired with SOL, with the treasury as its creator. Every trade pays
//   Pump.fun's creator fee into the treasury's creator vault: on the bonding curve first and, after
//   Pump.fun graduates the coin by itself, on PumpSwap. Each cycle the keeper collects both vaults
//   (the fees arrive as plain SOL) and swaps what it collected to tGBP on Jupiter.
const { PublicKey, Keypair, Transaction, VersionedTransaction, ComputeBudgetProgram, sendAndConfirmTransaction } = require('@solana/web3.js');
const { NATIVE_MINT } = require('@solana/spl-token');
const bs58 = require('bs58').default || require('bs58');
const config = require('./config');

const sdk = () => require('@pump-fun/pump-sdk');
const micro = (d) => Number(process.env.PRIORITY_MICROLAMPORTS || d);
const EMPTY = /empty|zero|nothing|insufficient|0x1771|no fee/i; // an empty vault is not an error

let cached = null;
function online() {
  const chain = require('./chain');
  const conn = chain.conn();
  if (!cached || cached.conn !== conn) cached = { conn, o: new (sdk().OnlinePumpSdk)(conn) };
  return cached.o;
}

// Where the coin trades now. Pump.fun graduates coins to PumpSwap on its own; nothing to trigger.
async function curveState() {
  const out = { stage: 'none', actions: [], venue: 'pumpfun' };
  if (!config.tokenMint) return out;
  const bc = await online().fetchBondingCurve(new PublicKey(config.tokenMint)).catch(() => null);
  if (!bc) return out;
  const sold = bc.tokenTotalSupply.sub(bc.realTokenReserves);
  out.stage = bc.complete ? 'graduated' : 'curve';
  out.progress = bc.complete ? 1 : Math.min(1, Number(sold.muln(10000).div(bc.tokenTotalSupply).toString()) / 10000 / 0.8);
  return out;
}

// SOL waiting in the treasury's creator vaults (bonding curve + PumpSwap), in lamports.
async function vaultLamports(creator) {
  return BigInt((await online().getCreatorVaultBalanceBothPrograms(creator)).toString());
}

// Collect both creator vaults into the treasury wallet. Returns the lamports that arrived.
async function collectFees() {
  const chain = require('./chain');
  const payer = chain.treasury();
  const waiting = await vaultLamports(payer.publicKey);
  const out = { waiting: waiting.toString(), claimed: '0', sig: null };
  if (waiting < BigInt(Math.round(config.minClaimSol * 1e9))) return out;
  const ixs = await online().collectCoinCreatorFeeInstructions(payer.publicKey, payer.publicKey);
  if (!ixs.length) return out;
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: micro(50_000) }),
    ...ixs,
  );
  try {
    out.sig = await sendAndConfirmTransaction(chain.conn(), tx, [payer], { commitment: 'confirmed' });
    out.claimed = waiting.toString();
  } catch (e) {
    if (!EMPTY.test(e.message || '')) throw e;
  }
  return out;
}

// --- SOL -> tGBP -------------------------------------------------------------------------------------
async function jup(path, body) {
  const base = config.jupApiKey ? 'https://api.jup.ag/swap/v1' : 'https://lite-api.jup.ag/swap/v1';
  const headers = { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(config.jupApiKey ? { 'x-api-key': config.jupApiKey } : {}) };
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(`Jupiter ${path.split('?')[0]}: ${j.error || res.status}`);
  return j;
}

const quote = (lamports) => jup(`/quote?inputMint=${NATIVE_MINT.toBase58()}&outputMint=${config.gbpMint}&amount=${lamports}&slippageBps=${config.swapSlippageBps}&restrictIntermediateTokens=true`);
const impactBps = (q) => Math.round(Number(q.priceImpactPct || 0) * 10000);

/**
 * How much of the claimed-but-unswapped fees to swap now. Pure, so it can be tested.
 *   carry:   lamports claimed from Pump.fun and not yet swapped
 *   balance: the treasury's SOL right now
 * Returns { amount, skim }: swap `amount`, keep `skim` as gas. Whatever is left stays in the carry.
 */
function swapPlan(carry, balance, c = config) {
  const L = (sol) => BigInt(Math.round(sol * 1e9));
  carry = BigInt(carry); balance = BigInt(balance);
  if (carry <= 0n) return { amount: 0n, skim: 0n };
  const skim = balance - carry < L(c.gasFloorSol) ? (carry * BigInt(c.gasSkimBps)) / 10_000n : 0n;
  let amount = carry - skim;
  const spare = balance - L(c.minTreasurySol) - 5_000_000n; // never swap the SOL that pays for payouts
  if (amount > spare) amount = spare;
  if (amount > L(c.maxSwapSol)) amount = L(c.maxSwapSol);
  if (amount < L(c.minSwapSol)) return { amount: 0n, skim: 0n };
  return { amount, skim };
}

// Quote and sign (but don't send) a swap of `lamports` of the treasury's SOL to tGBP, so its signature
// can be saved first. Throws when the pools are too thin for this size; the SOL then stays in the
// carry and is tried again next cycle.
async function buildSwap(lamports) {
  const chain = require('./chain');
  const payer = chain.treasury();
  const q = await quote(lamports.toString());
  const impact = impactBps(q);
  if (impact > config.maxSwapImpactBps) throw new Error(`price impact ${(impact / 100).toFixed(2)}% is above the ${(config.maxSwapImpactBps / 100).toFixed(2)}% limit`);
  const built = await jup('/swap', {
    quoteResponse: q, userPublicKey: payer.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 2_000_000, priorityLevel: 'high' } },
  });
  const tx = VersionedTransaction.deserialize(Buffer.from(built.swapTransaction, 'base64'));
  tx.sign([payer]);
  return { tx, sig: bs58.encode(tx.signatures[0]), lastValidBlockHeight: built.lastValidBlockHeight, gbpOut: String(q.outAmount), impactBps: impact };
}

// 'ok' | 'failed' | 'unknown'
async function sendSwap(built) {
  const chain = require('./chain');
  const conn = chain.conn();
  try {
    await conn.sendRawTransaction(built.tx.serialize(), { skipPreflight: false, maxRetries: 3 });
    const conf = await conn.confirmTransaction({ signature: built.sig, blockhash: built.tx.message.recentBlockhash, lastValidBlockHeight: built.lastValidBlockHeight }, 'confirmed');
    return conf.value.err ? 'failed' : 'ok';
  } catch {
    return chain.signatureOutcome(built.sig, built.lastValidBlockHeight).catch(() => 'unknown');
  }
}

// --- launch ------------------------------------------------------------------------------------------
async function createCoin({ name, symbol, uri }) {
  const chain = require('./chain');
  const treasury = chain.treasury();
  const mint = Keypair.generate();
  const ix = await sdk().PUMP_SDK.createV2Instruction({
    mint: mint.publicKey, name, symbol, uri, creator: treasury.publicKey, user: treasury.publicKey, mayhemMode: false,
  });
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: micro(50_000) }),
    ix,
  );
  const sig = await sendAndConfirmTransaction(chain.conn(), tx, [treasury, mint], { commitment: 'confirmed' });
  return { sig, tokenMint: mint.publicKey.toBase58(), bondingCurve: sdk().bondingCurvePda(mint.publicKey).toBase58() };
}

module.exports = { online, curveState, vaultLamports, collectFees, quote, impactBps, swapPlan, buildSwap, sendSwap, createCoin };
