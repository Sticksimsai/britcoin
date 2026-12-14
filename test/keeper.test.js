// Runs the real keeper against an in-memory fake chain and a temp JSON store.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

process.env.TOKEN_MINT = 'FakeMint111111111111111111111111111111111111';
process.env.DATA_FILE = path.join(os.tmpdir(), `britcoin-test-${process.pid}.json`);
process.env.DATABASE_URL = '';
process.env.MIN_PAYOUT_GBP = '0.000001';
process.env.MIN_PAYOUT_NEW_ATA_GBP = '0.000001';

const SOL = 1_000_000_000n;
const ledger = { treasury: 0n, wallets: {}, sent: [], failNext: false, landed: new Set(), lamports: 5n * SOL, vault: SOL, swaps: [], swapOutcome: 'ok', frozen: new Set() };
const holders = [{ wallet: 'A', balance: 600n }, { wallet: 'B', balance: 300n }, { wallet: 'C', balance: 100n }];
const fake = {
  treasury: () => ({ publicKey: { toBase58: () => 'T' } }),
  solLamports: async () => ledger.lamports,
  maintainPool: async () => fakePump.curveState(),
  solBalance: async () => ledger.sol ?? 1,
  snapshotHolders: async () => ({ holders, decimals: 6, supply: 1000n }),
  mintInfo: async () => ({ decimals: 8 }),
  gbpBalance: async () => ledger.treasury,
  gbpAtaSet: async (ws) => new Set(ws),
  buildGbpBatch: async (items) => {
    if (items.some((it) => ledger.frozen.has(it.wallet))) throw new Error('account frozen');
    return fake.sign(items);
  },
  sign: (items) => ({ items, sig: 'sig' + ledger.sent.length + Math.random().toString(36).slice(2, 6), lastValidBlockHeight: 1 }),
  submit: async (b) => {
    if (ledger.failNext) { ledger.failNext = false; throw new Error('rpc down'); }
    for (const it of b.items) { ledger.treasury -= BigInt(it.amount); ledger.wallets[it.wallet] = (ledger.wallets[it.wallet] || 0n) + BigInt(it.amount); }
    ledger.sent.push(b.sig); ledger.landed.add(b.sig); return b.sig;
  },
  signatureOutcome: async (sig) => (ledger.landed.has(sig) ? 'ok' : 'failed'),
};
require.cache[require.resolve('../src/chain')] = { id: 'chain', filename: 'chain', loaded: true, exports: fake };

// Pump.fun and Jupiter, faked: each cycle 1 SOL of fees is waiting, and a swap turns it into 1,000,000 tGBP units.
const realPump = require('../src/pump');
const fakePump = {
  swapPlan: realPump.swapPlan,
  curveState: async () => ({ stage: 'curve', progress: 0.4, actions: [] }),
  collectFees: async () => {
    if (!ledger.vault) return { waiting: '0', claimed: '0', sig: null };
    const v = ledger.vault; ledger.lamports += v; ledger.vault = ledger.refill ?? SOL;
    return { waiting: v.toString(), claimed: v.toString(), sig: 'feeSig' };
  },
  buildSwap: async (lamports) => {
    if (ledger.thin) throw new Error('price impact 4.00% is above the 1.50% limit');
    return { sig: 'swap' + ledger.swaps.length + Math.random().toString(36).slice(2, 6), lastValidBlockHeight: 1, lamports, impactBps: 10 };
  },
  sendSwap: async (b) => {
    if (ledger.swapOutcome === 'ok') { ledger.lamports -= b.lamports; ledger.treasury += b.lamports / 1000n; ledger.swaps.push(b.lamports); ledger.landed.add(b.sig); }
    return ledger.swapOutcome;
  },
};
require.cache[require.resolve('../src/pump')] = { id: 'pump', filename: 'pump', loaded: true, exports: fakePump };

const store = require('../src/store');
const keeper = require('../src/keeper');
const config = require('../src/config');
const D = require('../src/distribution');

test('cycle pays pro-rata and never runs twice in one slot', async () => {
  await store.init();
  const r = await keeper.runCycle();
  assert.equal(r.cycle, 1);
  assert.deepEqual(await keeper.runCycle(), { skipped: 'cycle already run' });
  assert.equal(ledger.wallets.A, 600000n);
  assert.equal(ledger.wallets.B, 300000n);
  assert.equal(ledger.wallets.C, 100000n);
  const s = await store.read();
  assert.equal(s.cycles[0].status, 'done');
  assert.equal(s.totals.distributed, '1000000');
});

test('failed send is credited back and paid next cycle', async () => {
  ledger.failNext = true;
  await keeper.runCycle({ force: true });
  let s = await store.read();
  assert.equal(s.accounts.A.owed, '600000');
  await keeper.runCycle({ force: true });
  s = await store.read();
  assert.equal(ledger.wallets.A, 600000n * 3n);
  assert.equal(D.liabilities(s), 0n);
  assert.equal(ledger.treasury, 0n);
});

