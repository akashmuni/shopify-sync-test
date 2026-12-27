// Four ways to keep the stock system in step with the store. Same webhooks, same faults, different care.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { MINUTE } from './shop.mjs';

/** Check the signature on the raw bytes, before parsing anything. */
export function genuine(raw, header, secret) {
  const a = Buffer.from(createHmac('sha256', secret).update(raw).digest('base64')), b = Buffer.from(String(header ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Shopify keeps a removed line on the order with current_quantity 0, so every line that ever counted is still here.
// The same product can be on two lines, so add them up.
export function wanted(o) {
  const out = {};
  for (const l of o.line_items) out[l.sku] = (out[l.sku] ?? 0) + (o.cancelled_at ? 0 : l.current_quantity);
  return out;
}

/** 1. Does the work as each message arrives and trusts what the message says. */
export class Simple {
  constructor({ stock }) { this.stock = stock; this.last = new Map(); }
  // Counts an order in full when it is "created". Reasonable, but a real store announces a new order twice.
  receive({ topic, order }) {
    const before = topic === 'orders/create' ? {} : this.last.get(order.id) ?? {}, now = wanted(order);
    this.last.set(order.id, now);
    for (const [sku, qty] of Object.entries(now)) {
      const by = (before[sku] ?? 0) - qty;
      if (!by) continue;
      try { this.stock.move({ sku, by }); } catch { try { this.stock.move({ sku, by }); } catch { /* gave up after one more try */ } }
    }
  }
  work() {}
  sweep() {}
}

/** 2. The same, but it remembers message ids, so a repeat is ignored. */
export class RemembersIds extends Simple {
  constructor(o) { super(o); this.ids = new Set(); }
  receive(m) { if (this.ids.has(m.id)) return; this.ids.add(m.id); super.receive(m); }
}

/** 3. Simple, but it compares every message with what it last knew about the order, whatever the message is called. */
export class Compares extends Simple {
  receive({ order }) { super.receive({ topic: 'any', order }); }
}

/**
 * 4. Treats a message as a hint, never as the truth.
 *    - Saves the order number and answers straight away. The work happens after.
 *    - Asks the store what the order looks like now, so late and mixed-up messages cannot do harm.
 *    - Writes down each stock move with its own key before sending it, so a lost answer can be tried again safely.
 *    - Every 15 minutes asks the store what changed, so a message that never came is still found.
 */
export class Careful {
  constructor({ shop, stock, file = ':memory:', start, every = 15 * MINUTE, overlap = 10 * MINUTE }) {
    Object.assign(this, { shop, stock, every, overlap });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS todo (order_id INTEGER PRIMARY KEY, news INTEGER);
      CREATE TABLE IF NOT EXISTS done (order_id INTEGER, sku TEXT, qty INTEGER, n INTEGER, PRIMARY KEY (order_id, sku));
      CREATE TABLE IF NOT EXISTS moves (key TEXT PRIMARY KEY, order_id INTEGER, sku TEXT, by INTEGER, qty INTEGER, n INTEGER);
      CREATE TABLE IF NOT EXISTS mark (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER);`);
    this.db.prepare('INSERT OR IGNORE INTO mark VALUES (1, ?)').run(start);
  }

  // `news` goes up each time, so a message that comes while the store is being asked is not lost.
  receive({ order }) { this.db.prepare('INSERT INTO todo VALUES (?, 1) ON CONFLICT DO UPDATE SET news = news + 1').run(order.id); }

  /** Run one at a time: wait for the last call to end before the next. */
  async work() {
    await this.finishMoves();
    for (const { order_id, news } of this.db.prepare('SELECT order_id, news FROM todo').all()) {
      const order = await this.shop.order(order_id);
      if (order) for (const [sku, qty] of Object.entries(wanted(order))) {
        const had = this.db.prepare('SELECT qty, n FROM done WHERE order_id = ? AND sku = ?').get(order_id, sku) ?? { qty: 0, n: 0 };
        // A move that is still waiting for its answer must finish before the next one for the same line.
        const open = this.db.prepare('SELECT 1 FROM moves WHERE order_id = ? AND sku = ?').get(order_id, sku);
        if (open || had.qty === qty) continue;
        this.db.prepare('INSERT INTO moves VALUES (?, ?, ?, ?, ?, ?)').run(`${order_id}:${sku}:${had.n + 1}`, order_id, sku, had.qty - qty, qty, had.n + 1);
      }
      await this.finishMoves();
      const left = this.db.prepare('SELECT 1 FROM moves WHERE order_id = ?').get(order_id);
      if (!left) this.db.prepare('DELETE FROM todo WHERE order_id = ? AND news = ?').run(order_id, news);
    }
  }

  async finishMoves() {
    for (const m of this.db.prepare('SELECT * FROM moves').all()) {
      try { await this.stock.move({ sku: m.sku, by: m.by, key: m.key }); } catch { continue; }
      this.db.exec('BEGIN');
      this.db.prepare('INSERT OR REPLACE INTO done VALUES (?, ?, ?, ?)').run(m.order_id, m.sku, m.qty, m.n);
      this.db.prepare('DELETE FROM moves WHERE key = ?').run(m.key);
      this.db.exec('COMMIT');
    }
  }

  async sweep(now) {
    const { at } = this.db.prepare('SELECT at FROM mark').get();
    if (now - at < this.every) return;
    await this.shop.subscribe(); // Shopify removes a webhook after repeated failures, so ask for it again.
    for (const id of await this.shop.updatedSince(at - this.overlap)) this.receive({ order: { id } });
    this.db.prepare('UPDATE mark SET at = ?').run(now);
  }

  close() { this.db.close(); }
}
