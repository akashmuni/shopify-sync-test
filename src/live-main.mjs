// npm run live: needs SHOPIFY_SHOP, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET. Use a development store with nothing else in it.
// Shopify needs a public https address. Set PUBLIC_URL if you have one, or this opens a temporary one through localhost.run.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { connect, LiveShop } from './shopify.mjs';
import { runLive, LIVE_FAULTS, LIVE_VERSIONS } from './live.mjs';

const { SHOPIFY_SHOP: name, SHOPIFY_CLIENT_ID: id, SHOPIFY_CLIENT_SECRET: secret, PUBLIC_URL, CHANGES = '60', SEED = '7', SETTLE_SECONDS = '240' } = process.env;
if (!name || !id || !secret) { console.error('Set SHOPIFY_SHOP, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET first.'); process.exit(1); }
const shop = new LiveShop({ ask: await connect({ shop: name, id, secret }), tag: `sync-test-${Date.now().toString(36)}` });
let tunnel;
const open = (port) => new Promise((ok, no) => {
  tunnel = spawn('ssh', ['-T', '-o', 'PubkeyAuthentication=no', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=20', '-o', 'ExitOnForwardFailure=yes', '-R', `80:127.0.0.1:${port}`, 'nokey@localhost.run'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  tunnel.stdout.on('data', (d) => { text += d; const m = text.match(/https:\/\/[a-z0-9.]+\.lhr\.life/); if (m) ok(m[0]); });
  tunnel.on('exit', () => no(new Error('the public address closed')));
  setTimeout(() => no(new Error('no public address after 30 seconds')), 30_000).unref();
});
try {
  const x = await runLive({ shop, port: Number(process.env.PORT ?? 0), secret, count: Number(CHANGES), seed: Number(SEED), settle: Number(SETTLE_SECONDS) * 1000, setAddress: async (port) => { shop.address = `${PUBLIC_URL ?? await open(port)}/webhooks`; } });
  const cell = (f, v) => { const t = x.table.find((t) => t.fault === f && t.version === v); return t.unitsOff ? `${t.wrongProducts} of 12 wrong, ${t.unitsOff} units` : 'All right'; };
  console.log([`| On a real store | ${Object.values(LIVE_VERSIONS).join(' | ')} |`, '|---|---|---|---|---|', ...Object.entries(LIVE_FAULTS).map(([f, { name }]) => `| ${name} | ${Object.keys(LIVE_VERSIONS).map((v) => cell(f, v)).join(' | ')} |`)].join('\n'));
  const { log, ...rest } = x;
  if (x.address.failed) { console.error(`The public address failed ${x.address.failed} of ${x.address.checks} checks, so this run does not count and is not saved.`); process.exitCode = 1; }
  console.log(JSON.stringify(rest, null, 1));
  // Order numbers and message ids are swapped for plain counters before saving.
  const short = () => { const m = new Map(); return (k) => m.get(k) ?? (m.set(k, m.size + 1), m.size); }, o = short(), i = short(), e = short(), t0 = log[0]?.triggered;
  if (!x.address.failed) writeFileSync(new URL('../results-live.json', import.meta.url), JSON.stringify({ day: new Date().toISOString().slice(0, 10), ...rest, log: log.map((l) => ({ topic: l.topic, order: o(l.order), message: i(l.id), event: e(l.event), sentMs: l.triggered - t0, arrivedMs: l.got - t0, orderUpdatedMs: Date.parse(l.updated) - t0 })) }, null, 1) + '\n');
} finally { if (shop.address) await shop.unsubscribe().catch((e) => console.error('Could not remove the webhooks:', e.message)); tunnel?.removeAllListeners('exit'); tunnel?.kill(); }
