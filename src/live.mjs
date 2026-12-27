// Runs the same three versions against a real Shopify store: real orders, real webhooks, real reads.
// Every real message is copied to each version, with and without extra faults, so all of them see the same day.
import { createServer } from 'node:http';
import { SKUS, random } from './shop.mjs';
import { StockSystem } from './stock.mjs';
import { Simple, RemembersIds, Compares, Careful, genuine, wanted } from './sync.mjs';

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
export const LIVE_FAULTS = {
  asSent: { name: 'Messages exactly as Shopify sent them' },
  repeated: { name: '1 in 5 messages handed over twice', repeat: 0.2 },
  late: { name: '1 in 4 held back for up to 2 minutes', late: 0.25 },
  missing: { name: '1 in 10 thrown away', lose: 0.1 },
  lostAnswer: { name: 'Stock system does the work, but 1 in 10 answers is lost', loseAnswer: 0.1 },
  all: { name: 'All of these at once', repeat: 0.2, late: 0.25, lose: 0.1, loseAnswer: 0.1 },
};
export const LIVE_VERSIONS = { simple: 'Simple', remembers: 'Remembers ids', compares: 'Compares', careful: 'Careful' };
const INITIAL = 1000;

/** The web server Shopify talks to. While `closed` is true it answers 503, like an app that is down. */
export async function listen({ port, secret, onMessage }) {
  const log = [], state = { closed: false, refused: 0 };
  const server = createServer((q, s) => {
    const parts = []; let size = 0;
    q.on('data', (c) => { size += c.length; if (size > 1e6) q.destroy(); else parts.push(c); }).on('end', () => {
      const raw = Buffer.concat(parts), h = q.headers;
      if (q.method !== 'POST' || q.url !== '/webhooks') return s.writeHead(404).end();
      if (!genuine(raw, h['x-shopify-hmac-sha256'], secret)) { state.refused++; return s.writeHead(401).end(); }
      const m = { id: h['x-shopify-webhook-id'], event: h['x-shopify-event-id'], topic: h['x-shopify-topic'], triggeredAt: Date.parse(h['x-shopify-triggered-at']), order: JSON.parse(raw) };
      log.push({ got: Date.now(), triggered: m.triggeredAt, id: m.id, event: m.event, topic: m.topic, order: m.order.id, updated: m.order.updated_at, answered: state.closed ? 503 : 200 });
      s.writeHead(state.closed ? 503 : 200).end();
      if (!state.closed) onMessage?.(m);
    });
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  return { log, state, port: server.address().port, close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }) };
}

/** Make `count` changes in the store. New orders are kept under Shopify's limit of 5 a minute for test stores. */
export async function trade({ shop, variants, count, seed, orderGap = 13_000, changeGap = 3000, say = () => {} }) {
  const r = random(seed), open = [], made = [], done = { create: 0, edit: 0, cancel: 0 };
  let nextOrder = 0;
  for (let i = 0; i < count; i++) {
    const roll = r();
    if (open.length < 3 || roll < 0.45) {
      await wait(Math.max(0, nextOrder - Date.now()));
      nextOrder = Date.now() + orderGap;
      const lines = [...SKUS].sort(() => r() - 0.5).slice(0, 1 + Math.floor(r() * 3)).map((sku) => ({ sku, variant: variants[sku], quantity: 1 + Math.floor(r() * 4) }));
      const id = await shop.newOrder(lines);
      open.push({ id, lines }); made.push(id); done.create++;
    } else {
      const o = open[Math.floor(r() * open.length)], still = o.lines.filter((x) => x.quantity), l = still[Math.floor(r() * still.length)]; // Shopify won't edit a line that was removed.
      // An order with nothing left on it can't be edited back in every case, so cancel it instead.
      const next = (l.quantity + 1 + Math.floor(r() * 3)) % 5, left = o.lines.reduce((n, x) => n + (x === l ? next : x.quantity), 0);
      if (roll < 0.85 && left) { await shop.changeQuantity(o.id, l.sku, next); l.quantity = next; done.edit++; }
      else { await shop.cancel(o.id); open.splice(open.indexOf(o), 1); done.cancel++; }
    }
    say(`${i + 1} of ${count}`);
    await wait(r() * changeGap);
  }
  return { made, done };
}

/** What the stock should be, from the orders as the store has them now. */
export async function truth(shop, ids) {
  const stock = Object.fromEntries(SKUS.map((s) => [s, INITIAL]));
  for (const id of ids) for (const [sku, n] of Object.entries(wanted(await shop.order(id)))) stock[sku] -= n;
  return stock;
}

