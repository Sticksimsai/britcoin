// The 15-minute cycle: collect the SOL creator fees, swap them to tGBP, snapshot holders, split the
// new pounds, send them.
const config = require('./config');
const store = require('./store');
const D = require('./distribution');

const B = (v) => BigInt(v || 0);
const log = (...a) => console.log(new Date().toISOString(), '[keeper]', ...a);

function params(coinDecimals, gbpDecimals) {
  const scale = (x, d) => BigInt(Math.round(x * 10 ** Math.min(d, 9))) * 10n ** BigInt(Math.max(d - 9, 0));
  return {
    minHoldingBase: scale(config.minHolding, coinDecimals),
    minPayoutBase: scale(config.minPayoutGbp, gbpDecimals),
    minPayoutNewAtaBase: scale(config.minPayoutNewAtaGbp, gbpDecimals),
    holdBonusStep: config.holdBonusStep,
    holdBonusCap: config.holdBonusCap,
    maxBonusCycles: config.maxBonusCycles,
    bonusReserveBps: config.bonusReserveBps,
  };
}

function finalize(state, op, ok, at) {
  const cycle = op.cycleId ? state.cycles.find((c) => c.id === op.cycleId) : null;
  for (const it of op.items) {
    if (op.kind === 'claim' && !ok) D.revertClaim(state, it.wallet, { bonus: B(op.bonus) }, op.prev);
    else D.settle(state, it.wallet, it.amount, op.sig, ok, at);
    // A wallet whose payout failed (a frozen tGBP account, say) is paid on its own from then on,
    // so it can never hold up the other wallets in its batch.
    if (op.kind === 'cycle') { const a = D.account(state, it.wallet); if (ok) delete a.fails; else a.fails = (a.fails || 0) + 1; }
    if (cycle) {
      if (ok) cycle.distributed = (B(cycle.distributed) + B(it.amount)).toString();
      else cycle.failed = (B(cycle.failed) + B(it.amount)).toString();
    }
  }
  if (cycle && ok) cycle.txs.push(op.sig);
  state.pending = (state.pending || []).filter((p) => p.id !== op.id);
  if (cycle && !state.pending.some((p) => p.cycleId === cycle.id)) cycle.status = 'done';
}

// Settle anything a crash left half-sent. Signatures are saved before sending, so we can check.
async function recover() {
  const chain = require('./chain');
  const state = await store.read();
  for (const op of state.pending || []) {
    let outcome = 'failed';
    if (op.status === 'submitting' && op.sig) outcome = await chain.signatureOutcome(op.sig, op.lvbh);
    if (outcome === 'unknown') continue;
    await store.update((s) => {
      const live = (s.pending || []).find((p) => p.id === op.id);
      if (live) finalize(s, live, outcome === 'ok', Date.now());
    });
    log('recovered', op.kind, op.id, outcome);
  }
  await settleSwap();
}

// --- fees: Pump.fun vault -> treasury SOL -> tGBP ----------------------------------------------------
// state.feeCarry is SOL that was collected from Pump.fun and not yet swapped. It only ever shrinks
// when a swap is known to have landed, so a failed or uncertain swap never loses or double-spends fees.
function applySwap(state, ok) {
  const sw = state.swap;
  if (!sw) return;
  if (ok) {
    const left = B(state.feeCarry) - B(sw.amount) - B(sw.skim);
    state.feeCarry = (left > 0n ? left : 0n).toString();
    state.totals.swappedLamports = (B(state.totals.swappedLamports) + B(sw.amount)).toString();
  }
  state.swap = null;
}

// Resolve a swap whose result was never recorded. Returns false while it is still undecided.
async function settleSwap() {
  const sw = (await store.read()).swap;
  if (!sw) return true;
  const outcome = sw.sig ? await require('./chain').signatureOutcome(sw.sig, sw.lvbh) : 'failed';
  if (outcome === 'unknown') return false;
  await store.update((s) => applySwap(s, outcome === 'ok'));
  log('recovered swap', sw.sig, outcome);
  return true;
}

