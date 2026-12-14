// Command-line launch (the admin page at /admin does the same thing).
//   node scripts/launch.js           -> preflight report only
//   node scripts/launch.js --send    -> launches with TOKEN_URI (or SITE_URL/token/metadata.json)
require('dotenv').config();
const config = require('../src/config');
const store = require('../src/store');
const runtime = require('../src/runtime');
const launcher = require('../src/launcher');

(async () => {
  await store.init(); await runtime.init();
  const report = await launcher.preflight();
  console.log(JSON.stringify(report, null, 2));
  if (!process.argv.includes('--send')) return;
  if (!report.ready) { console.error('\nNot launching: fix the problems above first.'); process.exit(1); }
  const uri = process.env.TOKEN_URI || (config.brand.siteUrl && `${config.brand.siteUrl.replace(/\/$/, '')}/token/metadata.json`);
  if (!uri) throw new Error('Set TOKEN_URI or SITE_URL');
  console.log("\nLaunched:", await launcher.launch({ uri }));
})().catch((e) => { console.error(e); process.exit(1); });
