// Plays 200 order changes, over about ten hours of pretend time, through each version while things go wrong.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Shop, SKUS, MINUTE, random } from './shop.mjs';
import { StockSystem } from './stock.mjs';
import { Simple, RemembersIds, Compares, Careful, genuine } from './sync.mjs';

const SECRET = 'test-secret-not-a-real-one', START = Date.UTC(2026, 11, 28, 4), INITIAL = 1000, EVENTS = 200;
// When Shopify tries again, counted from the first try. Timed on a real test store on 28 December 2026: 15 messages, all on this pattern.
const RETRY = [1 / 60, 1, 3, 8, 30, 60, 120, 240].map((m) => m * MINUTE);

export const FAULTS = {
  clean: { name: 'Nothing goes wrong' },
  repeated: { name: 'Repeated: 1 in 5 messages comes twice', repeat: 0.2 },
  newId: { name: 'Repeated with a new id: 1 in 5', repeat: 0.2, newId: true },
  late: { name: 'Late: 1 in 4 comes up to 90 minutes late', late: 0.25 },
  missing: { name: 'Missing: 1 in 10 never comes', lose: 0.1 },
  forged: { name: 'Forged: 20 fake messages', forge: 20 },
  lostAnswer: { name: 'Stock system does the work, but 1 in 10 answers is lost', loseAnswer: 0.1 },
  noKeys: { name: 'The same, and the stock system cannot spot a repeat', loseAnswer: 0.1, noKeys: true },
  restarts: { name: 'App stops for 2 minutes, 10 times', stops: Array.from({ length: 10 }, (_, i) => [40 + i * 55, 42 + i * 55]) },
  outage: { name: 'App is down for 5 hours, and Shopify removes the webhook', stops: [[60, 360]] },
  all: { name: 'Everything at once', repeat: 0.2, late: 0.25, lose: 0.1, forge: 20, loseAnswer: 0.1, stops: [[60, 360], [420, 422], [480, 482]] },
};
export const VERSIONS = { simple: 'Simple', remembers: 'Remembers ids', compares: 'Compares', careful: 'Careful' };

function deliveries(events, f, r) {
  const out = [];
  // A real store sends "updated" about a quarter of a second before "created" and before "cancelled" (seen on our test store, 28 December 2026).
  const sent = events.flatMap((e) => e.topic === 'orders/updated' ? [e] : [{ ...e, at: e.at - 250, topic: 'orders/updated', webhookId: `${e.webhookId}-u` }, e]);
  for (const e of sent) {
    // The same random numbers are drawn whatever the fault, so every run sees the same orders and the same luck.
    const [lost, late, wait, twice, gap] = [r(), r(), r(), r(), r()];
    if (lost < (f.lose ?? 0)) continue;
    const at = e.at + 1000 + (late < (f.late ?? 0) ? wait * 90 * MINUTE : 0);
    out.push({ at, e });
    if (twice < (f.repeat ?? 0)) out.push({ at: at + gap * 10 * MINUTE, e, id: f.newId ? `${e.webhookId}-again` : undefined });
  }
  for (let i = 0; i < (f.forge ?? 0); i++) {
    const e = events[Math.floor(r() * events.length)], order = structuredClone(e.order);
    order.line_items.forEach((l) => { l.current_quantity = 99; });
    out.push({ at: e.at + 2000, e: { ...e, topic: 'orders/create', order, webhookId: `fake-${i}` }, fake: true });
  }
  return out;
}

export async function play(version, fault, { seed = 7, http = false } = {}) {
  const f = FAULTS[fault], events = Shop.plan({ count: EVENTS, seed, start: START }), r = random(seed + 99), rLost = random(seed + 500);
  const shop = new Shop({ secret: SECRET, start: START });
  const stock = new StockSystem({ initial: INITIAL, loseAnswer: () => rLost() < (f.loseAnswer ?? 0), keys: !f.noKeys });
  const dir = mkdtempSync(join(tmpdir(), 'sync-')), file = join(dir, 'state.db');
  const open = () => version === 'careful' ? new Careful({ shop, stock, file, start: START }) : version === 'remembers' ? new RemembersIds({ stock }) : version === 'compares' ? new Compares({ stock }) : new Simple({ stock });
  let app = open(), refused = 0;
  const handle = (raw, h) => {
    if (!genuine(raw, h['x-shopify-hmac-sha256'], SECRET)) { refused++; return 401; }
    app.receive({ id: h['x-shopify-webhook-id'], topic: h['x-shopify-topic'], order: JSON.parse(raw) });
    return 200;
  };
  let server, send = async ({ body, headers }) => handle(Buffer.from(body), headers);
  if (http) {
    server = createServer((q, s) => { const parts = []; q.on('data', (c) => parts.push(c)).on('end', () => s.writeHead(handle(Buffer.concat(parts), q.headers)).end()); });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${server.address().port}/webhooks`;
    send = async ({ body, headers }) => (await fetch(url, { method: 'POST', body, headers })).status;
  }

  const queue = deliveries(events, f, r).map((d) => ({ ...d, tries: 0 })), changes = [...events];
  const last = events.at(-1).at, end = last + 6 * 60 * MINUTE, down = (t) => (f.stops ?? []).some(([a, b]) => t >= START + a * MINUTE && t < START + b * MINUTE);
  let wrongFor = 0, longest = 0, wasDown = false;
  for (let now = START; now <= end; now += MINUTE) {
    while (changes[0]?.at <= now) shop.apply(changes.shift());
    const isDown = down(now);
    if (isDown && !wasDown && version === 'careful') app.close();
    if (!isDown && wasDown && version === 'careful') app = open(); // Starts again from what it wrote to disk.
    wasDown = isDown;
    for (const d of queue.filter((x) => x.at <= now).sort((a, b) => a.at - b.at)) {
      queue.splice(queue.indexOf(d), 1);
      // A change that happens while the webhook is gone is never announced. One already on its way is.
      if (!d.fake && d.tries === 0 && !shop.subscribed) continue;
      if (isDown) {
        if (d.fake) continue;
        if (d.tries < RETRY.length) queue.push({ ...d, first: d.first ?? now, at: (d.first ?? now) + RETRY[d.tries], tries: d.tries + 1 }); else shop.subscribed = false;
        continue;
      }
      const m = shop.message(d.e, d.id ? { 'x-shopify-webhook-id': d.id } : {});
      if (d.fake) m.headers['x-shopify-hmac-sha256'] = Buffer.from('made up'.padEnd(32, '!')).toString('base64');
      await send(m);
    }
    if (!isDown) { await app.sweep(now); await app.work(); }
    const t = shop.truth(INITIAL);
    if (SKUS.some((s) => t[s] !== stock.stock[s])) longest = Math.max(longest, ++wrongFor); else wrongFor = 0;
  }
  if (version === 'careful') app.close();
  if (server) await new Promise((ok) => server.close(ok));
  rmSync(dir, { recursive: true, force: true });
  const truth = shop.truth(INITIAL), off = SKUS.map((s) => Math.abs(truth[s] - stock.stock[s]));
  return { version, fault, seed, wrongProducts: off.filter(Boolean).length, unitsOff: off.reduce((a, b) => a + b, 0), longestWrongMinutes: longest, stillWrong: wrongFor > 0, refused, storeReads: shop.reads, stockCalls: stock.calls };
}
