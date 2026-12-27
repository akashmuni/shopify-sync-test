// A rehearsal of the real-store run: a pretend Shopify that sends real signed messages over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runLive, listen } from '../src/live.mjs';
import { connect } from '../src/shopify.mjs';
import { sign } from '../src/shop.mjs';

const SECRET = 'rehearsal';
class PretendShopify {
  orders = new Map(); reads = 0; subscribedAgain = 0; n = 0; on = false; sending = [];
  async subscribe() { if (!this.on) { this.on = true; this.subscribedAgain += 3; } }
  async order(id) { this.reads++; return structuredClone(this.orders.get(id)); }
  async updatedSince(ms) { this.reads++; return [...this.orders.values()].filter((o) => Date.parse(o.updated_at) >= ms).map((o) => o.id); }
  async product(sku) { return `variant-${sku}`; }
  send(topic, o) {
    o.updated_at = new Date().toISOString();
    const body = JSON.stringify(o), id = `m${++this.n}`;
    this.sending.push(fetch(this.url, { method: 'POST', body, headers: { 'x-shopify-topic': topic, 'x-shopify-webhook-id': id, 'x-shopify-event-id': id, 'x-shopify-triggered-at': o.updated_at, 'x-shopify-hmac-sha256': sign(body, SECRET) } }).then((r) => r.status));
  }
  // A real store sends "updated" just before "created" for a new order.
  async newOrder(lines) { const o = { id: 5000 + this.orders.size, cancelled_at: null, line_items: lines.map((l) => ({ sku: l.sku, current_quantity: l.quantity })) }; this.orders.set(o.id, o); this.send('orders/updated', o); await this.sending.at(-1); this.send('orders/create', o); return o.id; }
  async changeQuantity(id, sku, q) { const o = this.orders.get(id), l = o.line_items.find((l) => l.sku === sku); if (!l.current_quantity) throw new Error('The line item cannot be edited because it is removed'); l.current_quantity = q; this.send('orders/updated', o); }
  async cancel(id) { const o = this.orders.get(id); o.cancelled_at = new Date().toISOString(); this.send('orders/cancelled', o); }
}

test('the real-store run, rehearsed', async () => {
  const shop = new PretendShopify();
  const x = await runLive({ shop, secret: SECRET, count: 80, every: 200, overlap: 1000, lateBy: 400, settle: 1500, tick: 20, orderGap: 5, changeGap: 25, say() {}, setAddress: (p) => { shop.url = shop.address = `http://127.0.0.1:${p}/webhooks`; } });
  assert.equal(x.changes.create + x.changes.edit + x.changes.cancel, 80);
  assert.equal(x.messages.count, 80 + x.changes.create);
  assert.deepEqual(x.errors, []);
  assert.ok(x.address.checks > 0 && x.address.failed === 0);
  assert.equal(x.ordersNeverAnnounced, 0);
  const off = (fault, version) => x.table.find((t) => t.fault === fault && t.version === version).unitsOff;
  for (const t of x.table.filter((t) => t.version === 'careful')) assert.equal(t.unitsOff, 0, t.fault);
  assert.equal(off('asSent', 'compares'), 0);
  assert.ok(off('asSent', 'simple') > 0);
  for (const f of ['repeated', 'missing', 'lostAnswer', 'all']) assert.ok(off(f, 'simple') > 0, f);
  for (const f of ['missing', 'lostAnswer', 'all']) assert.ok(off(f, 'compares') > 0, `compares ${f}`);
});

test('the web server refuses bad signatures and other pages', async () => {
  let got = 0;
  const web = await listen({ port: 0, secret: SECRET, onMessage: () => got++ }), url = `http://127.0.0.1:${web.port}`;
  const post = (path, body, sig) => fetch(url + path, { method: 'POST', body, headers: { 'x-shopify-hmac-sha256': sig } }).then((r) => r.status);
  assert.equal(await post('/webhooks', '{"id":1}', 'nope'), 401);
  assert.equal(await post('/other', '{"id":1}', sign('{"id":1}', SECRET)), 404);
  assert.equal((await fetch(url + '/webhooks')).status, 404);
  assert.equal(got, 0);
  assert.equal(await post('/webhooks', '{"id":1}', sign('{"id":1}', SECRET)), 200);
  web.state.closed = true;
  assert.equal(await post('/webhooks', '{"id":1}', sign('{"id":1}', SECRET)), 503);
  assert.equal(got, 1);
  await web.close();
});

test('a change with an unclear answer is never sent twice, a read is', async () => {
  let calls = 0;
  const fetch = async (url) => url.endsWith('access_token') ? new Response('{"access_token":"x"}') : ++calls === 1 ? new Response('', { status: 502 }) : new Response('{"data":{}}');
  const ask = await connect({ shop: 's', id: 'i', secret: 's', fetch });
  await assert.rejects(ask('mutation { a }'), /502/);
  assert.equal(calls, 1);
  calls = 0;
  await ask('{ a }');
  assert.equal(calls, 2);
});
