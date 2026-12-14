const test = require('node:test');
const assert = require('node:assert');
const D = require('../src/distribution');

const P = { minHoldingBase: 0n, minPayoutBase: 100n, minPayoutNewAtaBase: 1000n, holdBonusStep: 0.05, holdBonusCap: 0.3, maxBonusCycles: 6, bonusReserveBps: 1500 };

test('pro-rata split never exceeds the budget', () => {
  const s = D.emptyState();
  const holders = [{ wallet: 'a', balance: 1n }, { wallet: 'b', balance: 2n }, { wallet: 'c', balance: 7n }];
  const r = D.allocate(s, holders, 1_000_001n, P);
  const paid = r.payouts.reduce((x, p) => x + p.amount, 0n);
  assert.ok(paid + r.toReserve <= 1_000_001n);
  assert.equal(r.toReserve, 0n); // nobody in hold mode, so nothing reserved
  assert.deepEqual(r.payouts.map((p) => p.amount), [100000n, 200000n, 700000n]);
});

test('small shares carry over until they clear the payout threshold', () => {
  const s = D.emptyState();
  const holders = [{ wallet: 'big', balance: 9990n }, { wallet: 'tiny', balance: 10n }];
  let r = D.allocate(s, holders, 50_000n, P, (w) => w === 'big');
  assert.equal(r.payouts.length, 1);
  assert.equal(s.accounts.tiny.owed, '50');
  for (let i = 0; i < 19; i++) r = D.allocate(s, holders, 50_000n, P, (w) => w === 'big');
  assert.equal(r.payouts.find((p) => p.wallet === 'tiny').amount, 1000n);
  assert.equal(D.liabilities(s), 0n);
});

test('hold mode accrues, earns a capped bonus, and resets on sell', () => {
  const s = D.emptyState();
  D.account(s, 'h').mode = 'hold';
  const holders = [{ wallet: 'h', balance: 500n }, { wallet: 'x', balance: 500n }];
  for (let i = 0; i < 8; i++) D.allocate(s, holders, 1_000_000n, P);
  const q = D.claimQuote(s, 'h', P);
  assert.equal(q.multiplier, 1.3);
  assert.equal(q.bonus, (q.base * 3000n) / 10000n);
  assert.ok(BigInt(s.bonusReserve) >= q.bonus);
  D.allocate(s, [{ wallet: 'h', balance: 400n }, { wallet: 'x', balance: 500n }], 1_000_000n, P);
  assert.equal(s.accounts.h.streak, 1); // reset to 0 on the sell, then +1 for this cycle
});

test('claim then revert restores the exact state', () => {
  const s = D.emptyState();
  D.account(s, 'h').mode = 'hold';
  for (let i = 0; i < 3; i++) D.allocate(s, [{ wallet: 'h', balance: 1n }], 10_000n, P);
  const before = JSON.stringify(s);
  const q = D.claimQuote(s, 'h', P);
  const a = s.accounts.h;
  const prev = { accrued: a.accrued, owed: a.owed, streak: a.streak };
  D.applyClaim(s, 'h', q);
  D.revertClaim(s, 'h', q, prev);
  assert.equal(JSON.stringify(s), before);
});

test('liabilities + payouts always reconcile with funded pounds', () => {
  const s = D.emptyState();
  D.account(s, 'w1').mode = 'hold';
  let funded = 0n; let paid = 0n;
  for (let i = 0; i < 50; i++) {
    const holders = Array.from({ length: 30 }, (_, k) => ({ wallet: 'w' + k, balance: BigInt(1 + ((k * 7919 + i) % 1000)) }));
    const budget = BigInt(1000 + i * 37);
    funded += budget;
    const r = D.allocate(s, holders, budget, P, (w) => w.length % 2 === 0);
    for (const p of r.payouts) { paid += p.amount; D.settle(s, p.wallet, p.amount, 'sig', true, 0); }
  }
  assert.ok(paid + D.liabilities(s) <= funded);
});
