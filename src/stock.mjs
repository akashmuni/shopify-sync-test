// A stand-in for the stock system (ERP). It can do the work and then lose the answer, which is what a timeout looks like from outside.
import { SKUS } from './shop.mjs';

export class StockSystem {
  constructor({ initial, loseAnswer = () => false, keys = true }) {
    this.keys = keys; // false: a stock system that cannot tell a repeat from a new move
    this.stock = Object.fromEntries(SKUS.map((s) => [s, initial]));
    this.seen = new Set();
    this.loseAnswer = loseAnswer;
    this.calls = 0;
  }

  /** Move stock by `by`. A repeated `key` changes nothing. */
  move({ sku, by, key }) {
    if (!this.keys) key = undefined;
    this.calls++;
    if (!(key && this.seen.has(key))) {
      this.stock[sku] += by;
      if (key) this.seen.add(key);
    }
    if (this.loseAnswer()) throw new Error('timeout: no answer from the stock system');
  }
}
