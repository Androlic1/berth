# Try it, and confirm it

Every way to run Berth, what is finished with the command that shows it, and the tests in full. The short version is in the [README](../README.md).

## Try it

With nothing installed: open <https://androlic1.github.io/berth/> and press its one button, **Subscribe, be charged, cancel, get the rest back**, then open **My subscriptions**. Everything else on the page is under **Try more**, closed until opened.

From a copy of this repository there are three ways, from the quickest. None needs a key, an account or a
secret: every demo makes its own keys and funds them from the testnet faucet.

**1. Check the listed deployments against the network, half a minute.** You need Node 22.12 or newer.

```
git clone https://github.com/Androlic1/berth.git
cd berth
npm install
npm run verify
```

`verify` reads only. It works out the hash of the contract code in this repository and compares it with the code
on testnet, looks up every transaction listed in [DEPLOYMENTS.md](DEPLOYMENTS.md#on-testnet) and reads from it that it does what the list says, reads the
state the demo left (invoices paid, what each subscription was charged in all, income shared) and compares what
the contract holds with what it owes. It prints one line per claim and ends with `Everything listed holds.` Each
line states what was read from the network, amounts included. The name a record gives a transaction, and what it
says about how a state came about, follow in square brackets as the record's own words, which are not checked.

**2. The whole product in a terminal, about four minutes.**

```
npm run demo
```

This makes seven keys of its own (a later run uses them again), deploys a new Berth with two attesters, and runs
everything once: a customer pays a deposit address with an ordinary transfer, both attesters report it, an invoice is paid in two parts and settles
with a fee, a mistaken extra payment is held apart and refunded, the merchant starts sharing 20% of its income
with a partner, an exact invoice returns an overpayment by itself, a subscription is charged inside the
customer's limit and refused above it, a plan is billed once per period by a biller that is run four times, an
invoice is paid through its drop address and collected by a bystander with no attester involved, one attester
lies and gets nowhere, the merchant withdraws, a guardian key is set and the admin key is then treated as stolen
(it cannot replace the code, and the guardian puts a new admin in), and the books are audited against the ledger. Every step prints
its transaction hash with an explorer link. The audit at its end prints `OK: nothing contradicts the ledger`, and
`npm run berth -- verify .berth/record.json` then checks that run the same way `npm run verify` checks the
reference deployment.

**3. In a browser.**

```
npm run web
```

Open the address it prints (http://localhost:5173). The first page reads the reference deployment the moment it
opens: how many accounts it has, what it holds and what it owes. It is the same page as the live site. One
card is open, the first below; the others are listed under **Try more**, each with a title, one sentence and how
long it takes, and open when pressed. The list shows the three about subscriptions (be the merchant, pay from
your own wallet, a passkey) and the plan on mainnet; its last row, **More demos**, opens the other five (the
charge in USDC, an account of your own, the shared demo accounts, the sandbox, the demo shop). All of them:

- **One subscription, start to refund, about 50 seconds on a first visit and 15 after.** The test key of the browser subscribes to a plan
  that stands on testnet (2 XLM every ten minutes), is billed once by a transaction nobody signs for, a second
  charge in the same period is refused by the plan, and the key cancels: the share of the period not used comes
  back in that transaction, and the card shows the plan's own record. Its button is the one button of the page.
  Four of the five steps send a transaction and link to it; the refused charge sends nothing.
  **My subscriptions** (`#/mine`) then lists what that key, or a connected wallet, is subscribed to across
  merchants, with what cancelling now would return, each plan's record, the budget of the wallet and what is
  used of it, a button to cancel each and **Stop all**. After the first card it shows the subscription that
  card cancelled under **Ended**, with what came back and the transaction, read from the plan's own event (the
  network's servers keep those for about a week). A visitor with nothing yet sees one button, **Try it with a
  test wallet**, which makes one subscription; connecting a wallet of one's own is the smaller choice under
  it. That subscription is paid from the wallet through the purse and its account in the contract holds
  nothing, so the budget and **Stop all** cover it. A subscription paid from a balance kept in the contract is
  not covered by either, and its row says so: it is ended by cancelling it.
  ![My subscriptions after the one button, with its tabs for testnet and mainnet: a plan with what cancelling now would return and its record, the form that sets the wallet's budget, and Stop all](img/mine.webp)

- **Charge a subscription, in USDC, 15 seconds.** A standing subscription in Circle's test USDC is charged
  0.01 with the demo shop's key and no signature of the payer, a charge above the limit of a minute is refused
  by the contract, and the shop sends back what reached it, which is the charge less Berth's fee of 1%, so the
  demo balance is lower by 0.0001 USDC after every press. Every
  press is a charge of its own with its own transaction; when visitors have used the whole limit of the minute
  the step is marked as not charged and says so.
- **Be the merchant, about 80 seconds.** A test key of the browser makes a plan, a subscriber is billed its
  price, and then the merchant's own key is refused three times: charging more than the price, charging twice
  in a period, and taking the money out while the subscriber can still undo. A second button makes you the
  subscriber, who pauses and then undoes the charge.
- **Pay from your own wallet, about a minute.** The test wallet of the browser opens an account and pays
  nothing in, signs a limit of 2 XLM a day for a demo shop (a second test key), names itself to the purse and
  gives it an allowance. The shop charges 2 XLM, which leave the wallet in that transaction while the account's
  balance in the contract stays at 0. A second charge, above the limit, is refused and the wallet does not
  change.
- **Open an account of your own, pay in, subscribe, under a minute.** One button makes a test key in the browser, opens
  an account of your own on the reference deployment and pays 5 test XLM into it through a drop address: the
  faucet funds the key, then three transactions follow, each with a link to the explorer, no wallet and no
  sandbox. A second card under it runs a subscription on that same contract: your account agrees to pay a shop (a second
  test key of the browser) at most 1 XLM a day, the shop charges 1 XLM with no signature of yours, tries to
  take a second XLM the same day and is refused by the contract, and you end it. The account's public page and
  the public audit of the contract then show all of it.
- **With no wallet, about a minute.** A passkey of this device, or a software one the page makes, owns a new
  account, subscribes, is charged, cancels and takes the money out.

  ![The card of an account of your own, opened under Try more, after a payment and a subscription: each step with its transaction](img/live.webp)

  When testnet's price for storage is high, opening an account there costs tens or hundreds of XLM (see
  [What it costs](COSTS.md)); the page shows the price under the first card before you press. For that case
  **Use the shared demo accounts**, which then opens by itself, is a run that opens nothing: your test key pays 5 XLM into a demo account every
  visitor shares, and a demo shop charges a standing subscription once and is refused a second time. The same
  contract, real transactions, a fraction of a cent each.

- **Buy from the demo shop.** Three products, a button, and about half a minute while the page makes
  its own keys and deploys its own copy of the contract. Every order is an exact invoice with an address of its
  own; "Pay from the demo wallet" sends a plain transfer to the order's drop address and the contract credits it
  with no attester; the page hands over the download when the ledger says the order is paid. The same order can
  be paid from Varial, xBull or Albedo, or by scanning a QR code.
- **On mainnet, with real XLM.** The fourth row under **Try more**, and the second tab of **My subscriptions**
  (`#/mainnet`). It uses the one plan recorded on mainnet
  ([docs/DEPLOYMENTS.md](DEPLOYMENTS.md#a-plan-on-mainnet)). Connect a wallet of your own that
  is on mainnet (Varial, xBull or Albedo) and make five signatures: open an account, pay 0.1 XLM in, subscribe,
  have the plan bill 0.1 XLM, cancel. The plan sends the unused part of the 30 days back to the wallet in the
  cancelling transaction. Before each signature the page says what it moves and shows the network's fee; the fees
  come to more than the 0.1 XLM. This is real money and the contracts are not audited: the page asks for 0.1 XLM
  and no more, no test key is used there, and what else limits it is in [docs/LIMITS.md](LIMITS.md).
- **Run every role in a sandbox**: press **Start the sandbox** there and play merchant, customer, partner, attester and operator. A list of things to try is
  on the right. Under Subscriptions the merchant sets a plan and runs the biller, and the panel gives the link a
  customer with a wallet of their own would open, and the script tag that puts a subscribe button for the plan on
  any other site, with a sample shop page that carries it.

| The demo shop                                                      | Subscribing with a wallet                                                    |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| ![A paid order in the demo shop, with its download](img/shop.webp) | ![The page a subscribe link opens, with its three steps](img/subscribe.webp) |

Four pages of the app need no sandbox and work for any Berth contract on testnet. They hold no key and read the
public ledger. Before one of them offers a wallet, it checks that the contract in the address runs exactly the
code in this repository and that the token is XLM or another Stellar asset, and it holds every transaction to
that code again right before the wallet is asked; for anything else it says so and asks no wallet to sign:

- `#/pay/<W address>` is what a payer gets: what is due, a QR code for the `W...` address or the drop address, a
  choice of wallets, live progress, and a receipt in which every payment is checked against the ledger.
- `#/subscribe/<the merchant's W address>?price=5&every=2592000` is what a subscribe link opens: the plan, what
  the customer agrees to, and three steps signed by the customer's wallet (an account, money in it, the limit).
- `#/account/<the customer's W address>` is the customer's own page: balances, every subscription with what was
  charged, a button to end each one and a way to take the money out.
- `#/audit/<contract id>` runs the audit in the visitor's browser and shows the verdict.

| The page a payer gets                                             | The audit anyone can run                              |
| ----------------------------------------------------------------- | ----------------------------------------------------- |
| ![Payment page with the drop address of an invoice](img/pay.webp) | ![Public audit page with its verdict](img/audit.webp) |

The app is a static site: `npm run web:build` writes it to `apps/web/dist`, and any static host serves it. It
needs no server and no key of its own. This repository's copy is at <https://androlic1.github.io/berth/>: the workflow `pages` builds
and publishes it when started by hand, once Pages is switched on with "GitHub Actions" as its source. A second
workflow, `attest`, runs the attesters of one deployment on a schedule, once the repository is given that
deployment's contract id and the attesters' keys as secrets; payments to its `W...` addresses are then credited
with nobody's computer on.

Two recordings, both of the real app with real transactions and only the waits shortened:
[docs/demo.mp4](demo.mp4), 105 seconds with narration, is the public site: a subscription charged in USDC on the live
contract and refused above its limit, a plan that refuses its own merchant three times, the subscriber's pause and undo, the subscribe button, the audit, and the check of the mainnet deployment.
[docs/walkthrough.mp4](walkthrough.mp4), three minutes, goes through the sandbox: the shop, a subscription
from link to charge to its end, a lying attester and the audit.

### A merchant, in five minutes

With a testnet wallet (Varial, xBull or Albedo) and nothing installed, open
<https://androlic1.github.io/berth/#/merchant>, or `#/merchant` of `npm run web`:

1. **Make the plan.** Connect the wallet, type a price, choose a period ("10 minutes" lets you watch a second
   charge fall due) and press **Make the plan**. One signature creates the plan contract, which opens a
   merchant account that only it owns. A second signature, **Put 0.1 XLM in** for a price of 1 XLM, is the
   float: the reference deployment keeps 1% of each charge, a refund is counted on the whole price, and the
   plan bills only while its account already holds the difference. The page's address now ends in the plan's
   address; that link brings the page back from any browser.
2. **Give customers the link.** Step 2 shows the subscribe link and, under it, one script tag that becomes a
   subscribe button on your own site. Open the link with a second wallet to be your own first customer: an
   account, money in it, and a signature under "at most the price every period".
3. **Bill, and take out what is earned.** The subscriber appears in step 3 by itself, marked **due now**.
   **Bill** sends the plan's `bill`, which takes exactly the price; your wallet pays only the network fee, and
   a second bill in the same period is not offered because the plan would refuse it. A charge is earned second
   by second: **Free what is earned** releases what the time so far has earned, and **Take ... out to my
   wallet** sends it to the wallet that made the plan. The float stays in.

The same from the command line, with a key in place of the wallet (`npm run berth -- key new shop` makes and
funds one, `npm run berth -- use <contract id from the README>` points at the reference deployment):

```
npm run berth -- fixed-plan create --price 5 --every 30d --name Pro --site https://androlic1.github.io/berth --as shop
npm run berth -- fixed-plan bill <plan> <payer-id> <number> --as shop
npm run berth -- fixed-plan pay-out <plan> --as shop
npm run berth -- fixed-plan show <plan>
```

`create` prints the plan's address, the subscribe link and the two commands that follow; `bill` can be sent by
any funded key, so a scheduled job needs no merchant key; `pay-out` leaves the float in unless `--all` is
given. To bill every subscriber each period with nobody at the keyboard:

```
npm run berth -- bill run --fixed-plan <plan> --purse <the purse> --as <any funded key>
```

It bills each subscriber that is due, from the account or, with `--purse`, from the wallet that backs it,
passes over one that cannot pay and bills it in the round after the money is there, and frees what charges
have earned. `bill once --fixed-plan` is one round. The merchant's page does not bill a subscriber who pays
from the wallet through a purse: that is done by this command, or by the SDK's `billFromWallet`. `node scripts/web-merchant.mjs` drives the page
through all three steps with stand-ins for two wallets.

**By hand**, after the demo or with any deployment:

```
npm run berth -- help
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
```

## What is finished, and how to confirm it

Everything in this table runs on testnet today; the first two rows are checked on mainnet as well. The middle column is the command that shows it.

| What                                                                                                                                                                                                                                                                                                           | Confirm it with                                                                        | Takes             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------- |
| The contract on testnet is the code in this repository, and the transactions listed in [DEPLOYMENTS.md](DEPLOYMENTS.md) happened                                                                                                                                                                               | `npm run verify`                                                                       | 30 seconds        |
| On testnet an invoice, a drop payment, a subscription and a charge happened in Circle's test USDC, and the contract holds the USDC it owes                                                                                                                                                                     | `npm run verify:usdc`                                                                  | 15 seconds        |
| An account on testnet was opened, subscribed, cancelled and emptied by a passkey, with no wallet; its owner runs the passkey account code in this repository                                                                                                                                                   | `npm run verify:passkey`                                                               | 15 seconds        |
| A plan on testnet owns its merchant account, billed its subscribers its price, gave one charge back whole, returned the unused share of another on a cancellation, gave no second trial, and raised its price only after notice; its own record says the same; its owner runs the plan code in this repository | `npm run verify:plan`                                                                  | 15 seconds        |
| On testnet a subscription was charged from the subscriber's wallet with nothing paid in ahead, in XLM and in USDC: by the merchant, by a plan and by the biller; the wallet's budgets stand as recorded and the purse holds nothing; the purse runs the code in this repository                                | `npm run verify:purse`                                                                 | 15 seconds        |
| The plan on testnet was billed by the unattended biller over six rounds: from an account and from a wallet, a short subscriber passed over and billed after it paid in, nothing billed twice in a period, the next period billed once, earnings freed; the plan's record gained charges and nothing else       | `npm run verify:plan-biller`                                                           | 15 seconds        |
| Three new subscribers and the biller do that again                                                                                                                                                                                                                                                             | `node scripts/plan-biller.mjs`                                                         | 4 minutes         |
| A new subscriber does all of that again, and a charge above the limit, above the budget or while the wallet has stopped, a stranger's call, a wallet that left and an allowance set to zero move nothing                                                                                                       | `node scripts/purse.mjs`                                                               | 5 minutes         |
| A new plan does all of that again, and the merchant's own charge, a second bill in a period, a second trial, a second undo, a bill during a pause and a payout of money not yet earned are refused                                                                                                             | `node scripts/plan.mjs`                                                                | 8 minutes         |
| A new passkey does all of that again, and a stranger's passkey and a signature for another call are refused                                                                                                                                                                                                    | `node scripts/passkey.mjs`                                                             | 2 minutes         |
| The same code is deployed on mainnet, and an invoice, a drop payment, a subscription and a charge happened there with real XLM                                                                                                                                                                                 | `npm run verify:mainnet`                                                               | half a minute     |
| The whole flow works on a fresh deployment, from the first key to the audit                                                                                                                                                                                                                                    | `npm run demo`                                                                         | 4 minutes         |
| The contract's rules, among them that the books always balance                                                                                                                                                                                                                                                 | `cargo test`                                                                           | 9 minutes         |
| The plan and the purse keep their rules over 1,500 random sequences of calls each                                                                                                                                                                                                                              | `BERTH_CASES=1500 cargo test -p berth-plan prop`, then the same with `-p berth-purse`  | 11 and 16 minutes |
| The SDK, the attester, the audit, the notifier, the biller and the command line                                                                                                                                                                                                                                | `npm test`                                                                             | 2 minutes         |
| A period is charged once, even by six billers at the same instant; short accounts, notices                                                                                                                                                                                                                     | `npm run billing:test`                                                                 | 5 minutes         |
| Nothing is lost or doubled when many pay, report and collect at once                                                                                                                                                                                                                                           | `npm run load`                                                                         | 10 minutes        |
| A shop that is paid by `W...` and by drop address and confirms orders by signed notice                                                                                                                                                                                                                         | `node examples/shop/e2e.mjs`                                                           | 2 minutes         |
| The browser app: sandbox, shop, a subscribe link, the account page, billing, the guardian key, the subscribe button, a live payment and subscription, a charge paid from the wallet, a subscription with a passkey, a merchant's plan made and billed with a wallet                                            | `npm run web:e2e` (needs Playwright, see `scripts/web-lib.mjs`)                        | 45 minutes        |
| A subscription on the live contract: charged once by the shop, a second charge refused, ended by the payer                                                                                                                                                                                                     | the card "Then subscribe, and be charged" on the first page of `npm run web`           | 1 minute          |
| The same on shared demo accounts when testnet prices new entries out of reach: nothing opened, fees of a fraction of a cent                                                                                                                                                                                    | the link under "Make a live payment" on that page                                      | 20 seconds        |
| A call that would cost more than a limit is not sent                                                                                                                                                                                                                                                           | `npm run berth -- account open --as demo-partner --max-fee 0.01`, after `npm run demo` | 5 seconds         |
| A stolen admin key cannot replace the code, and a lost one is replaced by the guardian key                                                                                                                                                                                                                     | `npm run demo`, its last step but one; `cargo test guardian`                           | 4 minutes         |

Not finished, and not claimed: none of the five contracts has been audited; the mainnet deployment is a proof that it runs there, not a service; attesters are a program
anyone can run, not a network that exists today; the xBull browser extension has not been tried, only its web wallet; the button has been run in Chromium only; the passkey account has been run with Chromium's virtual authenticator and with keys made in software, and once by hand with an Android phone's passkey, not yet with an iPhone's or a security key's. [docs/LIMITS.md](LIMITS.md) lists every limit that is known.

## Tests

```
cargo test          184 contract tests: 92 of Berth, including a randomised solvency invariant (a 93rd, the long run of it, is run on request), 14 of the passkey account, 38 of the plan and 40 of the purse; the last of each of those two is a property test of 64 random sequences of calls
npm test            284 tests of the SDK, the attester, the audit, the notifier, the biller, the biller of a plan, the command line, plan links, the button's tag and the merchant's page
npm run demo        the whole flow against testnet
npm run verify      what DEPLOYMENTS.md says about the reference deployment, against the network
npm run billing:test  billing against testnet: the race for a period, short accounts, notices; five minutes
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the sandbox, the shop, a subscribe link, billing, the guardian key, the subscribe button, a
                    payment and a subscription on the live contract, a charge paid from the visitor's wallet, a subscription with a passkey, a plan with the visitor as its merchant, a merchant's plan made and billed with a wallet, and the mainnet page rehearsed on testnet, driven in a browser by Playwright: twelve scripts, about 45 minutes
                    (scripts/web-lib.mjs says what to install first)
```

An ordinary `cargo test` runs the randomised invariant from one starting point. `cargo test -- --ignored` runs it from forty more starting points, 28,000 steps in all. It
takes about four minutes.

To rebuild the contract and regenerate the client from it, install the Stellar CLI and run `npm run bindings`.

### Under load

`npm run load` deploys a fresh contract on testnet with three attesters of which two must agree, and then leans on
it: four merchants open accounts and create twenty invoices at the same time, some of them exact; one account
shares a quarter of its income and another forwards everything to a wallet; twelve wallets pay in the same
ledgers for six rounds (to accounts, to invoices, to ids that do not exist, in amounts down to one stroop); three
attesters report every deposit while racing each other; merchants move and withdraw money while that is going on;
twelve wallets then pay six drop addresses at once while three strangers race to collect each of them; and four
merchants race to charge one payer whose limit lets only some of them through. At the end every deposit must be
credited exactly once and exactly as paid, every drop must be empty and credited once, the audit must pass, the
refused charges must be exactly the ones over the limit, and balances plus escrow must equal what the contract
owes and holds. The last run: 72 deposits, 72 credited; 12 drop payments credited with no attester and 14 late
collections refused; 5 overpayments returned, 9 amounts forwarded, 6 shares credited, 4 charges refused at the
limit; nothing lost or doubled, books equal to the stroop. A heavier run,
`LOAD_PAYERS=24 LOAD_WAVES=8 npm run load`, puts 240 deposits through; reporting them takes the attesters about
twenty minutes, which is the throughput limit described in [LIMITS.md](LIMITS.md). Its last run: 240 deposits, 240 credited; 24 drop
payments credited with no attester and 14 late collections refused; 16 overpayments returned, 20 amounts
forwarded, 12 shares credited, 4 charges refused at the limit; an attester restarted afterwards found all 240
already reported and sent nothing; books equal to the stroop.

The first runs of this test found two faults, both fixed. Accounts and invoices were numbered by one counter each,
so two merchants creating an invoice in the same ledger collided and one transaction failed; now every account
numbers its own invoices. And the SDK did not recognise a transaction that passed simulation but failed on the
ledger; now it simulates and sends it again.
