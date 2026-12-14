// State persistence: one JSON document, kept in Postgres (DATABASE_URL) or a local file.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { emptyState } = require('./distribution');

let pool = null;
let chain = Promise.resolve();

async function init() {
  if (config.databaseUrl) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: config.databaseUrl, ssl: config.databaseUrl.includes('localhost') ? false : { rejectUnauthorized: false } });
    await pool.query('CREATE TABLE IF NOT EXISTS britcoin_state (id int PRIMARY KEY, doc jsonb NOT NULL, updated_at timestamptz DEFAULT now())');
    await pool.query('INSERT INTO britcoin_state (id, doc) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [emptyState()]);
  } else {
    fs.mkdirSync(path.dirname(config.dataFile), { recursive: true });
    if (!fs.existsSync(config.dataFile)) fs.writeFileSync(config.dataFile, JSON.stringify(emptyState()));
  }
}

async function read() {
  if (pool) return (await pool.query('SELECT doc FROM britcoin_state WHERE id = 1')).rows[0].doc;
  return JSON.parse(fs.readFileSync(config.dataFile, 'utf8'));
}

async function write(doc) {
  if (pool) return pool.query('UPDATE britcoin_state SET doc = $1, updated_at = now() WHERE id = 1', [doc]);
  const tmp = config.dataFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc));
  fs.renameSync(tmp, config.dataFile);
}

// Serialise every read-modify-write in this process. With Postgres, also take a row lock
// so a Render cron job and the web service can never pay the same cycle twice.
function update(fn) {
  const run = async () => {
    if (!pool) {
      const doc = await read();
      const out = await fn(doc);
      await write(doc);
      return out;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const doc = (await client.query('SELECT doc FROM britcoin_state WHERE id = 1 FOR UPDATE')).rows[0].doc;
      const out = await fn(doc);
      await client.query('UPDATE britcoin_state SET doc = $1, updated_at = now() WHERE id = 1', [doc]);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

module.exports = { init, read, update };
