# Shopify sync test

Does your stock stay right when Shopify's messages come late, come twice, or never come?

Shopify tells other systems about an order by sending a webhook. Its own documents say those can repeat, arrive in the wrong order, or not arrive. This repo plays order changes through four ways of handling them, breaks things on purpose, and counts the stock at the end. It has run on a real Shopify test store and on a pretend one you can run yourself.

## Results on a real Shopify store

28 December 2026, India time: a free development store, 60 changes (33 new orders, 18 edits, 9 cancellations), 102 real messages, 12 products. Messages came about 2.4 seconds after the change.

| On a real store | Simple | Remembers ids | Compares | Careful |
|---|---|---|---|---|
| Messages exactly as Shopify sent them | 12 of 12 wrong, 185 units | 12 of 12 wrong, 185 units | All right | All right |
| 1 in 5 messages handed over twice | 12 of 12 wrong, 226 units | 12 of 12 wrong, 185 units | All right | All right |
| 1 in 4 held back for up to 2 minutes | 12 of 12 wrong, 148 units | 12 of 12 wrong, 148 units | 5 of 12 wrong, 11 units | All right |
| 1 in 10 thrown away | 12 of 12 wrong, 151 units | 12 of 12 wrong, 151 units | 1 of 12 wrong, 3 units | All right |
| Stock system does the work, but 1 in 10 answers is lost | 12 of 12 wrong, 218 units | 12 of 12 wrong, 218 units | 9 of 12 wrong, 24 units | All right |
| All of these at once | 12 of 12 wrong, 205 units | 12 of 12 wrong, 145 units | 10 of 12 wrong, 39 units | All right |

The first row has nothing broken in it. **For each of the 33 new orders Shopify sent two messages: "updated" first, then "created" a quarter of a second later.** They have different ids, so skipping repeated ids does not help. A program that counts the order when it is updated and again when it is created takes the stock twice.

In the other rows the messages are the same real ones, and my program repeats, delays or drops some of them after they arrive. Every version sees the same day.

Good to know about this run: the orders were made through Shopify's API, not by a shopper at checkout, which may send other messages. It is one run of 12 minutes on one store. A short trial with 6 new orders before it showed the same two messages each time. All 102 messages arrived, none came twice, and 2 came out of order. The careful version checked the store every minute here, not every 15. The raw times are in [`results-live.json`](results-live.json).

## Results on the pretend store

200 changes over about ten hours of pretend time, so it can try things that take too long on a real one:

| What goes wrong | Simple | Remembers ids | Compares | Careful |
|---|---|---|---|---|
| Nothing goes wrong | 12 of 12 wrong, 533 units | 12 of 12 wrong, 533 units | All right | All right |
| Repeated: 1 in 5 messages comes twice | 12 of 12 wrong, 661 units | 12 of 12 wrong, 533 units | 5 of 12 wrong, 11 units | All right |
| Repeated with a new id: 1 in 5 | 12 of 12 wrong, 661 units | 12 of 12 wrong, 661 units | 5 of 12 wrong, 11 units | All right |
| Late: 1 in 4 comes up to 90 minutes late | 12 of 12 wrong, 440 units | 12 of 12 wrong, 440 units | 4 of 12 wrong, 19 units | All right |
| Missing: 1 in 10 never comes | 12 of 12 wrong, 408 units | 12 of 12 wrong, 408 units | 2 of 12 wrong, 4 units | All right |
| Forged: 20 fake messages | 12 of 12 wrong, 533 units | 12 of 12 wrong, 533 units | All right | All right |
| Stock system does the work, but 1 in 10 answers is lost | 12 of 12 wrong, 633 units | 12 of 12 wrong, 633 units | 10 of 12 wrong, 57 units | All right |
| The same, and the stock system cannot spot a repeat | 12 of 12 wrong, 633 units | 12 of 12 wrong, 633 units | 10 of 12 wrong, 57 units | 8 of 12 wrong, 45 units |
| App stops for 2 minutes, 10 times | 12 of 12 wrong, 533 units | 12 of 12 wrong, 533 units | All right | All right |
| App is down for 5 hours, and Shopify removes the webhook | 12 of 12 wrong, 110 units | 12 of 12 wrong, 110 units | 12 of 12 wrong, 178 units | All right |
| Everything at once | 12 of 12 wrong, 93 units | 12 of 12 wrong, 89 units | 12 of 12 wrong, 179 units | All right |

