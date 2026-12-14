# Britcoin

Hold BRIT, get paid in pounds.

BRIT launches on **Pump.fun, paired with SOL**, with the treasury wallet as its creator. Pump.fun pays its creator fee
on every trade to that wallet: on the bonding curve first and, after the coin graduates, on PumpSwap. Every 15 minutes
a keeper collects those fees in SOL, swaps them to **tGBP** (Tokenised GBP, a pound sterling stablecoin) through
Jupiter, and splits the tGBP pro-rata between holders. An optional hold mode pays up to 1.3×.

Built from the Ore codebase (`Sticksimsai/ore`): same payout maths and keeper, with Pump.fun as the venue and tGBP as
the payout coin.

| Path | What it does |
| --- | --- |
| `src/distribution.js` | Pure payout maths (BigInt): pro-rata split, small-amount carry-over, hold bonus, reserve. Unit-tested. |
| `src/keeper.js` | The cycle: collect fees → swap → snapshot holders → split → send. Saves each signature before sending, so a crash never double-pays or double-swaps. Pauses when treasury SOL is low. |
| `src/pump.js` | Pump.fun coin creation, creator-fee collection (curve + PumpSwap), and the SOL → tGBP swap with a price-impact limit. |
| `src/chain.js` | Holder snapshots and tGBP transfers. |
| `src/launcher.js` | The launch and its preflight checks (RPC, Pump.fun, the tGBP mint, swap liquidity, treasury SOL). |
| `src/runtime.js` | Server-generated treasury key (encrypted in Postgres) and launch state, so nothing needs a redeploy. |
| `public/` | Home, dashboard, docs, verify, terms, and the /admin control room. |

## Things to know before launching

- **Pump.fun sets the creator fee.** A SOL-paired coin cannot choose its own rate, and it changes with market cap.
- **tGBP is thin on Solana.** Only a small part of its supply is on Solana. The keeper refuses any swap that would move
  the price more than `MAX_SWAP_IMPACT_BPS` (1.5%) and swaps at most `MAX_SWAP_SOL` per cycle; the rest waits as SOL.
  The `/admin` checklist quotes a 0.5 SOL swap and blocks the launch if that already fails the limit.
- **The tGBP issuer can freeze accounts.** A wallet that cannot be paid stays owed and is retried on its own.
- **Check the tGBP mint** in `GBP_MINT` against the issuer's site. `/admin` shows its decimals, token program and freeze authority.
- **Legal.** Sharing fees with holders, and marketing a coin called Britcoin to people in the UK, both carry regulatory
  risk (collective investment schemes, financial promotions). Get advice before launch.

## Run locally

```bash
npm install
cp .env.example .env     # fill in RPC_URL at least
npm test
npm start                # http://localhost:3000 (pre-launch state until TOKEN_MINT is set)
```

## Launch (all from the browser)

1. On Render set `ADMIN_KEY`, `DATABASE_URL` (britcoin-db → Internal Database URL), `RPC_URL` (Helius mainnet) and
   `SITE_URL`. Optional: `JUP_API_KEY` (free at portal.jup.ag).
2. Open `/admin`. The server creates the treasury wallet on first boot (encrypted with `ADMIN_KEY`). **Back up the key.**
3. Send the treasury SOL (at least 0.1 to launch; about 0.5 is comfortable for payouts and new tGBP accounts).
4. When every checklist row is green, type `LAUNCH BRIT`. The coin is created on Pump.fun and the site goes live;
   payouts start at the next 15-minute boundary.

The token image is `public/img/britcoin-token.png` and its metadata is served at `/token/metadata.json`.

## Deploy on Render

Push to GitHub, then New → Blueprint and pick the repo. `render.yaml` creates the web service and a Postgres database.
Use the Starter plan or above: a free instance sleeps and would miss cycles.

Force a cycle: `curl -X POST https://<site>/api/admin/run -H "x-admin-key: $ADMIN_KEY" -H "content-type: application/json" -d '{}'`.

## Rules (all in env)

- A cycle runs every `CYCLE_MINUTES` (15). Only tGBP not already owed counts as new.
- Pools, program-owned accounts, the treasury and `EXCLUDE_WALLETS` are never paid.
- Auto mode pays once a wallet is owed at least `MIN_PAYOUT_GBP` (or `MIN_PAYOUT_NEW_ATA_GBP` if it has no tGBP account yet).
- Hold mode: +5% per cycle up to +30%. Selling or claiming resets the count. Bonuses come from a reserve that takes at
  most 15% of a cycle and only what hold-mode balances need.