async function collectAndSwap() {
  const chain = require('./chain');
  const pump = require('./pump');
  const out = { sig: null, claimSig: null, claimedLamports: '0', swappedLamports: '0', gasTopUpLamports: '0', errors: [] };
  try {
    const c = await pump.collectFees();
    if (c.sig) {
      await store.update((s) => {
        s.feeCarry = (B(s.feeCarry) + B(c.claimed)).toString();
        s.totals.claimedLamports = (B(s.totals.claimedLamports) + B(c.claimed)).toString();
      });
      Object.assign(out, { claimSig: c.sig, sig: c.sig, claimedLamports: c.claimed });
    }
  } catch (e) { out.errors.push('claim: ' + e.message); }

  if (!(await settleSwap())) { out.errors.push('swap: previous swap still unconfirmed'); return out; }
  const carry = B((await store.read()).feeCarry);
  const plan = pump.swapPlan(carry, await chain.solLamports());
  if (plan.amount > 0n) {
    try {
      const built = await pump.buildSwap(plan.amount);
      await store.update((s) => { s.swap = { sig: built.sig, lvbh: built.lastValidBlockHeight, amount: plan.amount.toString(), skim: plan.skim.toString(), at: Date.now() }; });
      const outcome = await pump.sendSwap(built);
      if (outcome !== 'unknown') await store.update((s) => applySwap(s, outcome === 'ok'));
      if (outcome === 'ok') Object.assign(out, { sig: built.sig, swappedLamports: plan.amount.toString(), gasTopUpLamports: plan.skim.toString(), impactBps: built.impactBps });
      else out.errors.push('swap: ' + (outcome === 'failed' ? 'transaction failed' : 'not confirmed yet'));
    } catch (e) { out.errors.push('swap: ' + e.message); }
  }
  out.carryLamports = B((await store.read()).feeCarry).toString();
  return out;
}

// Sign, save the signature, then send. Never sends anything whose signature isn't stored.
async function execute(opId) {
  const chain = require('./chain');
  const state = await store.read();
  const op = state.pending.find((p) => p.id === opId);
  let built;
  try {
    built = await chain.buildGbpBatch(op.items);
  } catch (e) {
    log('build failed', opId, e.message);
    await store.update((s) => { const live = s.pending.find((p) => p.id === opId); if (live) finalize(s, live, false, Date.now()); });
    return { ok: false, error: e.message };
  }
  await store.update((s) => {
    const live = s.pending.find((p) => p.id === opId);
    Object.assign(live, { sig: built.sig, lvbh: built.lastValidBlockHeight, status: 'submitting' });
  });
  try {
    await chain.submit(built);
    await store.update((s) => { const live = s.pending.find((p) => p.id === opId); if (live) finalize(s, live, true, Date.now()); });
    return { ok: true, sig: built.sig };
  } catch (e) {
    const outcome = await chain.signatureOutcome(built.sig, built.lastValidBlockHeight).catch(() => 'unknown');
    if (outcome !== 'unknown') {
      await store.update((s) => { const live = s.pending.find((p) => p.id === opId); if (live) finalize(s, live, outcome === 'ok', Date.now()); });
    }
    log('send error', opId, e.message, outcome);
    return { ok: outcome === 'ok', sig: built.sig, error: e.message };
  }
}

let running = false;

async function runCycle({ force = false } = {}) {
  if (config.mockMode) return { skipped: 'mock mode (TOKEN_MINT not set)' };
  if (running) return { skipped: 'already running' };
  running = true;
  try {
    const chain = require('./chain');
    const slot = Math.floor(Date.now() / config.cycleMs);
    await recover();
    const before = await store.read();
    if (!force && before.lastCycleSlot >= slot) return { skipped: 'cycle already run' };

    let pool = null;
    try { pool = await chain.maintainPool(); } catch (e) { log('pool maintenance failed', e.message); }
    let claim = null;
    try { claim = await collectAndSwap(); if (claim.errors.length) log('fees:', claim.errors.join(' | ')); } catch (e) { log('fee claim failed', e.message); }
    // Too little SOL would strand payouts halfway: skip this cycle; the pounds roll into the next one.
    const sol = await chain.solBalance();
    if (sol < config.minTreasurySol) {
      await store.update((s) => { s.keeper = { ...(s.keeper || {}), pool, lowSol: sol }; });
      throw new Error(`Treasury low on SOL (${sol.toFixed(4)}). Payouts paused until it is topped up; the pounds carry over.`);
    }

    const tre = chain.treasury().publicKey;
    const [{ holders, decimals: coinDec }, gbp, balance] = await Promise.all([
      chain.snapshotHolders(), chain.mintInfo(config.gbpMint), chain.gbpBalance(tre),
    ]);
    const haveAta = await chain.gbpAtaSet(holders.map((h) => h.wallet));
    const p = params(coinDec, gbp.decimals);

    const plan = await store.update((state) => {
      state.pending ||= [];
      if (!force && state.lastCycleSlot >= slot) return null;
      const budget = balance - D.liabilities(state);
      const r = D.allocate(state, holders, budget > 0n ? budget : 0n, p, (w) => haveAta.has(w));
      const id = state.totals.cycles + 1;
      const cycle = {
        id, slot, at: Date.now(), funded: (budget > 0n ? budget : 0n).toString(), toReserve: r.toReserve.toString(),
        toHolders: r.toHolders.toString(), distributed: '0', failed: '0', eligibleSupply: r.eligibleSupply.toString(),
        eligibleCount: r.eligibleCount, holderCount: holders.length, payoutCount: r.payouts.length,
        feeClaim: claim && claim.sig, claimedSol: claim ? Number(claim.claimedLamports || 0) / 1e9 : 0, swappedSol: claim ? Number(claim.swappedLamports || 0) / 1e9 : 0, pool: pool && { stage: pool.stage, progress: pool.progress, actions: pool.actions }, status: r.payouts.length ? 'sending' : 'done', txs: [],
      };
      state.cycles = [cycle, ...state.cycles].slice(0, 2000);
      state.lastCycleSlot = slot;
      state.totals.cycles = id;
      state.totals.funded = (B(state.totals.funded) + B(cycle.funded)).toString();
      state.gbpDecimals = gbp.decimals;
      state.keeper = { ...(state.keeper || {}), pool, lowSol: null, sol, feeErrors: claim ? claim.errors : null };
      state.coinDecimals = coinDec;
      const item = (x) => ({ wallet: x.wallet, amount: x.amount.toString() });
      const shaky = (x) => (state.accounts[x.wallet]?.fails || 0) > 0;
      const clean = r.payouts.filter((x) => !shaky(x));
      for (let i = 0; i < clean.length; i += config.transfersPerTx) {
        state.pending.push({ id: `c${id}-${i}`, kind: 'cycle', cycleId: id, items: clean.slice(i, i + config.transfersPerTx).map(item), status: 'new' });
      }
      r.payouts.filter(shaky).forEach((x, i) => state.pending.push({ id: `c${id}-s${i}`, kind: 'cycle', cycleId: id, items: [item(x)], status: 'new' }));
      return cycle;
    });
    if (!plan) return { skipped: 'cycle already run' };

    const ops = (await store.read()).pending.filter((o) => o.cycleId === plan.id).map((o) => o.id);
    for (const id of ops) await execute(id);
    log(`cycle ${plan.id}: funded ${plan.funded}, ${plan.payoutCount} payouts, ${holders.length} holders`);
    return { cycle: plan.id };
  } finally {
    running = false;
  }
}

