require('dotenv').config();

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const num = (k, d) => Number(env(k, d));
const list = (k) => env(k, '').split(',').map((s) => s.trim()).filter(Boolean);

// Tokenised GBP (tGBP), issued by BCP Technologies, on Solana. Check it against tokenisedgbp.com
// before launch; /admin shows whether the configured mint matches this one.
const OFFICIAL_TGBP_MINT = '2zMqyX4AYCk6mgy5UZ2S7zUaLxwERhK5WjqDzkPPbSpW';

const config = {
  brand: {
    name: env('BRAND_NAME', 'Britcoin'),
    ticker: env('TOKEN_TICKER', 'BRIT'),
    tagline: env('BRAND_TAGLINE', 'Hold the coin. Get paid in pounds.'),
    xUrl: env('X_URL', 'https://x.com/mineBritcoin'),
    siteUrl: env('SITE_URL', ''),
  },
  rpcUrl: env('RPC_URL', 'https://api.mainnet-beta.solana.com'),
  tokenMint: env('TOKEN_MINT', ''), // the coin holders keep
  gbpMint: env('GBP_MINT', OFFICIAL_TGBP_MINT), // the pound stablecoin holders are paid in
  gbpSymbol: env('GBP_SYMBOL', 'tGBP'),
  treasurySecret: env('TREASURY_SECRET', ''), // base58 or JSON array; coin creator, fee claimer and payout wallet
  databaseUrl: env('DATABASE_URL', ''),
  dataFile: env('DATA_FILE', './data/state.json'),
  adminKey: env('ADMIN_KEY', ''),

  cycleMinutes: num('CYCLE_MINUTES', 15),
  runKeeperInProcess: env('KEEPER_IN_PROCESS', 'true') === 'true',

  // Distribution rules
  minHolding: num('MIN_HOLDING', 0), // whole coins needed to be eligible
  holdBonusStep: num('HOLD_BONUS_STEP', 0.05), // +5% per cycle in hold mode
  holdBonusCap: num('HOLD_BONUS_CAP', 0.3), // capped at +30% (6 cycles)
  bonusReserveBps: num('BONUS_RESERVE_BPS', 1500), // share of each cycle set aside to fund hold bonuses
  minPayoutGbp: num('MIN_PAYOUT_GBP', 0.05), // smallest auto payout to a wallet that already holds tGBP (5p)
  minPayoutNewAtaGbp: num('MIN_PAYOUT_NEW_ATA_GBP', 1), // wallets without a tGBP account: opening one costs ~0.002 SOL
  transfersPerTx: num('TRANSFERS_PER_TX', 8),
  excludeWallets: list('EXCLUDE_WALLETS'),

  // Creator fees arrive in SOL. Each cycle the keeper claims them and swaps them to tGBP on Jupiter.
  jupApiKey: env('JUP_API_KEY', ''), // optional; without it the public rate-limited endpoint is used
  swapSlippageBps: num('SWAP_SLIPPAGE_BPS', 100),
  maxSwapImpactBps: num('MAX_SWAP_IMPACT_BPS', 150), // tGBP pools on Solana are thin: above this the fees wait
  maxSwapSol: num('MAX_SWAP_SOL', 5), // most SOL swapped in one cycle; the rest carries to the next
  minClaimSol: num('MIN_CLAIM_SOL', 0.01), // smaller fee balances stay in the Pump.fun vault
  minSwapSol: num('MIN_SWAP_SOL', 0.01), // smaller claimed balances wait for the next cycle
  gasFloorSol: num('GAS_FLOOR_SOL', 0.15), // below this, part of the fees is kept as SOL for gas
  gasSkimBps: num('GAS_SKIM_BPS', 1000), // share kept while topping up (10%)
  minTreasurySol: num('MIN_TREASURY_SOL', 0.02), // payouts pause below this
};

// Before launch there's no coin: the site shows real (empty) state and the keeper idles.
Object.defineProperty(config, 'mockMode', { get() { return !config.tokenMint; }, enumerable: true });
config.env = { tokenMint: !!config.tokenMint, treasurySecret: !!config.treasurySecret };
config.launchDefaults = {
  supply: 1_000_000_000, // fixed by Pump.fun
  description: env('TOKEN_DESCRIPTION', 'Hold BRIT, get paid in pounds. Every trade pays a creator fee; it is swapped to tGBP, a pound sterling stablecoin, and shared between holders every 15 minutes.'),
};
config.cycleMs = config.cycleMinutes * 60 * 1000;
config.cyclesPerDay = Math.round((24 * 60) / config.cycleMinutes);
config.maxBonusCycles = Math.round(config.holdBonusCap / config.holdBonusStep);
config.OFFICIAL_TGBP_MINT = OFFICIAL_TGBP_MINT;

module.exports = config;
