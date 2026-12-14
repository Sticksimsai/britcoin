// Pure distribution math. All amounts are BigInt base units. No network access here.

const B = (v) => BigInt(v || 0);

function emptyState() {
  return {
    version: 1,
    lastCycleSlot: 0,
    bonusReserve: '0',
    totals: { distributed: '0', bonusPaid: '0', funded: '0', cycles: 0 },
    accounts: {},
    cycles: [],
  };
}

function account(state, wallet) {
  if (!state.accounts[wallet]) {
    state.accounts[wallet] = { mode: 'auto', owed: '0', accrued: '0', streak: 0, lastBalance: '0', paid: '0', recent: [] };
  }
  return state.accounts[wallet];
}

// tGBP the treasury already owes: unpaid auto carries, hold-mode accruals and the bonus reserve.
function liabilities(state) {
  let total = B(state.bonusReserve);
  for (const a of Object.values(state.accounts)) total += B(a.owed) + B(a.accrued);
  return total;
}

// Bonus as a fraction in basis points (avoids floats in BigInt math).
function bonusBps(streak, params) {
  const steps = Math.min(streak, params.maxBonusCycles);
  return BigInt(Math.round(Math.min(steps * params.holdBonusStep, params.holdBonusCap) * 10000));
}

function multiplier(streak, params) {
  return 1 + Number(bonusBps(streak, params)) / 10000;
}

/**
 * Split one cycle's budget across holders.
 * holders: [{ wallet, balance (BigInt base units) }] (already filtered of pools/treasury)
 * hasAta(wallet) -> boolean: whether the wallet already has a tGBP token account
 * Returns { payouts: [{wallet, amount}], eligibleSupply, toHolders, toReserve, eligibleCount }
 * Mutates state.accounts and state.bonusReserve. Payouts are NOT marked paid; call settle() after sending.
 */
function allocate(state, holders, budget, params, hasAta = () => true) {
  budget = B(budget);
  const minHolding = B(params.minHoldingBase || 0);
  const eligible = holders.filter((h) => h.balance > 0n && h.balance >= minHolding);
  const eligibleSupply = eligible.reduce((s, h) => s + h.balance, 0n);
  const seen = new Set();

  // Streak bookkeeping for everyone we know about.
  for (const h of holders) {
    const a = account(state, h.wallet);
    seen.add(h.wallet);
    if (h.balance < B(a.lastBalance)) a.streak = 0; // sold or moved out: hold bonus restarts
    a.lastBalance = h.balance.toString();
  }
  for (const [wallet, a] of Object.entries(state.accounts)) {
    if (!seen.has(wallet)) { a.streak = 0; a.lastBalance = '0'; }
  }

  if (budget <= 0n || eligibleSupply === 0n) {
    return { payouts: [], eligibleSupply, toHolders: 0n, toReserve: 0n, eligibleCount: eligible.length };
  }

  // Top up the bonus reserve only as far as hold-mode accruals need it.
  let holdSupply = 0n;
  for (const h of eligible) if (account(state, h.wallet).mode === 'hold') holdSupply += h.balance;
  let accruedTotal = 0n;
  for (const a of Object.values(state.accounts)) accruedTotal += B(a.accrued);
  const capBps = BigInt(Math.round(params.holdBonusCap * 10000));
  const expectedAccrued = accruedTotal + (budget * holdSupply) / eligibleSupply;
  const reserveNeed = (expectedAccrued * capBps) / 10000n - B(state.bonusReserve);
  const reserveSlice = (budget * BigInt(params.bonusReserveBps)) / 10000n;
  const toReserve = reserveNeed > 0n ? (reserveNeed < reserveSlice ? reserveNeed : reserveSlice) : 0n;
  state.bonusReserve = (B(state.bonusReserve) + toReserve).toString();

  const pool = budget - toReserve;
  const minExisting = B(params.minPayoutBase);
  const minNew = B(params.minPayoutNewAtaBase);
  const payouts = [];
  let toHolders = 0n;

  for (const h of eligible) {
    const share = (pool * h.balance) / eligibleSupply; // floor; dust stays in treasury for next cycle
    if (share === 0n) continue;
    toHolders += share;
    const a = account(state, h.wallet);
    if (a.mode === 'hold') {
      a.accrued = (B(a.accrued) + share).toString();
      a.streak = (a.streak || 0) + 1;
    } else {
      const owed = B(a.owed) + share;
      const threshold = hasAta(h.wallet) ? minExisting : minNew;
      if (owed >= threshold) {
        payouts.push({ wallet: h.wallet, amount: owed });
        a.owed = '0';
      } else {
        a.owed = owed.toString();
      }
    }
  }
  // Auto-mode wallets that dropped out still get what they're owed once it clears the threshold.
  return { payouts, eligibleSupply, toHolders, toReserve, eligibleCount: eligible.length };
}

// What a hold-mode wallet would receive if it claimed now. Bonus is limited by the reserve.
function claimQuote(state, wallet, params) {
  const a = state.accounts[wallet];
  if (!a) return { base: 0n, bonus: 0n, total: 0n, multiplier: 1 };
  const base = B(a.accrued) + B(a.owed);
  let bonus = (B(a.accrued) * bonusBps(a.streak || 0, params)) / 10000n;
  const reserve = B(state.bonusReserve);
  if (bonus > reserve) bonus = reserve;
  return { base, bonus, total: base + bonus, multiplier: multiplier(a.streak || 0, params) };
}

function applyClaim(state, wallet, quote) {
  const a = account(state, wallet);
  a.accrued = '0';
  a.owed = '0';
  a.streak = 0;
  state.bonusReserve = (B(state.bonusReserve) - quote.bonus).toString();
  state.totals.bonusPaid = (B(state.totals.bonusPaid) + quote.bonus).toString();
}

// Record a send result. Failed sends go back to the wallet's carry so nothing is lost.
function settle(state, wallet, amount, sig, ok, at) {
  const a = account(state, wallet);
  amount = B(amount);
  if (ok) {
    a.paid = (B(a.paid) + amount).toString();
    a.recent = [{ amount: amount.toString(), sig, at }, ...(a.recent || [])].slice(0, 20);
    state.totals.distributed = (B(state.totals.distributed) + amount).toString();
    state.feed = [{ wallet, amount: amount.toString(), sig, at }, ...(state.feed || [])].slice(0, 60);
  } else {
    a.owed = (B(a.owed) + amount).toString();
  }
}

// Undo a claim whose transfer failed. prev = { accrued, owed, streak } captured before applyClaim.
function revertClaim(state, wallet, quote, prev) {
  const a = account(state, wallet);
  a.accrued = (B(a.accrued) + B(prev.accrued)).toString();
  a.owed = (B(a.owed) + B(prev.owed)).toString();
  a.streak = prev.streak;
  state.bonusReserve = (B(state.bonusReserve) + quote.bonus).toString();
  state.totals.bonusPaid = (B(state.totals.bonusPaid) - quote.bonus).toString();
}

module.exports = { emptyState, account, liabilities, allocate, claimQuote, applyClaim, settle, revertClaim, multiplier, bonusBps };
