# Shopify sync test

Does your stock stay right when Shopify's messages come late, come twice, or never come?

Shopify tells other systems about an order by sending a webhook. Its own documents say those can repeat, arrive in the wrong order, or not arrive. This repo plays 200 order changes through three ways of handling them, breaks things on purpose, and counts the stock at the end.

## Results

| What goes wrong | Simple | Remembers ids | Careful |
|---|---|---|---|
| Nothing goes wrong | All right | All right | All right |
| Repeated: 1 in 5 messages comes twice | 12 of 12 wrong, 129 units | All right | All right |
| Repeated with a new id: 1 in 5 | 12 of 12 wrong, 129 units | 12 of 12 wrong, 129 units | All right |
| Late: 1 in 4 comes up to 90 minutes late | 10 of 12 wrong, 27 units | 10 of 12 wrong, 27 units | All right |
| Missing: 1 in 10 never comes | 11 of 12 wrong, 42 units | 11 of 12 wrong, 42 units | All right |
| Forged: 20 fake messages | All right | All right | All right |
| Stock system does the work, but 1 in 10 answers is lost | 10 of 12 wrong, 57 units | 10 of 12 wrong, 57 units | All right |
| The same, and the stock system cannot spot a repeat | 10 of 12 wrong, 57 units | 10 of 12 wrong, 57 units | 8 of 12 wrong, 45 units |
| App stops for 2 minutes, 10 times | All right | All right | All right |
| App is down for 5 hours, and Shopify removes the webhook | 12 of 12 wrong, 173 units | 12 of 12 wrong, 173 units | All right |
| Everything at once | 11 of 12 wrong, 118 units | 11 of 12 wrong, 158 units | All right |

"All right" means every product had the correct stock at the end. I ran the same test with 20 other sets of orders and the pattern held. All numbers are in [RESULTS.md](RESULTS.md).

## Run it

You need Node 24 or newer. There is nothing to install.

```
npm start   # the whole test, under a minute
npm test    # the checks on the test itself
npm run live   # the same three versions on a real development store (see below)
```

## The three versions

All three are in [`src/sync.mjs`](src/sync.mjs) and check the signature first.

1. **Simple.** Changes the stock as each message arrives and trusts what it says.
2. **Remembers ids.** The same, but skips a message id it has seen before.
3. **Careful.** Uses a message only as a hint:
   - saves the order number, answers at once, and works afterwards
   - asks the store what the order looks like now, so a late message can't bring back old numbers
   - writes down each stock move with its own key before sending it, so it can try again safely
   - asks the store every 15 minutes what changed, so a message that never came is still found

## Where the careful version is weak

- **A stock system that can't spot a repeat.** If it does the work, loses the answer and has no way to recognise the second try, the careful version is wrong too. The table shows it. Before you connect one, ask: "Can I send you a key, so the same move is never counted twice?" If the answer is no, compare the stock counts every night.
- **It is behind for a while.** With a lost message the stock was wrong for up to 14 minutes, because the check runs every 15. Someone can buy the last item in that time. When the app was down for five hours, the stock was wrong for five hours.
- **It only looks at orders.** It does not notice stock that someone changes by hand, and it does not cover returns, several warehouses or very old orders.

## What is real and what is not

The store and the stock system here are small stand-ins, so anyone can run this without an account. The orders are made up. Three things follow [Shopify's documents](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries), read on 28 December 2026: the message headers, the signature, and the retries (8 more tries over 4 hours, then a webhook that was set up through the Admin API is removed). The gaps between tries are my guess, because Shopify doesn't publish them.

`npm run live` runs the same three versions on a real development store, with real orders and real webhooks. It has been rehearsed against a pretend store only (`test/live.test.mjs`). The real result will be added here when it has run, whatever it shows. To try it, make an app in the Shopify Dev Dashboard with the product, order and order edit scopes, install it on an empty development store, and set `SHOPIFY_SHOP`, `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET`. It opens a temporary public address through localhost.run, and removes its webhooks when it ends.

Getting it ready for a real store turned up a fault in my own careful version. If a second message about an order came while it was still asking the store about the first one, the second was forgotten until the next 15 minute check. That is fixed, and there is a test for it.

In the "new id" row, `X-Shopify-Event-Id` would show that both messages come from one event. Shopify describes it as a way to link messages, not to skip them, so the second version doesn't use it. It would not help with late or missing messages either.

## More

The longer explanation is in [Shopify ERP integration](https://akashmuni.com/blog/shopify-erp-integration). Found a mistake? Please open an issue.

Made by [Akash Muni](https://akashmuni.com). MIT licence.
