// Launch BRIT on Pump.fun, paired with SOL, from the treasury wallet.
//
// The treasury is the coin's creator, so Pump.fun's creator fee on every trade lands in its creator
// vault: on the bonding curve and, once Pump.fun graduates the coin by itself, on PumpSwap. The
// keeper collects that SOL each cycle, swaps it to tGBP and pays holders. Pump.fun sets the creator
// fee rate (it varies with market cap); a SOL-paired coin cannot choose its own.
const { PublicKey, Keypair, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = require('@solana/spl-token');
const config = require('./config');

const MIN_SOL_TO_LAUNCH = 0.1;
const PROBE_LAMPORTS = LAMPORTS_PER_SOL / 2; // quote size used to test tGBP liquidity

async function preflight() {
  const chain = require('./chain');
  const pump = require('./pump');
  const out = { ready: false, problems: [], warnings: [], checks: {} };
  const problem = (m) => out.problems.push(m);
  let conn;
  try { conn = chain.conn(); out.checks.rpc = { ok: true, slot: await conn.getSlot() }; }
  catch (e) { out.checks.rpc = { ok: false, error: e.message }; problem('RPC unreachable'); return out; }

  // Same shape as the real holder snapshot (token accounts filtered by mint), against a mint that
  // doesn't exist, so it returns nothing and costs the RPC next to nothing.
  try {
    const probe = Keypair.generate().publicKey.toBase58();
    for (const [programId, extra] of [[TOKEN_2022_PROGRAM_ID, []], [TOKEN_PROGRAM_ID, [{ dataSize: 165 }]]]) {
      await conn.getProgramAccounts(programId, { filters: [{ memcmp: { offset: 0, bytes: probe } }, ...extra], dataSlice: { offset: 0, length: 0 } });
    }
    out.checks.rpc.holderScans = true;
  } catch (e) {
    out.checks.rpc.holderScans = false;
    out.checks.rpc.holderScanError = String(e.message || e).slice(0, 200);
    problem('RPC_URL does not allow holder scans (getProgramAccounts): ' + out.checks.rpc.holderScanError);
  }

  try {
    const global = await pump.online().fetchGlobal();
    out.checks.venue = { ok: true, venue: 'Pump.fun', quote: 'SOL', initialized: !!global.initialized };
  } catch (e) { out.checks.venue = { ok: false, error: e.message }; problem('Pump.fun program state could not be read: ' + e.message); }

  // The payout coin: it has to exist, be the mint we expect, and be buyable with SOL at a fair price.
  try {
    const info = await chain.mintInfo(config.gbpMint);
    const acc = await conn.getParsedAccountInfo(new PublicKey(config.gbpMint));
    const parsed = acc.value?.data?.parsed?.info || {};
    out.checks.gbp = {
      ok: true, mint: config.gbpMint, symbol: config.gbpSymbol, official: config.gbpMint === config.OFFICIAL_TGBP_MINT,
      decimals: info.decimals, program: info.programId.equals(TOKEN_PROGRAM_ID) ? 'SPL' : 'Token-2022', extensions: info.extensions,
      supply: Number(info.supply) / 10 ** info.decimals, freezeAuthority: parsed.freezeAuthority || null,
    };
    if (!out.checks.gbp.official) out.warnings.push('GBP_MINT is not the tGBP mint this build expects. Check it against the issuer before launching.');
    if (parsed.freezeAuthority) out.warnings.push(`${config.gbpSymbol}'s issuer can freeze token accounts. A frozen holder is skipped, not paid.`);
  } catch (e) { out.checks.gbp = { ok: false, error: e.message }; problem(`${config.gbpSymbol} mint not found: ${e.message}`); }

  try {
    const q = await pump.quote(String(PROBE_LAMPORTS));
    const impact = pump.impactBps(q);
    const dec = out.checks.gbp?.decimals ?? 6;
    out.checks.swap = {
      ok: Number(q.outAmount) > 0 && impact <= config.maxSwapImpactBps, probeSol: PROBE_LAMPORTS / LAMPORTS_PER_SOL,
      gbpOut: Number(q.outAmount) / 10 ** dec, impactBps: impact, limitBps: config.maxSwapImpactBps,
      route: (q.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean).join(' → '),
    };
    if (!(Number(q.outAmount) > 0)) problem(`No SOL → ${config.gbpSymbol} route on Jupiter right now`);
    else if (impact > config.maxSwapImpactBps) problem(`Swapping ${PROBE_LAMPORTS / LAMPORTS_PER_SOL} SOL to ${config.gbpSymbol} moves the price ${(impact / 100).toFixed(2)}% (limit ${(config.maxSwapImpactBps / 100).toFixed(2)}%): the Solana pools are too thin for payouts right now`);
  } catch (e) { out.checks.swap = { ok: false, error: e.message }; problem(`Jupiter SOL → ${config.gbpSymbol} quote failed: ${e.message}`); }

  try {
    const kp = chain.treasury();
    const sol = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
    out.checks.treasury = { address: kp.publicKey.toBase58(), sol };
    if (out.checks.gbp?.ok) out.checks.treasury.gbp = Number(await chain.gbpBalance(kp.publicKey)) / 10 ** out.checks.gbp.decimals;
    if (sol < MIN_SOL_TO_LAUNCH) problem(`Treasury needs at least ${MIN_SOL_TO_LAUNCH} SOL (has ${sol.toFixed(4)})`);
  } catch (e) { out.checks.treasury = { error: e.message }; problem(e.message); }

  if (config.tokenMint) problem('Already launched: ' + config.tokenMint);
  out.ready = out.problems.length === 0;
  return out;
}

async function launch({ uri, name = config.brand.name, symbol = config.brand.ticker }) {
  const runtime = require('./runtime');
  if (config.tokenMint) throw new Error('Already launched: ' + config.tokenMint);
  const c = await require('./pump').createCoin({ name, symbol, uri });
  const result = { venue: 'pumpfun', quote: 'SOL', ...c, uri, launchedAt: Date.now() };
  await runtime.saveLaunch(result);
  return result;
}

module.exports = { preflight, launch };
