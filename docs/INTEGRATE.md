# Taking a subscription with Berth

For a service that sells a plan and wants its server to know who has paid. Four steps; the first three are a
command or a tag each, the fourth is about thirty lines of your own server. Everything here runs on testnet
with the commands of this repository (`npm install` first; `npm run berth -- <command>` is the command line).
"The Berth site" below is any copy of the web app; this repository's is `https://androlic1.github.io/berth/`.

The example plan is "Pro", 5 XLM every 30 days. Any Stellar asset works the same way with `--token`.

## 1. An account to be paid into

```
npm run berth -- key new merchant
npm run berth -- use <the contract, C...>
npm run berth -- account open --as merchant
```

The last command prints the account's number and its `W...` address. That address is all a customer or a
button ever needs to know about you. To try this against a contract of your own, `npm run demo` deploys one.

## 2. A button on your site

```html
<script
  src="https://androlic1.github.io/berth/button.js"
  data-to="<your W address>"
  data-price="5"
  data-every="2592000"
  data-name="Pro"
></script>
```

The tag becomes a button, "Subscribe · 5 XLM every 30 days". It is a link to the subscribe page of the Berth
site: there the customer connects a wallet (Varial, xBull or Albedo) and presses one button, which puts money in
an account of their own in the contract and signs one thing, "at most 5 XLM every 30 days to this merchant".
The wallet asks once for each transaction, up to three. The button holds no key,
sets no cookie and makes no request from your page. `button-demo.html` on the Berth site shows a page that
carries one.

If you would rather send a link, by email for instance, this prints the same address the button opens:

```
npm run berth -- plan-link --merchant <your account> --plan pro:5:30d --site https://androlic1.github.io/berth/
```

## 3. A biller

```
npm run berth -- bill run --merchant <your account> --plan pro:5:30d \
    --url https://your-server.example/berth --secret <a secret you choose> \
    --max-fee 0.05 --as merchant
```

It finds every subscription to your account that fits the plan and charges each once per period. It keeps no
database: whether a period is paid is read from the ledger, so it can be stopped, restarted, or run from a
scheduler with `bill once`. The contract refuses any charge above what the customer signed, whoever sends it.
`--max-fee` keeps it from sending a charge when the network would ask more than that for it; such a
subscription is looked at again in the next round.

If you bound yourself by a plan contract (the last section), the biller is
`npm run berth -- bill run --fixed-plan <plan> --as <any funded key>`, with `--purse <contract>` for
subscribers who pay from their wallet and the same `--url` and `--secret`. It needs no key of yours: the plan
bills for whoever asks. By hand, the site's page `#/merchant` bills both kinds of subscriber with one button
and your wallet. A public job runs one round of this biller every day against a standing plan on testnet
([TRY.md](TRY.md#the-daily-job)); for your own plan you run the process yourself. It posts `billing.paid`, `billing.past_due` and `billing.ended`, and frees what
charges have earned so that `berth fixed-plan pay-out` can take it out.
[GUIDE.md](GUIDE.md#subscriptions-that-bill-themselves) has what it does in each case.

## 4. Your server

The biller posts a signed notice to `--url` for each thing that happens:

| Notice             | Meaning                                                   | What to do                        |
| ------------------ | --------------------------------------------------------- | --------------------------------- |
| `billing.paid`     | A period was paid. `data.paid_through` is when it ends    | Give access until `paid_through`  |
| `billing.past_due` | A period is due and the customer's account is short       | Remind the customer               |
| `billing.lapsed`   | It has been short for the grace time (three days)         | Withdraw access                   |
| `billing.ended`    | Cancelled, expired, or the total the customer set reached | Withdraw access at `paid_through` |

A notice is worth reading only if its signature is right. In Node:

```js
import http from 'node:http';
import { verifyNotice } from '@berth/attester';

const SECRET = process.env.BERTH_WEBHOOK_SECRET; // the --secret of the biller
const seen = new Set(); // in a real server: a table with a unique key
const paidThrough = new Map(); // subscription -> Unix seconds

http
  .createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    // The raw body, before any parsing: the signature is over these exact bytes.
    if (!(await verifyNotice(SECRET, request.headers['berth-signature'], body))) {
      response.writeHead(401).end();
      return;
    }
    const notice = JSON.parse(body);
    // The same notice is sent again until it is answered with 2xx, so it may arrive twice.
    if (!seen.has(notice.id)) {
      seen.add(notice.id);
      if (notice.type === 'billing.paid') {
        paidThrough.set(notice.data.subscription, Number(notice.data.paid_through));
      }
      if (notice.type === 'billing.lapsed' || notice.type === 'billing.ended') {
        paidThrough.delete(notice.data.subscription);
      }
    }
    response.writeHead(200).end();
  })
  .listen(8787);
```

`notice.data.subscription` is `<payer account>/<number>`, the name of the subscription in the contract;
`notice.data.payer` is the customer's account, whose `W...` address the subscribe page showed them. A notice
that is not answered with a 2xx status is sent again with growing pauses, from ten seconds up to an hour.

A server that wants to be sure without trusting notices at all can ask the ledger:
`npm run berth -- billing <payer> <number> --price 5` prints where a subscription stands, and `billingOf` in
`@berth/sdk` is the same in code.

## What the customer has

A page of their own, `#/account/<their W address>` on the Berth site: balances, every subscription with what
was charged and when, a button that ends one, and a way to take their money out. Nothing you do can take more
than they signed, and they can end it without asking you.

`#/mine` on the same site lists everything their wallet is subscribed to, with you and with others, and where
they pay through a purse it shows their budget across all of it and the switch that stops it.

## If you want to be held to your price

Steps 1 to 4 leave the amount and the moment of each charge to you, inside the customer's limit. A plan takes
that away from you on purpose, and says so on the subscribe page before the customer signs: it bills exactly
the price once a period, your own key cannot charge, a customer who cancels gets the unused share of the
period back without asking you, and the page shows the plan's own record of charges, undos, refunds and price
rises. You make one with `deployFixedPlan` ([GUIDE.md](GUIDE.md#a-plan-the-merchant-cannot-break)); the plan
opens your merchant account for itself, anyone can send its `bill`, and you take out with `pay_out` what time
has earned. What it costs you: where Berth keeps a fee you bear it on whatever is returned, and you keep a
small float in the plan's account ([COSTS.md](COSTS.md#a-plan)). `berth fixed-plan show <plan>` prints its
terms, its record, and what is set aside and free. The shortest way to one is the site's page `#/merchant` with
a testnet wallet, or `berth fixed-plan create`: [TRY.md](TRY.md#a-merchant-in-five-minutes).

## Where to look next

- `examples/shop` is a web shop with one-off orders: an invoice per order, a pay button, signed notices.
- `examples/paid-api` is an API that charges per call inside a budget the caller signed.
- [LIMITS.md](LIMITS.md) says what Berth does not do.
