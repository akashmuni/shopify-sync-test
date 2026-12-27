// A stand-in for a Shopify store: orders that change, signed webhooks, and an order list you can filter by update time.
// Header names, the signature and the retry limits follow shopify.dev (read December 2026).
import { createHmac } from 'node:crypto';

export const SKUS = Array.from({ length: 12 }, (_, i) => `SKU-${String(i + 1).padStart(2, '0')}`);
export const MINUTE = 60_000;

/** Small seeded random generator, so every run gives the same faults. */
export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const sign = (body, secret) => createHmac('sha256', secret).update(body).digest('base64');

export class Shop {
  constructor({ secret, start }) {
    this.secret = secret;
    this.start = start;
    this.orders = new Map();
    this.subscribed = true;
    this.reads = 0;
  }

  /** Decide every change up front: exactly `count` events, one every three minutes on average. */
  static plan({ count, seed, start }) {
    const r = random(seed), events = [], open = [];
    let at = start, id = 1000;
    while (events.length < count) {
      at += Math.round((1 + r() * 4) * MINUTE);
      const roll = r();
      if (open.length < 5 || roll < 0.55) {
        const skus = [...SKUS].sort(() => r() - 0.5).slice(0, 1 + Math.floor(r() * 3));
        const order = { id: ++id, cancelled_at: null, line_items: skus.map((sku) => ({ sku, current_quantity: 1 + Math.floor(r() * 4) })) };
        open.push(order);
        events.push({ at, topic: 'orders/create', order: structuredClone(order) });
      } else {
        const order = open[Math.floor(r() * open.length)];
        if (roll < 0.85) {
          const line = order.line_items[Math.floor(r() * order.line_items.length)];
          line.current_quantity = (line.current_quantity + 1 + Math.floor(r() * 3)) % 5;
          events.push({ at, topic: 'orders/updated', order: structuredClone(order) });
        } else {
          order.cancelled_at = new Date(at).toISOString();
          open.splice(open.indexOf(order), 1);
          events.push({ at, topic: 'orders/cancelled', order: structuredClone(order) });
        }
      }
    }
    return events.map((e, i) => ({ ...e, webhookId: `wh-${seed}-${i}`, order: { ...e.order, updated_at: new Date(e.at).toISOString() } }));
  }

  /** The change happens in the store, whether or not anyone hears about it. */
  apply(event) { this.orders.set(event.order.id, event.order); }

  message(event, extra = {}) {
    const body = JSON.stringify(event.order);
    return { body, headers: { 'content-type': 'application/json', 'x-shopify-topic': event.topic, 'x-shopify-webhook-id': event.webhookId,
      'x-shopify-triggered-at': new Date(event.at).toISOString(), 'x-shopify-hmac-sha256': sign(body, this.secret), ...extra } };
  }

  // What an app can ask the store.
  subscribe() { this.subscribed = true; }
  order(id) { this.reads++; return structuredClone(this.orders.get(id)); }
  updatedSince(ms) { this.reads++; return [...this.orders.values()].filter((o) => Date.parse(o.updated_at) >= ms).map((o) => o.id); }

  /** What the stock should be, worked out from the orders themselves. */
  truth(initial) {
    const stock = Object.fromEntries(SKUS.map((s) => [s, initial]));
    for (const o of this.orders.values()) if (!o.cancelled_at) for (const l of o.line_items) stock[l.sku] -= l.current_quantity;
    return stock;
  }
}