export async function runLive({ shop, port = 0, secret, count = 60, seed = 7, every = 60_000, overlap = 120_000, lateBy = 120_000, settle = 240_000, tick = 1000, setAddress, orderGap, changeGap, say = console.log }) {
  const start = Date.now(), r = random(seed + 99), apps = [], timers = new Set(), errors = [];
  for (const [fault, f] of Object.entries(LIVE_FAULTS)) for (const version of Object.keys(LIVE_VERSIONS)) {
    const rLost = random(seed + 500), stock = new StockSystem({ initial: INITIAL, loseAnswer: () => rLost() < (f.loseAnswer ?? 0) });
    apps.push({ fault, version, stock, app: version === 'careful' ? new Careful({ shop, stock, start, every, overlap }) : version === 'remembers' ? new RemembersIds({ stock }) : version === 'compares' ? new Compares({ stock }) : new Simple({ stock }) });
  }
  const later = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const web = await listen({ port, secret, onMessage(m) {
    const [lost, late, hold, twice, gap] = [r(), r(), r(), r(), r()];
    for (const a of apps) {
      const f = LIVE_FAULTS[a.fault], give = () => a.app.receive(m);
      if (lost < (f.lose ?? 0)) continue;
      const by = late < (f.late ?? 0) ? hold * lateBy : 0;
      if (by) later(by, give); else give();
      if (twice < (f.repeat ?? 0)) later(by + 100 + gap * lateBy / 10, give);
    }
  } });
  await setAddress?.(web.port);
  await shop.subscribe();
  const added = shop.subscribedAgain;
  // A public address can quietly die, and that would look like Shopify losing messages. Ask it all the time: our own server answers 404 to a plain visit.
  let on = true; const address = { checks: 0, failed: 0 };
  const knock = (async () => { while (on && shop.address) { address.checks++; const s = await fetch(shop.address, { signal: AbortSignal.timeout(8000) }).then((x) => x.status, () => 0); if (s !== 404) address.failed++; await wait(5000); } })();
  const loops = apps.filter((a) => a.version === 'careful').map(async ({ app }) => {
    // One loop per app, so its work never overlaps itself.
    while (on) { try { await app.sweep(Date.now()); await app.work(); } catch (e) { errors.push(String(e.message).slice(0, 200)); } await wait(tick); }
  });
  let made, done;
  try {
    const variants = {};
    for (const s of SKUS) variants[s] = await shop.product(s);
    ({ made, done } = await trade({ shop, variants, count, seed, orderGap, changeGap, say }));
    say('waiting for things to settle');
    await wait(settle);
  } finally { on = false; await Promise.all([...loops, knock]); timers.forEach(clearTimeout); await web.close(); }
  const right = await truth(shop, made);
  const table = apps.map((a) => { const off = SKUS.map((s) => Math.abs(right[s] - a.stock.stock[s])); return { fault: a.fault, version: a.version, wrongProducts: off.filter(Boolean).length, unitsOff: off.reduce((x, y) => x + y, 0) }; });
  return { minutes: (Date.now() - start) / 60_000, changes: done, table, messages: messages(web.log), ordersNeverAnnounced: made.filter((id) => !web.log.some((l) => l.order === id)).length, address, refused: web.state.refused, webhooksAddedAgain: shop.subscribedAgain - added, storeReads: shop.reads, errors, log: web.log };
}

/** What can be learned from the messages themselves. */
export function messages(log) {
  const delay = log.map((l) => l.got - l.triggered).sort((a, b) => a - b), seen = new Set(), last = new Map();
  let repeats = 0, backwards = 0;
  for (const l of log) {
    if (seen.has(l.id)) repeats++; seen.add(l.id);
    const u = Date.parse(l.updated); if (u < (last.get(l.order) ?? 0)) backwards++; last.set(l.order, Math.max(u, last.get(l.order) ?? 0));
  }
  const firsts = new Map(); for (const l of log) if (!firsts.has(l.order)) firsts.set(l.order, l.topic);
  return { count: log.length, topics: Object.fromEntries([...new Set(log.map((l) => l.topic))].map((t) => [t, log.filter((l) => l.topic === t).length])), repeats, olderAfterNewer: backwards,
    ordersNotFirstAnnouncedByCreate: [...firsts.values()].filter((t) => t !== 'orders/create').length, delayMs: { middle: delay[Math.floor(delay.length / 2)], longest: delay.at(-1) } };
}
