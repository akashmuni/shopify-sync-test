// Three ways to keep the stock system in step with the store. Same webhooks, same faults, different care.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { MINUTE } from './shop.mjs';

/** Check the signature on the raw bytes, before parsing anything. */
export function genuine(raw, header, secret) {
  const a = Buffer.from(createHmac('sha256', secret).update(raw).digest('base64')), b = Buffer.from(String(header ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Shopify keeps a removed line on the order with current_quantity 0, so every line that ever counted is still here.
const wanted = (o) => Object.fromEntries(o.line_items.map((l) => [l.sku, o.cancelled_at ? 0 : l.current_quantity]));

/** 1. Does the work as each message arrives and trusts what the message says. */
export class Simple {
  constructor({ stock }) { this.stock = stock; this.last = new Map(); }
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

/**
 * 3. Treats a message as a hint, never as the truth.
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
      CREATE TABLE IF NOT EXISTS todo (order_id INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS done (order_id INTEGER, sku TEXT, qty INTEGER, n INTEGER, PRIMARY KEY (order_id, sku));
      CREATE TABLE IF NOT EXISTS moves (key TEXT PRIMARY KEY, order_id INTEGER, sku TEXT, by INTEGER, qty INTEGER, n INTEGER);
      CREATE TABLE IF NOT EXISTS mark (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER);`);
    this.db.prepare('INSERT OR IGNORE INTO mark VALUES (1, ?)').run(start);
  }

  receive({ order }) { this.db.prepare('INSERT OR IGNORE INTO todo VALUES (?)').run(order.id); }

  work() {
    this.finishMoves();
    for (const { order_id } of this.db.prepare('SELECT order_id FROM todo').all()) {
      const order = this.shop.order(order_id);
      if (order) for (const [sku, qty] of Object.entries(wanted(order))) {
        const had = this.db.prepare('SELECT qty, n FROM done WHERE order_id = ? AND sku = ?').get(order_id, sku) ?? { qty: 0, n: 0 };
        // A move that is still waiting for its answer must finish before the next one for the same line.
        const open = this.db.prepare('SELECT 1 FROM moves WHERE order_id = ? AND sku = ?').get(order_id, sku);
        if (open || had.qty === qty) continue;
        this.db.prepare('INSERT INTO moves VALUES (?, ?, ?, ?, ?, ?)').run(`${order_id}:${sku}:${had.n + 1}`, order_id, sku, had.qty - qty, qty, had.n + 1);
      }
      this.finishMoves();
      const left = this.db.prepare('SELECT 1 FROM moves WHERE order_id = ?').get(order_id);
      if (!left) this.db.prepare('DELETE FROM todo WHERE order_id = ?').run(order_id);
    }
  }

  finishMoves() {
    for (const m of this.db.prepare('SELECT * FROM moves').all()) {
      try { this.stock.move({ sku: m.sku, by: m.by, key: m.key }); } catch { continue; }
      this.db.exec('BEGIN');
      this.db.prepare('INSERT OR REPLACE INTO done VALUES (?, ?, ?, ?)').run(m.order_id, m.sku, m.qty, m.n);
      this.db.prepare('DELETE FROM moves WHERE key = ?').run(m.key);
      this.db.exec('COMMIT');
    }
  }

  sweep(now) {
    const { at } = this.db.prepare('SELECT at FROM mark').get();
    if (now - at < this.every) return;
    this.shop.subscribed = true; // Shopify removes a webhook after repeated failures, so ask for it again.
    for (const id of this.shop.updatedSince(at - this.overlap)) this.receive({ order: { id } });
    this.db.prepare('UPDATE mark SET at = ?').run(now);
  }

  close() { this.db.close(); }
}
