import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { play } from '../src/run.mjs';
import { Shop, sign } from '../src/shop.mjs';
import { StockSystem } from '../src/stock.mjs';
import { Careful, genuine, wanted } from '../src/sync.mjs';

test('the plan has exactly 200 changes and is the same every time', () => {
  const a = Shop.plan({ count: 200, seed: 3, start: 0 }), b = Shop.plan({ count: 200, seed: 3, start: 0 });
  assert.equal(a.length, 200);
  assert.deepEqual(a, b);
  assert.ok(['orders/create', 'orders/updated', 'orders/cancelled'].every((t) => a.some((e) => e.topic === t)));
});

test('only a correct signature on the exact bytes is accepted', () => {
  const body = '{"id":1}', good = sign(body, 's');
  assert.equal(genuine(Buffer.from(body), good, 's'), true);
  assert.equal(genuine(Buffer.from('{"id": 1}'), good, 's'), false);
  assert.equal(genuine(Buffer.from(body), good, 'other'), false);
  for (const h of [undefined, '', 'x', good + good]) assert.equal(genuine(Buffer.from(body), h, 's'), false);
});

test('fake messages are refused and change nothing', async () => {
  for (const v of ['simple', 'remembers', 'compares', 'careful']) {
    const x = await play(v, 'forged', { http: true }), without = await play(v, 'clean');
    assert.deepEqual([x.refused, x.unitsOff], [20, without.unitsOff], v);
  }
});

test('the faults are real: the simple version goes wrong', async () => {
  for (const f of ['repeated', 'newId', 'late', 'missing', 'lostAnswer', 'outage', 'all']) assert.ok((await play('simple', f)).unitsOff > 0, f);
});

test('the careful version ends right after every fault it can handle', async () => {
  for (const f of ['clean', 'repeated', 'newId', 'late', 'missing', 'lostAnswer', 'restarts', 'outage', 'all']) {
    const x = await play('careful', f, { seed: 42 });
    assert.deepEqual([x.unitsOff, x.stillWrong], [0, false], f);
  }
});

test('comparing with the last known order is enough on a good day only', async () => {
  assert.equal((await play('compares', 'clean')).unitsOff, 0);
  // A repeat that comes after newer news brings the old numbers back.
  for (const f of ['repeated', 'late', 'missing', 'lostAnswer', 'outage', 'all']) assert.ok((await play('compares', f)).unitsOff > 0, f);
  assert.ok((await play('simple', 'clean')).unitsOff > 0);
});

test('the careful version has a known weak spot: a stock system that cannot spot a repeat', async () => {
  assert.ok((await play('careful', 'noKeys')).unitsOff > 0);
});

test('a message that comes while the store is being asked is not lost', async () => {
  let qty = 2, app;
  const at = (n) => ({ id: 1, cancelled_at: null, line_items: [{ sku: 'SKU-01', current_quantity: n }] });
  const stock = new StockSystem({ initial: 10 });
  const shop = { subscribe() {}, async order() { const seen = at(qty); if (qty === 2) { qty = 5; app.receive({ order: at(5) }); } return seen; } };
  app = new Careful({ shop, stock, start: 0 });
  app.receive({ order: at(2) });
  await app.work(); await app.work(); app.close();
  assert.equal(stock.stock['SKU-01'], 5);
});

test('the same product on two lines is added up', () => {
  assert.deepEqual(wanted({ cancelled_at: null, line_items: [{ sku: 'A', current_quantity: 1 }, { sku: 'A', current_quantity: 2 }] }), { A: 3 });
});

test('stopped between sending a move and hearing back, it does not count twice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-test-')), file = join(dir, 's.db');
  const shop = new Shop({ secret: 's', start: 0 }), order = { id: 1, updated_at: new Date(0).toISOString(), cancelled_at: null, line_items: [{ sku: 'SKU-01', current_quantity: 3 }] };
  shop.apply({ order });
  let lose = true;
  const stock = new StockSystem({ initial: 10, loseAnswer: () => lose });
  let app = new Careful({ shop, stock, file, start: 0 });
  app.receive({ order }); await app.work(); app.close();
  assert.equal(stock.stock['SKU-01'], 7);
  lose = false;
  app = new Careful({ shop, stock, file, start: 0 });
  await app.work(); await app.work(); app.close();
  assert.equal(stock.stock['SKU-01'], 7);
  // The next change still gets through.
  shop.apply({ order: { ...order, cancelled_at: new Date(1).toISOString() } });
  app = new Careful({ shop, stock, file, start: 0 });
  app.receive({ order }); await app.work(); app.close();
  assert.equal(stock.stock['SKU-01'], 10);
  rmSync(dir, { recursive: true });
});
