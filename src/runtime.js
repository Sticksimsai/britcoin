// Fills in what the env doesn't: the launched coin (saved at launch) and the treasury key
// (generated once and kept encrypted in Postgres). Lets the whole launch run without redeploys.
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');

const log = (...a) => console.log(new Date().toISOString(), '[runtime]', ...a);

function seal(secret) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(config.adminKey, salt, 32);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(Buffer.from(secret)), c.final()]);
  return { salt: salt.toString('hex'), iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), data: data.toString('hex') };
}

function open(box) {
  const key = crypto.scryptSync(config.adminKey, Buffer.from(box.salt, 'hex'), 32);
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'hex'));
  d.setAuthTag(Buffer.from(box.tag, 'hex'));
  return Buffer.concat([d.update(Buffer.from(box.data, 'hex')), d.final()]).toString();
}

const status = { treasurySource: config.env.treasurySecret ? 'env' : 'none', treasuryError: null };

function applyLaunch(state) {
  const l = state.launch || {};
  if (!config.env.tokenMint && l.tokenMint) config.tokenMint = l.tokenMint;
}

async function init() {
  const state = await store.read();
  applyLaunch(state);
  if (config.env.treasurySecret) return;
  if (!config.adminKey) { status.treasuryError = 'Set ADMIN_KEY to create the treasury wallet'; return; }
  if (state.treasury) {
    try {
      config.treasurySecret = open(state.treasury.box);
      status.treasurySource = 'generated';
    } catch {
      status.treasuryError = 'Treasury key could not be decrypted: ADMIN_KEY changed since it was created';
    }
    return;
  }
  // Never create a key that a redeploy would wipe.
  if (!config.databaseUrl) { status.treasuryError = 'Connect Postgres (DATABASE_URL) before a treasury wallet is created'; return; }
  const { Keypair } = require('@solana/web3.js');
  const bs58 = require('bs58').default || require('bs58');
  const kp = Keypair.generate();
  const secret = bs58.encode(kp.secretKey);
  await store.update((s) => {
    if (s.treasury) return; // another instance beat us to it
    s.treasury = { address: kp.publicKey.toBase58(), createdAt: Date.now(), box: seal(secret) };
  });
  const fresh = await store.read();
  config.treasurySecret = open(fresh.treasury.box);
  status.treasurySource = 'generated';
  log('created treasury wallet', fresh.treasury.address);
}

async function saveLaunch(launch) {
  await store.update((s) => { s.launch = { ...(s.launch || {}), ...launch }; });
  applyLaunch(await store.read());
}

module.exports = { init, status, saveLaunch, applyLaunch };