// Hold-mode claim, triggered by a signed request from the wallet owner.
async function claim(wallet) {
  if (config.mockMode) throw new Error('Claims open once the coin is live');
  const state = await store.read();
  const p = params(state.coinDecimals || 6, state.gbpDecimals || 6);
  const opId = `claim-${wallet}-${Date.now()}`;
  const quote = await store.update((s) => {
    s.pending ||= [];
    if (s.pending.some((o) => o.kind === 'claim' && o.items[0].wallet === wallet)) throw new Error('A claim is already in progress');
    const q = D.claimQuote(s, wallet, p);
    if (q.total <= 0n) throw new Error('Nothing to claim yet');
    const a = s.accounts[wallet];
    const prev = { accrued: a.accrued, owed: a.owed, streak: a.streak };
    D.applyClaim(s, wallet, q);
    s.pending.push({ id: opId, kind: 'claim', items: [{ wallet, amount: q.total.toString() }], bonus: q.bonus.toString(), prev, status: 'new' });
    return q;
  });
  const res = await execute(opId);
  return { ...res, amount: quote.total.toString(), bonus: quote.bonus.toString() };
}

async function recordRun(result, error) {
  await store.update((s) => {
    s.keeper = { ...(s.keeper || {}), lastRunAt: Date.now(), lastResult: result || null, lastError: error || null,
      ...(error ? {} : { lastOkAt: Date.now() }) };
  }).catch(() => {});
}

// Always ticking: before launch each tick is a no-op, so a launch from /admin starts payouts
// at the next 15-minute boundary without a redeploy.
function startScheduler() {
  if (!config.runKeeperInProcess) return;
  const tick = async () => {
    if (config.mockMode) return;
    try {
      const r = await runCycle();
      await recordRun(r, null);
    } catch (e) {
      log('cycle error', e.message);
      await recordRun(null, e.message);
    }
  };
  const wait = config.cycleMs - (Date.now() % config.cycleMs) + 5000;
  setTimeout(() => { tick(); setInterval(tick, config.cycleMs); }, wait);
  setTimeout(() => { if (!config.mockMode) recover().catch((e) => log('recover error', e.message)); }, 3000);
  log(`scheduler on, next tick in ${Math.round(wait / 1000)}s${config.mockMode ? ' (waiting for launch)' : ''}`);
}

module.exports = { runCycle, claim, startScheduler, params, collectAndSwap };

if (require.main === module) {
  store.init().then(() => require('./runtime').init()).then(() => runCycle({ force: process.argv.includes('--force') }))
    .then((r) => { log(JSON.stringify(r)); process.exit(0); })
    .catch((e) => { console.error(e); process.exit(1); });
}