"All right" means every product had the correct stock at the end. I ran the same test with 20 other sets of orders. The careful version came out the same every time. Compares was right in 15 of the 20 when messages repeated. All numbers are in [RESULTS.md](RESULTS.md).

## When Shopify tries again

Shopify says it tries a failed message 8 more times over 4 hours. I couldn't find the times in its documents, so I measured them. Five webhooks on a test store pointed at an address that always answered "503". I made three products, which gave 15 messages, and every one followed the same pattern:

| Try | After the first one |
|---|---|
| 2 | 1 second |
| 3 | 1 minute |
| 4 | 3 minutes |
| 5 | 8 minutes |
| 6 | 30 minutes |
| 7 | 1 hour |
| 8 | 2 hours |
| 9, the last | 4 hours |

- **A short restart is fine.** Four of the eight tries come in the first 8 minutes.
- **After that the gaps are long.** If your app comes back 65 minutes after a message failed, that message comes again almost an hour later. Ask the store what changed as soon as you are back.
- **The message id stayed the same** on every try.
- **The webhooks were still listed more than 40 minutes after the last try.** Shopify's documents say they are removed after 8 failures in a row, so don't count on either.

This was one store on one day, with `products/create` messages, and Shopify can change it. The times are in [`retry-times.json`](retry-times.json).

## Run it

You need Node 24 or newer. There is nothing to install.

```
npm start   # the pretend store, about a minute
npm test    # the checks on the test itself
npm run live   # the same on your own development store (see below)
```

## The four versions

All four are in [`src/sync.mjs`](src/sync.mjs) and check the signature first.

1. **Simple.** Changes the stock as each message arrives. A "created" message counts in full, an "updated" one counts the difference.
2. **Remembers ids.** The same, but skips a message id it has seen before.
3. **Compares.** Ignores what the message is called and always counts the difference from the last message about that order. Fine on a good day. A late or repeated message can bring old numbers back.
4. **Careful.** Uses a message only as a hint:
   - saves the order number, answers at once, and works afterwards
   - asks the store what the order looks like now, so a late message can't bring back old numbers
   - writes down each stock move with its own key before sending it, so it can try again safely
   - asks the store every 15 minutes what changed, so a message that never came is still found

## Where the careful version is weak

- **A stock system that can't spot a repeat.** If it does the work, loses the answer and has no way to recognise the second try, the careful version is wrong too. The table shows it. Before you connect one, ask: "Can I send you a key, so the same move is never counted twice?" If the answer is no, compare the stock counts every night.
- **It is behind for a while.** With a lost message the stock was wrong for up to 14 minutes, because the check runs every 15. Someone can buy the last item in that time. When the app was down for five hours, the stock was wrong for five hours.
- **It only looks at orders.** It does not notice stock that someone changes by hand, and it does not cover returns, several warehouses or very old orders.

## What is real and what is not

The orders are made up, and the stock system is a small stand-in in both tests. In `npm start` the store is a stand-in too, so anyone can run it without an account. It sends its messages the way the real store did. The headers, the signature and the number of retries (8 more tries over 4 hours, then a webhook that was set up through the Admin API is removed) follow [Shopify's documents](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries), read on 28 December 2026. The times between tries are the ones I measured, above.

My first pretend store sent only one message for a new order, so the simple version looked fine when nothing went wrong. The real store showed that was too kind.

To run it on your own store, make an app in the Shopify Dev Dashboard with the product, order and order edit scopes, allow it to read orders under "Protected customer data", and install it on an empty development store. Then set `SHOPIFY_SHOP`, `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET`. Set `PUBLIC_URL` to an https address that reaches your computer, and `PORT` to match. Without them it opens a temporary address through localhost.run, and mine dropped after three minutes. The run checks the address all the time and saves nothing if it fails. It removes its webhooks when it ends.

Getting it ready also turned up a fault in my own careful version. If a second message about an order came while it was still asking the store about the first one, the second was forgotten until the next 15 minute check. That is fixed, and there is a test for it.

In the "new id" row, `X-Shopify-Event-Id` would show that both messages come from one event. Shopify describes it as a way to link messages, not to skip them, so the second version doesn't use it. It would not help with late or missing messages either.

## More

The longer explanation is in [Shopify ERP integration](https://akashmuni.com/blog/shopify-erp-integration). Found a mistake? Please open an issue.

Made by [Akash Muni](https://akashmuni.com). MIT licence.