test('hold mode accrues, claim pays bonus from reserve, books balance', async () => {
  await store.update((s) => { D.account(s, 'C').mode = 'hold'; });
  for (let i = 0; i < 6; i++) await keeper.runCycle({ force: true });
  const before = ledger.wallets.C;
  const s0 = await store.read();
  const q = D.claimQuote(s0, 'C', keeper.params(6, 8));
  assert.equal(q.multiplier, 1.3);
  const r = await keeper.claim('C');
  assert.ok(r.ok);
  assert.equal(ledger.wallets.C - before, q.total);
  const s = await store.read();
  assert.equal(s.accounts.C.accrued, '0');
  // treasury always covers what it owes; only rounding dust is left over
  const gap = ledger.treasury - D.liabilities(s);
  assert.ok(gap >= 0n && gap < 10n, `treasury must cover liabilities (gap ${gap})`);
});

test('crash after signing: recovery settles from the saved signature', async () => {
  await store.update((s) => { s.pending.push({ id: 'x', kind: 'cycle', cycleId: s.cycles[0].id, items: [{ wallet: 'B', amount: '5' }], status: 'submitting', sig: 'neverLanded', lvbh: 1 }); });
  await keeper.runCycle({ force: true });
  const s = await store.read();
  assert.equal(s.pending.length, 0);
  assert.ok(config.mockMode === false);
});

test('low SOL pauses payouts and the pounds carry to the next cycle', async () => {
  const before = { ...ledger.wallets };
  ledger.sol = 0.001;
  await assert.rejects(keeper.runCycle({ force: true }), /low on SOL/);
  assert.deepEqual(ledger.wallets, before);
  ledger.sol = 1;
  await keeper.runCycle({ force: true });
  const s = await store.read();
  assert.ok(ledger.treasury - D.liabilities(s) < 10n); // both cycles' fees went out
});

test('a swap the pools cannot take leaves the fees waiting, then swaps them all', async () => {
  const swapsBefore = ledger.swaps.length;
  ledger.thin = true;
  await keeper.runCycle({ force: true });
  let s = await store.read();
  assert.equal(s.feeCarry, SOL.toString());
  assert.equal(ledger.swaps.length, swapsBefore);
  assert.match(s.keeper.feeErrors.join(), /price impact/);
  ledger.thin = false;
  await keeper.runCycle({ force: true });
  s = await store.read();
  assert.equal(s.feeCarry, '0');
  assert.equal(ledger.swaps.at(-1), 2n * SOL); // both cycles' fees in one swap
});

test('an unconfirmed swap blocks the next swap until it resolves, and is never counted twice', async () => {
  ledger.swapOutcome = 'unknown';
  await keeper.runCycle({ force: true });
  let s = await store.read();
  assert.ok(s.swap && s.feeCarry === SOL.toString());
  // it did land after all: recovery sees the signature and clears the carry without swapping again
  ledger.landed.add(s.swap.sig); ledger.lamports -= SOL; ledger.treasury += SOL / 1000n;
  ledger.swapOutcome = 'ok';
  const n = ledger.swaps.length;
  await keeper.runCycle({ force: true });
  s = await store.read();
  assert.equal(s.swap, null);
  assert.equal(s.feeCarry, '0');
  assert.equal(ledger.swaps.length, n + 1);
  assert.equal(ledger.swaps.at(-1), SOL); // only the new cycle's fees
});

test('a wallet that cannot be paid is paid alone and never holds up the others', async () => {
  ledger.frozen.add('B');
  const a0 = ledger.wallets.A;
  await keeper.runCycle({ force: true }); // B shares a batch with A: the batch fails once
  let s = await store.read();
  assert.equal(s.accounts.B.fails, 1);
  await keeper.runCycle({ force: true }); // from now on B is on its own
  s = await store.read();
  assert.ok(ledger.wallets.A > a0, 'A is paid');
  assert.ok(BigInt(s.accounts.B.owed) > 0n, 'B stays owed');
  assert.equal(s.accounts.A.fails, undefined);
  ledger.frozen.delete('B');
  await keeper.runCycle({ force: true });
  s = await store.read();
  assert.equal(s.accounts.B.owed, '0');
  assert.equal(s.accounts.B.fails, undefined);
});

test('swapPlan keeps gas, caps size and never touches payout SOL', () => {
  const c = { gasFloorSol: 0.15, gasSkimBps: 1000, minTreasurySol: 0.02, maxSwapSol: 5, minSwapSol: 0.01 };
  const L = (x) => BigInt(Math.round(x * 1e9));
  assert.deepEqual(realPump.swapPlan(L(1), L(2), c), { amount: L(1), skim: 0n }); // healthy gas: swap it all
  assert.deepEqual(realPump.swapPlan(L(1), L(1.05), c), { amount: L(0.9), skim: L(0.1) }); // low gas: keep 10%
  assert.deepEqual(realPump.swapPlan(L(8), L(9), c), { amount: L(5), skim: 0n }); // capped per cycle
  assert.deepEqual(realPump.swapPlan(L(0.005), L(1), c), { amount: 0n, skim: 0n }); // too small: wait
  assert.equal(realPump.swapPlan(L(1), L(0.5), c).amount, L(0.5) - L(0.02) - 5_000_000n); // never below the payout floor
  assert.deepEqual(realPump.swapPlan(0n, L(1), c), { amount: 0n, skim: 0n });
});
