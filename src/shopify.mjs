// The few things this test needs from a real Shopify store, through the GraphQL Admin API.
const API = '2026-10';
const TOPICS = ['ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_CANCELLED'];
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Ask for a token (it lasts a day) and return a function that runs a query. */
export async function connect({ shop, id, secret, fetch = globalThis.fetch }) {
  const base = `https://${shop}.myshopify.com/admin`, timeout = () => AbortSignal.timeout(20_000);
  const r = await fetch(`${base}/oauth/access_token`, { method: 'POST', signal: timeout(), body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }) });
  if (!r.ok) throw new Error(`Shopify gave no token: ${r.status}`);
  const { access_token } = await r.json();
  return async function ask(query, variables = {}) {
    for (let tries = 0; ; tries++) {
      const a = await fetch(`${base}/api/${API}/graphql.json`, { method: 'POST', signal: timeout(), headers: { 'content-type': 'application/json', 'x-shopify-access-token': access_token }, body: JSON.stringify({ query, variables }) });
      const j = a.ok ? await a.json() : { errors: `HTTP ${a.status}` };
      const busy = a.status === 429 || a.status >= 500 || j.errors?.some?.((e) => e.extensions?.code === 'THROTTLED');
      // Only a read may be repeated blindly. A change that got an unclear answer might have worked.
      if (busy && tries < 5 && !(a.status >= 500 && query.trimStart().startsWith('mutation'))) { await wait(1000 * 2 ** tries); continue; }
      if (j.errors) throw new Error(JSON.stringify(j.errors));
      for (const v of Object.values(j.data)) for (const k of ['userErrors', 'orderCancelUserErrors']) if (v?.[k]?.length) throw new Error(JSON.stringify(v[k]));
      return j.data;
    }
  };
}

export class LiveShop {
  constructor({ ask, address, tag }) { Object.assign(this, { ask, address, tag, reads: 0, subscribedAgain: 0 }); }

  async order(id) {
    this.reads++;
    const { order: o } = await this.ask(`query($id: ID!) { order(id: $id) { legacyResourceId cancelledAt lineItems(first: 50) { nodes { sku currentQuantity } } } }`, { id: `gid://shopify/Order/${id}` });
    return o && { id: Number(o.legacyResourceId), cancelled_at: o.cancelledAt, line_items: o.lineItems.nodes.map((l) => ({ sku: l.sku, current_quantity: l.currentQuantity })) };
  }

  async updatedSince(ms) {
    const ids = [];
    for (let after = null; ;) {
      this.reads++;
      const { orders } = await this.ask(`query($q: String, $after: String) { orders(first: 100, after: $after, sortKey: UPDATED_AT, query: $q) { nodes { legacyResourceId } pageInfo { hasNextPage endCursor } } }`, { after, q: `updated_at:>='${new Date(ms).toISOString()}' AND tag:${this.tag}` });
      ids.push(...orders.nodes.map((n) => Number(n.legacyResourceId)));
      if (!orders.pageInfo.hasNextPage) return ids;
      after = orders.pageInfo.endCursor;
    }
  }

  webhooks() { return this.ask(`{ webhookSubscriptions(first: 50) { nodes { id topic uri } } }`).then((d) => d.webhookSubscriptions.nodes); }

  /** Make sure every webhook is there. Shopify may have removed one after too many failures. */
  async subscribe() {
    const have = await this.webhooks();
    for (const topic of TOPICS) if (!have.some((w) => w.topic === topic && w.uri === this.address)) {
      this.subscribedAgain++;
      await this.ask(`mutation($t: WebhookSubscriptionTopic!, $w: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $t, webhookSubscription: $w) { webhookSubscription { id } userErrors { field message } } }`, { t: topic, w: { uri: this.address } });
    }
  }
  /** Remove only the webhooks that point at this run. */
  async unsubscribe() {
    for (const w of await this.webhooks()) if (w.uri === this.address) await this.ask(`mutation($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { message } } }`, { id: w.id });
  }

  // The shopkeeper's side: things that change in the store.
  async product(sku) {
    const found = await this.ask(`query($q: String) { productVariants(first: 5, query: $q) { nodes { id sku } } }`, { q: `sku:${sku}` });
    const old = found.productVariants.nodes.find((v) => v.sku === sku);
    if (old) return old.id;
    const { productSet } = await this.ask(`mutation($p: ProductSetInput!) { productSet(synchronous: true, input: $p) { product { variants(first: 1) { nodes { id } } } userErrors { field message } } }`,
      { p: { title: `Test product ${sku}`, productOptions: [{ name: 'Size', values: [{ name: 'One size' }] }], variants: [{ optionValues: [{ optionName: 'Size', name: 'One size' }], sku, price: '10.00' }] } });
    return productSet.product.variants.nodes[0].id;
  }
  async newOrder(lines) {
    const { orderCreate } = await this.ask(`mutation($o: OrderCreateOrderInput!) { orderCreate(order: $o) { order { legacyResourceId } userErrors { field message } } }`,
      { o: { test: true, tags: [this.tag], lineItems: lines.map((l) => ({ variantId: l.variant, quantity: l.quantity })) } });
    return Number(orderCreate.order.legacyResourceId);
  }
  async changeQuantity(id, sku, quantity) {
    const { orderEditBegin: { calculatedOrder: c } } = await this.ask(`mutation($id: ID!) { orderEditBegin(id: $id) { calculatedOrder { id lineItems(first: 50) { nodes { id sku } } } userErrors { field message } } }`, { id: `gid://shopify/Order/${id}` });
    await this.ask(`mutation($id: ID!, $line: ID!, $q: Int!) { orderEditSetQuantity(id: $id, lineItemId: $line, quantity: $q) { calculatedOrder { id } userErrors { field message } } }`, { id: c.id, line: c.lineItems.nodes.find((l) => l.sku === sku).id, q: quantity });
    await this.ask(`mutation($id: ID!) { orderEditCommit(id: $id, notifyCustomer: false) { order { id } userErrors { field message } } }`, { id: c.id });
  }
  async cancel(id) {
    await this.ask(`mutation($id: ID!) { orderCancel(orderId: $id, reason: OTHER, restock: false, notifyCustomer: false, refundMethod: { originalPaymentMethodsRefund: false }) { job { id } orderCancelUserErrors { field message } } }`, { id: `gid://shopify/Order/${id}` });
  }
}
