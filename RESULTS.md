# Results

Made by `npm start`. Stock at the end of one run of 200 order changes over 12 products, sent over HTTP:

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

The same test with 20 other sets of orders:

| What goes wrong | Simple, right at the end | Remembers ids, right at the end | Careful, right at the end | Careful, longest time wrong |
|---|---|---|---|---|
| Nothing goes wrong | 20 of 20 | 20 of 20 | 20 of 20 | 1 min |
| Repeated: 1 in 5 messages comes twice | 0 of 20 | 20 of 20 | 20 of 20 | 1 min |
| Repeated with a new id: 1 in 5 | 0 of 20 | 0 of 20 | 20 of 20 | 1 min |
| Late: 1 in 4 comes up to 90 minutes late | 0 of 20 | 0 of 20 | 20 of 20 | 14 min |
| Missing: 1 in 10 never comes | 0 of 20 | 0 of 20 | 20 of 20 | 14 min |
| Forged: 20 fake messages | 20 of 20 | 20 of 20 | 20 of 20 | 1 min |
| Stock system does the work, but 1 in 10 answers is lost | 0 of 20 | 0 of 20 | 20 of 20 | 1 min |
| The same, and the stock system cannot spot a repeat | 0 of 20 | 0 of 20 | 0 of 20 | 965 min |
| App stops for 2 minutes, 10 times | 17 of 20 | 17 of 20 | 20 of 20 | 3 min |
| App is down for 5 hours, and Shopify removes the webhook | 0 of 20 | 0 of 20 | 20 of 20 | 300 min |
| Everything at once | 0 of 20 | 0 of 20 | 20 of 20 | 314 min |
