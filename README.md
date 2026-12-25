# Berth

Subscriptions on Stellar that bind both sides. The customer signs a ceiling. The merchant gives up the right to charge anything but the plan, and the customer can take the last charge back.

- **A ceiling the customer signs.** The customer signs "at most this much per period" once, and the contract refuses a charge above it. The merchant is handed no token allowance, and the biller keeps no database.
- **A plan the merchant cannot break.** A ceiling says how much a merchant can take. A plan says what it will take, and here it is code: a small contract owns the merchant account in place of a key. It bills exactly the price, once a period, whoever sends the transaction. The merchant's own key cannot charge. The subscriber can undo the latest charge and get all of it back without asking, can pause, and pays a higher price only after the notice written in the plan.
- **Money that stays in the wallet.** A charge comes out of the customer's account in the contract, and nothing has to be paid into it ahead: with a purse, a small contract that the customer gives an ordinary token allowance, the amount leaves the customer's wallet in the transaction of the charge itself. The purse pays only into the customer's own account and never more than the signed ceiling still leaves, so a charge that is refused takes nothing.
- **A subscriber without a wallet.** A passkey, the fingerprint or face that signs in to websites, owns the customer's account through a small contract that checks its signature on chain. Money reaches the account by a plain payment to its own address. It has been run with virtual and software authenticators, not yet on a physical phone.
- **Nothing to trust on the side.** Payments to a drop address are credited by the contract itself, which measures what the token moved. One read-only command, or a web page, sets what the contract owes in each token against what the token says it holds, with no key, and a daily job runs it against the deployments on testnet and mainnet.

**Live on Stellar testnet: <https://androlic1.github.io/berth/>** — nothing to install. The same contract is
[deployed on mainnet](#on-mainnet) too, as proof that it runs there and not as a service to put money in, and [docs/demo.mp4](docs/demo.mp4) shows the live site in 105 seconds: a subscription charged in USDC and refused above its limit, a merchant refused three times by its own plan, and a subscriber undoing the last charge. The first button on the
page charges a live subscription in ten seconds; others pay into the deployed contract and take a subscription through it, with keys the page makes for you.

![The Berth sandbox: an invoice with a deposit address of its own, on Stellar testnet](docs/img/sandbox.webp)

## For judges

**In ten seconds, with nothing installed:** open <https://androlic1.github.io/berth/> and press the first button, **Charge a live subscription**. A standing subscription in Circle's test USDC is charged once and then refused above its limit, with nothing for you to hold or sign. The card under it makes **you the merchant** of a plan: your key makes it, a subscriber is billed its price, and then your own key is refused when it tries to charge more, to charge twice and to take the money while the subscriber can still undo. The next card charges a subscription **from your own wallet**: nothing is paid in ahead, and the money leaves the wallet in the transaction of the charge. Further down, one card pays an invoice into the deployed contract with a key the page makes; the next takes a subscription with that key, charges it once, shows the second charge refused, and ends it; and the last is for a subscriber with **no wallet**: your device makes a passkey, the passkey opens an account, agrees to a limit, is charged, cancels and takes its money out.

A charge comes out of the balance of the customer's account in the contract: that is what lets a merchant bill with no signature per charge. The customer either keeps money there and can take it out at any time, or keeps it in the wallet and lets a [purse](#paid-from-the-wallet-nothing-paid-in-ahead) move each charge in at the moment it is made. On the testnet deployment the author runs both attesters and holds the admin key.

**In a minute, from a clone:** `npm install && npm run judge`. It reads only and needs no key. It compares the contract code in this repository with the code deployed on testnet and on mainnet, looks up every transaction listed under [On testnet](#on-testnet), [In USDC](#in-usdc), [With no wallet](#with-no-wallet-a-passkey), [A plan the merchant cannot break](#a-plan-the-merchant-cannot-break), [Paid from the wallet](#paid-from-the-wallet-nothing-paid-in-ahead) and [On mainnet](#on-mainnet) and reads from each that it did what the list says, and sets what each contract holds against what it owes. It prints one line per claim. The same command runs on GitHub every day: [the `claims` workflow](https://github.com/Androlic1/berth/actions/workflows/claims.yml).

| Criterion       | What to look at                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Where                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Working product | The live site on testnet; an invoice, a drop payment and a subscription in Circle's test USDC; an account opened, subscribed, cancelled and emptied by a passkey; a plan that billed, was undone, paused and repriced after notice; a subscription charged from the subscriber's wallet with nothing paid in ahead; the same code on mainnet with an invoice, a drop payment, a subscription and a charge in real XLM; one read-only command that confirms both                                                                | [Try it](#try-it), [On mainnet](#on-mainnet), [What is finished](#what-is-finished-and-how-to-confirm-it)         |
| Innovation      | A subscription that binds the merchant too: a plan contract owns the merchant account, so the merchant's key cannot charge off-plan and the subscriber undoes the last charge without asking. A signed ceiling the contract enforces, with no allowance to the merchant and no merchant database. A purse that leaves the money in the customer's wallet until the charge. A subscriber with no wallet: a passkey owns the account. Drop addresses: a payment the contract credits by itself. An audit anyone runs with no key | [What is new here](#what-exists-already-and-what-is-new-here)                                                     |
| Market fit      | Who has the problem, what they do today, and what each step costs on the network, measured                                                                                                                                                                                                                                                                                                                                                                                                                                     | [Who it is for](#who-it-is-for), [docs/COSTS.md](docs/COSTS.md)                                                   |
| Code quality    | 155 contract tests with a randomised solvency invariant, 248 tests of the SDK and services, a load test and a billing race test against testnet, CI, a threat table with the test for each row, known limits written down                                                                                                                                                                                                                                                                                                      | [Tests](#tests), [docs/THREATS.md](docs/THREATS.md), [docs/LIMITS.md](docs/LIMITS.md), [SECURITY.md](SECURITY.md) |

## What exists already, and what is new here

A deposit address for every customer is where many payment contracts start, and Berth has one too. What follows is what it adds: the parts we have not found in another contract on Stellar, or not together.

|                            | The common build                                                                    | Berth                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crediting a payment        | A server or an attester tells the contract what arrived                             | Several attesters must agree and can never credit more than the contract holds. And a second way with nobody in it: every id also has a **drop address**; anyone calls `collect`, the contract measures what the token moved and credits it. Nothing in that path can be forged or withheld                                              |
| Recurring payments         | The customer signs every time, or gives the merchant an allowance                   | The customer signs **one limit**, "at most this much per period". The contract refuses a charge above it or twice in a period, so a biller needs no database and six billers racing charge once                                                                                                                                          |
| What the merchant can take | Whatever the allowance or the limit lets through; a refund is a favour              | A **plan** owns the merchant account: it bills the price once a period and nothing else, the merchant's own key cannot charge, and the subscriber undoes the latest charge in full, pauses, and gets notice of a higher price                                                                                                            |
| Where the money waits      | Paid in ahead to a contract, or in the wallet under an allowance the merchant holds | In the customer's wallet until the charge, if they choose. A **purse** holds the allowance, not the merchant: it moves only what a charge inside the signed limit is short of, into the customer's own account, in the transaction of that charge. A refused charge moves nothing                                                        |
| Who can subscribe          | Someone who has a wallet, its extension and its seed phrase                         | Also someone with **no wallet**: a passkey on their phone or computer owns the account through a small contract that checks its signature (P-256, the network's own host function). Money arrives by a plain payment to the account's drop address, so no wallet is needed at any step                                                   |
| Trusting the books         | The operator's word, or a proof the operator runs                                   | **Anyone audits** it from a web page or with one command, with no key: what the contract says it owes in each token is set against what the token contract says it holds, and the recent events are replayed                                                                                                                             |
| Losing the admin key       | The contract is lost, or the key can replace the code alone                         | A post-quantum **guardian key** (ML-DSA-65, checked by the host function Protocol 30 added) with it set, the admin alone cannot replace the code, and a lost admin key is replaced after a delay. The guardian key moves no money by itself, but whoever holds it can become the admin once that delay has passed, so it belongs offline |
| What it costs              | Not stated                                                                          | Every step measured on testnet and on mainnet, in [docs/COSTS.md](docs/COSTS.md)                                                                                                                                                                                                                                                         |

Outside Stellar the nearest relatives are spend permissions on smart wallets (Coinbase's Spend Permissions on Base, the permission requests of ERC-7715) and payment streams (Superfluid, Sablier). A spend permission is the same signed ceiling per period, and it stops there: inside the ceiling the merchant charges what and when it likes. A stream fixes the rate, but it pays by the second whether or not the service was delivered, and the payer has no step at which a payment comes back. On Stellar, passkey accounts are built with passkey-kit and OpenZeppelin's smart accounts; Berth's passkey owner is a small contract of the same kind and claims nothing new there. The part we have found nowhere else is the plan: the merchant gives up its own key's right to charge, and the subscriber takes the latest charge back without asking.

## How to run

```
npm install
npm run judge     # one minute, reads only: checks this README against testnet and mainnet
npm test          # two minutes: 248 tests of the SDK and the services
cargo test        # seven minutes on a first build: 155 contract tests
npm run web       # the site on http://localhost:5173, the same as the live one
```

Node 22.12 or newer; Rust only for `cargo test`. No key, account or secret is needed for any of them.
[Try it](#try-it) has every other run, and [AGENTS.md](AGENTS.md) the same for an automated reviewer.

## Who it is for

A shop or a service that wants to be paid in XLM or a stablecoin on Stellar. Before it can take its first
payment it has four jobs to do, and each of them is usually done with a server that everybody has to trust.

| The job                                   | How it is usually done                                                             | With Berth                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Charge a plan every month                 | The customer signs every time, or the merchant is given a key or an open allowance | The customer signs one limit: at most this much per period, and the contract refuses anything above it. A merchant with a key of its own runs a biller, which charges each period once and keeps no database; a merchant bound by a plan needs no key to bill, because anyone can send the plan's charge |
| Know which customer or order a payment is | One shared address and a memo the payer must not forget; a server matches them     | Every customer and every invoice has an address of its own. The id is inside the address, so a plain transfer from any wallet or exchange is enough                                                                                                                                                      |
| Credit the payment                        | The merchant's server watches the chain and keeps the books                        | Several attesters must agree and can never credit more than the contract holds. Or nobody is involved at all: a drop address is credited by the contract itself                                                                                                                                          |
| Show that the books are right             | The operator says so                                                               | Anyone audits them against the ledger, from a web page or with one command, with no key                                                                                                                                                                                                                  |

An example. A service sells a plan for 5 USDC a month. It sends its customer one link. The customer opens it,
connects a wallet and signs "at most 5 USDC every 30 days". Or it puts one script tag on its own site, which
becomes a subscribe button that opens the same page. From then on `berth bill run` charges the plan once
per period and tells the service's server `billing.paid`, or `billing.past_due` when the account is short. The
customer has a page of their own that shows what was charged, ends the subscription and takes their money out.

The same contract serves an exchange or a custodian that wants a deposit address per customer instead of a memo,
a marketplace that shares income with partners in the transaction that credits it, and an API that is paid per
call inside a budget.

What every step costs on the network, measured on testnet and on mainnet, is in [docs/COSTS.md](docs/COSTS.md).

## Try it

With nothing installed: open <https://androlic1.github.io/berth/> and press the first button, **Charge a live subscription**, then **Be the merchant and try to overcharge** on the card under it.

From a copy of this repository there are three ways, from the quickest. None needs a key, an account or a
secret: every demo makes its own keys and funds them from the testnet faucet.

**1. Check this README against the network, half a minute.** You need Node 22.12 or newer.

```
git clone https://github.com/Androlic1/berth.git
cd berth
npm install
npm run verify
```

`verify` reads only. It works out the hash of the contract code in this repository and compares it with the code
on testnet, looks up every transaction listed below and reads from it that it does what the list says, reads the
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
opens: how many accounts it has, what it holds and what it owes. It is the same page as the live site. Its
cards, from the top:

- **Charge a subscription, in USDC, ten seconds.** A standing subscription in Circle's test USDC is charged
  0.01 with the demo shop's key and no signature of the payer, a charge above the limit of a minute is refused
  by the contract, and the shop sends back what it took, so the next visitor finds the same balance.
- **Be the merchant, about 80 seconds.** A test key of the browser makes a plan, a subscriber is billed its
  price, and then the merchant's own key is refused three times: charging more than the price, charging twice
  in a period, and taking the money out while the subscriber can still undo. A second button makes you the
  subscriber, who pauses and then undoes the charge.
- **Pay from your own wallet, about a minute.** The test wallet of the browser opens an account and pays
  nothing in, signs a limit of 2 XLM a day for a demo shop (a second test key), names itself to the purse and
  gives it an allowance. The shop charges 2 XLM, which leave the wallet in that transaction while the account's
  balance in the contract stays at 0. A second charge, above the limit, is refused and the wallet does not
  change.
- **Pay into it yourself, then subscribe, under a minute.** One button makes a test key in the browser, opens
  an account of your own on the reference deployment and pays 5 test XLM into it through a drop address: the
  faucet funds the key, then three transactions follow, each with a link to the explorer, no wallet and no
  sandbox. The next card runs a subscription on that same contract: your account agrees to pay a shop (a second
  test key of the browser) at most 1 XLM a day, the shop charges 1 XLM with no signature of yours, tries to
  take a second XLM the same day and is refused by the contract, and you end it. The account's public page and
  the public audit of the contract then show all of it.
- **With no wallet, 40 seconds.** A passkey of this device, or a software one the page makes, owns a new
  account, subscribes, is charged, cancels and takes the money out.

  ![The first page after a payment and a subscription: the payment and the subscription on the live contract, each step with its transaction](docs/img/live.webp)

  When testnet's price for storage is high, opening an account there costs tens or hundreds of XLM (see
  [What it costs](docs/COSTS.md)); the page shows the price before you press. For that case it offers a
  run on **shared demo accounts** that opens nothing: your test key pays 5 XLM into a demo account every
  visitor shares, and a demo shop charges a standing subscription once and is refused a second time. The same
  contract, real transactions, a fraction of a cent each.

- **Buy something in the demo shop.** Three products, a button, and about half a minute while the page makes
  its own keys and deploys its own copy of the contract. Every order is an exact invoice with an address of its
  own; "Pay from the demo wallet" sends a plain transfer to the order's drop address and the contract credits it
  with no attester; the page hands over the download when the ledger says the order is paid. The same order can
  be paid from Varial, xBull or Albedo, or by scanning a QR code.
- **Start the sandbox** and play merchant, customer, partner, attester and operator. A list of things to try is
  on the right. Under Subscriptions the merchant sets a plan and runs the biller, and the panel gives the link a
  customer with a wallet of their own would open, and the script tag that puts a subscribe button for the plan on
  any other site, with a sample shop page that carries it.

| The demo shop                                                           | Subscribing with a wallet                                                         |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ![A paid order in the demo shop, with its download](docs/img/shop.webp) | ![The page a subscribe link opens, with its three steps](docs/img/subscribe.webp) |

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

| The page a payer gets                                                  | The audit anyone can run                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Payment page with the drop address of an invoice](docs/img/pay.webp) | ![Public audit page with its verdict](docs/img/audit.webp) |

The app is a static site: `npm run web:build` writes it to `apps/web/dist`, and any static host serves it. It
needs no server and no key of its own. This repository's copy is at <https://androlic1.github.io/berth/>: the workflow `pages` builds
and publishes it when started by hand, once Pages is switched on with "GitHub Actions" as its source. A second
workflow, `attest`, runs the attesters of one deployment on a schedule, once the repository is given that
deployment's contract id and the attesters' keys as secrets; payments to its `W...` addresses are then credited
with nobody's computer on.

Two recordings, both of the real app with real transactions and only the waits shortened:
[docs/demo.mp4](docs/demo.mp4), 105 seconds with narration, is the public site: a subscription charged in USDC on the live
contract and refused above its limit, a plan that refuses its own merchant three times, the subscriber's pause and undo, the subscribe button, the audit, and the check of the mainnet deployment.
[docs/walkthrough.mp4](docs/walkthrough.mp4), three minutes, goes through the sandbox: the shop, a subscription
from link to charge to its end, a lying attester and the audit.

**By hand**, after the demo or with any deployment:

```
npm run berth -- help
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
```

## What is finished, and how to confirm it

Everything in this table runs on testnet today; the first two rows are checked on mainnet as well. The middle column is the command that shows it.

| What                                                                                                                                                                                                               | Confirm it with                                                                        | Takes         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------- |
| The contract on testnet is the code in this repository, and the transactions below happened                                                                                                                        | `npm run verify`                                                                       | 30 seconds    |
| On testnet an invoice, a drop payment, a subscription and a charge happened in Circle's test USDC, and the contract holds the USDC it owes                                                                         | `npm run verify:usdc`                                                                  | 15 seconds    |
| An account on testnet was opened, subscribed, cancelled and emptied by a passkey, with no wallet; its owner runs the passkey account code in this repository                                                       | `npm run verify:passkey`                                                               | 15 seconds    |
| A plan on testnet owns its merchant account, billed two subscribers its price, gave one charge back whole, and raised its price only after notice; its owner runs the plan code in this repository                 | `npm run verify:plan`                                                                  | 15 seconds    |
| On testnet a subscription was charged from the subscriber's wallet with nothing paid in ahead: by the merchant, by a plan and by the biller; the purse runs the code in this repository                            | `npm run verify:purse`                                                                 | 15 seconds    |
| A new subscriber does all of that again, and a charge above the limit, a stranger's call, a wallet that left and an allowance set to zero move nothing                                                             | `node scripts/purse.mjs`                                                               | 4 minutes     |
| A new plan does all of that again, and the merchant's own charge, a second bill in a period, a bill during a pause and a payout of money that can still be undone are refused                                      | `node scripts/plan.mjs`                                                                | 8 minutes     |
| A new passkey does all of that again, and a stranger's passkey and a signature for another call are refused                                                                                                        | `node scripts/passkey.mjs`                                                             | 2 minutes     |
| The same code is deployed on mainnet, and an invoice, a drop payment, a subscription and a charge happened there with real XLM                                                                                     | `npm run verify:mainnet`                                                               | half a minute |
| The whole flow works on a fresh deployment, from the first key to the audit                                                                                                                                        | `npm run demo`                                                                         | 4 minutes     |
| The contract's rules, among them that the books always balance                                                                                                                                                     | `cargo test`                                                                           | 7 minutes     |
| The SDK, the attester, the audit, the notifier, the biller and the command line                                                                                                                                    | `npm test`                                                                             | 2 minutes     |
| A period is charged once, even by six billers at the same instant; short accounts, notices                                                                                                                         | `npm run billing:test`                                                                 | 5 minutes     |
| Nothing is lost or doubled when many pay, report and collect at once                                                                                                                                               | `npm run load`                                                                         | 10 minutes    |
| A shop that is paid by `W...` and by drop address and confirms orders by signed notice                                                                                                                             | `node examples/shop/e2e.mjs`                                                           | 2 minutes     |
| The browser app: sandbox, shop, a subscribe link, the account page, billing, the guardian key, the subscribe button, a live payment and subscription, a charge paid from the wallet, a subscription with a passkey | `npm run web:e2e` (needs Playwright, see `scripts/web-lib.mjs`)                        | 40 minutes    |
| A subscription on the live contract: charged once by the shop, a second charge refused, ended by the payer                                                                                                         | the card "Then subscribe, and be charged" on the first page of `npm run web`           | 1 minute      |
| The same on shared demo accounts when testnet prices new entries out of reach: nothing opened, fees of a fraction of a cent                                                                                        | the link under "Make a live payment" on that page                                      | 20 seconds    |
| A call that would cost more than a limit is not sent                                                                                                                                                               | `npm run berth -- account open --as demo-partner --max-fee 0.01`, after `npm run demo` | 5 seconds     |
| A stolen admin key cannot replace the code, and a lost one is replaced by the guardian key                                                                                                                         | `npm run demo`, its last step but one; `cargo test guardian`                           | 4 minutes     |

Not finished, and not claimed: none of the five contracts has been audited; the mainnet deployment is a proof that it runs there, not a service; attesters are a program
anyone can run, not a network that exists today; the xBull browser extension has not been tried, only its web wallet; the button has been run in Chromium only; the passkey account has been run with Chromium's virtual authenticator and with keys made in software, not yet with a phone's passkey. [docs/LIMITS.md](docs/LIMITS.md) lists every limit that is known.

## On mainnet

The same code runs on Stellar's public network since 23 December 2026:
[`CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P`](https://stellar.expert/explorer/public/contract/CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P).
Its code hash is the one of the testnet deployment (`db501e37…`), and this checks it and every transaction below
against mainnet, reading only:

```
npm run verify:mainnet
```

| What happens                                                             | Transaction                                                                                                               | Fee paid, XLM |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------- |
| The contract's code is put on the network                                | [`2f70d5ac…`](https://stellar.expert/explorer/public/tx/2f70d5ac689aea065323ca7d74fca8f841d3c873f108d7760901cbdac0b8bf0c) | 61.0642785    |
| The contract is created from it                                          | [`6d94a02f…`](https://stellar.expert/explorer/public/tx/6d94a02f4bc44708ed6d5b348bd8af0e4cc5b7da6412ff9b4db5f37256424afc) | 0.0833000     |
| The drop contract's code is put on the network                           | [`ece473c0…`](https://stellar.expert/explorer/public/tx/ece473c0220b52b26db450726e7e9b2b0df46f5cfdb3d1c6bdfa76a1b521b588) | 2.8038682     |
| Drop addresses are turned on                                             | [`74cb5f4a…`](https://stellar.expert/explorer/public/tx/74cb5f4ae618ca08d2ea02b6b959280930e4996215a71425384c7900f55cc631) | 0.0117283     |
| The merchant opens an account                                            | [`96765a26…`](https://stellar.expert/explorer/public/tx/96765a26a0e180af5eea04c312294fb4e8988cf24ad8cca6b0b3e3a39c22848a) | 0.0460193     |
| The customer opens an account                                            | [`6f0033f9…`](https://stellar.expert/explorer/public/tx/6f0033f9333b9474b28d489ae18796c7a1f92a19660f51864eab7f8a722878ab) | 0.0386864     |
| An invoice for 1 XLM is created                                          | [`e3060188…`](https://stellar.expert/explorer/public/tx/e3060188bacd3e2f13f7d7dec18b16f25f999f4baea2086c97b920ad3d434282) | 0.0942246     |
| It is paid by a plain transfer to its `W...` address                     | [`d45543d3…`](https://stellar.expert/explorer/public/tx/d45543d37759f5f240472a567e9376caa8dd7dca80f0e791f1920a3b60d7210d) | 0.0381094     |
| The attester reports the payment and the invoice is paid                 | [`18a7bdb8…`](https://stellar.expert/explorer/public/tx/18a7bdb8d8480aad2a2be36be97504663cdab5ce92e510e8274af4cacb3cf4e7) | 0.1405850     |
| 3 XLM are sent to the customer's drop address                            | [`40613892…`](https://stellar.expert/explorer/public/tx/406138922598cabb8041acbe5410463f0fcdaedbf0569301f61be1bb38e338ef) | 0.0380909     |
| They are collected, with no attester's word                              | [`e37e27cb…`](https://stellar.expert/explorer/public/tx/e37e27cbfc1859a27aaebef62b61d476ca24efbada3f2ba97863caf44ac4ec86) | 0.0717536     |
| The customer signs a limit: at most 0.5 XLM every 30 days                | [`6450d005…`](https://stellar.expert/explorer/public/tx/6450d0056d6b5acde339673f70b51d7d4dac94cfc8b357d66aedb64ece4e6652) | 0.1163374     |
| The merchant charges 0.5 XLM under it, with no signature of the customer | [`3fd88bba…`](https://stellar.expert/explorer/public/tx/3fd88bbaf43da29c47f9982c984048fe0d1940d95e200e519595dba81dc540a4) | 0.0008649     |
| The merchant withdraws 1 XLM                                             | [`f24f2410…`](https://stellar.expert/explorer/public/tx/f24f241089989d2c3fcb1cffcae24c8610f9e9a70803dd515630c677e32a260a) | 0.0010814     |

A second charge in the same period was tried and refused by the contract (`LimitExceeded`); a refused call
leaves no transaction, and `verify:mainnet` reads that subscription 2/1 was charged 0.5 XLM in all. The audit of
the contract's books against the ledger passes: it holds 3 XLM and owes 3 XLM.

Putting the code there cost 63.96 XLM once, nearly all of it rent for 66 KB of contract code. Everything after
it cost 0.59 XLM in all for the ten transactions that follow in the table; a charge under a subscription cost 0.0008649 XLM.

This deployment shows that the contract works on the public network with real XLM. It is not a service to put
money in: the code has not been audited, one key is admin, one attester reports deposits, and no guardian key is
set there. The web app reads and writes testnet only.

## On testnet

A reference deployment, created by `npm run demo` from the code in this repository. Every transaction is a link
to the explorer:

<!-- reference:start -->

| What                                       | Value                                                                                                                                                                             | Fee paid, XLM |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Contract                                   | [`CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A`](https://stellar.expert/explorer/testnet/contract/CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A)           |               |
| Code hash                                  | `db501e376ce270b41b94589ad4e9aebad9dbd755e024b570bf51666bc67096c4`                                                                                                                |               |
| Code hash of a drop                        | `38b3ffc7d9364e9c2874f56ee33b83ee3c42794e9967d75c821a1c733e22f1bc`                                                                                                                |               |
| Deployment                                 | [`0e37d7d787e2200768e25b61cfb9178eb40f312464e72204579ce2a33a7f136a`](https://stellar.expert/explorer/testnet/tx/0e37d7d787e2200768e25b61cfb9178eb40f312464e72204579ce2a33a7f136a) | 0.0499523     |
| An account is opened                       | [`ea47950c89cd68ee9e93a4730ed2cce2d78889c3e1ced3d7ca1001d5a391239b`](https://stellar.expert/explorer/testnet/tx/ea47950c89cd68ee9e93a4730ed2cce2d78889c3e1ced3d7ca1001d5a391239b) | 0.1963132     |
| Payment to a W address                     | [`5971998293723fd3c67df445e982c1b705716e9f3e98b167240025185b1d5607`](https://stellar.expert/explorer/testnet/tx/5971998293723fd3c67df445e982c1b705716e9f3e98b167240025185b1d5607) | 0.0884162     |
| An invoice is created                      | [`efdbb0a9724dd795466f8c35780ea5487655a838f8d75b735147ef35b303a522`](https://stellar.expert/explorer/testnet/tx/efdbb0a9724dd795466f8c35780ea5487655a838f8d75b735147ef35b303a522) | 0.4422239     |
| Part of the invoice is paid                | [`d92f8335a731ee9e539c09c0ae2873cd25780015c02224e4d243c7d4a4bee043`](https://stellar.expert/explorer/testnet/tx/d92f8335a731ee9e539c09c0ae2873cd25780015c02224e4d243c7d4a4bee043) | 0.0006496     |
| Refund from an invoice                     | [`f8fa43914e4931e3234b4ef75587a5c50c3df3735b05640f3bc02943e6c2aa32`](https://stellar.expert/explorer/testnet/tx/f8fa43914e4931e3234b4ef75587a5c50c3df3735b05640f3bc02943e6c2aa32) | 0.0010661     |
| The partner opens an account               | [`233eaf1fbf12066bf0170cfe7a61ac9729ef99f01733f6cdaaa9bcc946d80cf4`](https://stellar.expert/explorer/testnet/tx/233eaf1fbf12066bf0170cfe7a61ac9729ef99f01733f6cdaaa9bcc946d80cf4) | 0.1790986     |
| Income rule set                            | [`449ff809b63607bba412444651dd3fd744042d7ebed97f757301a88c21819835`](https://stellar.expert/explorer/testnet/tx/449ff809b63607bba412444651dd3fd744042d7ebed97f757301a88c21819835) | 0.1633555     |
| An exact invoice is created                | [`cd3b5cd6b154e655ce49cbe7e562d6969251d2e3dc38c08b704c4297388dc64d`](https://stellar.expert/explorer/testnet/tx/cd3b5cd6b154e655ce49cbe7e562d6969251d2e3dc38c08b704c4297388dc64d) | 0.3544582     |
| The customer signs a limit                 | [`fc7c78f549b0b0f22f44ccb6783903566f74daa30fd3d82f95f4059fb523003d`](https://stellar.expert/explorer/testnet/tx/fc7c78f549b0b0f22f44ccb6783903566f74daa30fd3d82f95f4059fb523003d) | 0.5424948     |
| Subscription charge                        | [`3a5ad18600d3f9b8401fb8ba6258ed8d4155cbb2606416ddc6f40c1f2dd4ff22`](https://stellar.expert/explorer/testnet/tx/3a5ad18600d3f9b8401fb8ba6258ed8d4155cbb2606416ddc6f40c1f2dd4ff22) | 0.0012935     |
| The customer signs up for a plan           | [`abfdb2e4783ec9696db8fcf111ff89c708485220dae216fbe36668a647006b67`](https://stellar.expert/explorer/testnet/tx/abfdb2e4783ec9696db8fcf111ff89c708485220dae216fbe36668a647006b67) | 0.451599      |
| Billing, first period                      | [`cce3e2625f1ac4ea2cc402d7039d02e591b1e0588071cf859b69c202788dbc2e`](https://stellar.expert/explorer/testnet/tx/cce3e2625f1ac4ea2cc402d7039d02e591b1e0588071cf859b69c202788dbc2e) | 0.0012935     |
| Billing, next period                       | [`8279c26fb7d543ab4b2ac0c1c9aa1be975d5af61ff3b106533b7c2a41e38dbbf`](https://stellar.expert/explorer/testnet/tx/8279c26fb7d543ab4b2ac0c1c9aa1be975d5af61ff3b106533b7c2a41e38dbbf) | 0.0012935     |
| Payment to a drop address                  | [`9565b89b6b3500ad287e88630b43862d6459bdcb5f6c0819d0cc23168981bd8c`](https://stellar.expert/explorer/testnet/tx/9565b89b6b3500ad287e88630b43862d6459bdcb5f6c0819d0cc23168981bd8c) | 0.0883977     |
| Its collection by a bystander              | [`426ece79552cc17d94233ad30832a2555f01f028eaa61b3b66a2349864af1adb`](https://stellar.expert/explorer/testnet/tx/426ece79552cc17d94233ad30832a2555f01f028eaa61b3b66a2349864af1adb) | 0.1447063     |
| First payment to an account's drop address | [`582fc0d3ef5c325858fbf84d8958c44bcb293e7cfd2ce6a28b6d756d7a3eb8a6`](https://stellar.expert/explorer/testnet/tx/582fc0d3ef5c325858fbf84d8958c44bcb293e7cfd2ce6a28b6d756d7a3eb8a6) | 0.0883977     |
| Its first collection                       | [`db957814bb4472e6cc18d34c329554b9cfbea2b75d18fd799a0a8a709c729bca`](https://stellar.expert/explorer/testnet/tx/db957814bb4472e6cc18d34c329554b9cfbea2b75d18fd799a0a8a709c729bca) | 0.1442594     |
| A later payment to the same drop address   | [`3e0d2d8e9ad0b34b1208b290194a9d6c839bb9579efce18436b5c7c404dae0a3`](https://stellar.expert/explorer/testnet/tx/3e0d2d8e9ad0b34b1208b290194a9d6c839bb9579efce18436b5c7c404dae0a3) | 0.0006311     |
| A later collection from it                 | [`1e5e2f05e1ee72a2cc565cc08ddd7e6082fa15260c8fddb906f57606b88416bc`](https://stellar.expert/explorer/testnet/tx/1e5e2f05e1ee72a2cc565cc08ddd7e6082fa15260c8fddb906f57606b88416bc) | 0.0013101     |
| A false report by one attester             | [`3581e3b55679b2e808dc52972e34b0f69c08c745b68067adde1505e8aff87e2c`](https://stellar.expert/explorer/testnet/tx/3581e3b55679b2e808dc52972e34b0f69c08c745b68067adde1505e8aff87e2c) | 0.0019743     |
| Withdrawal                                 | [`08757bbff731291023b6db394f7624f0d40f80a979889e1707614d34943605ea`](https://stellar.expert/explorer/testnet/tx/08757bbff731291023b6db394f7624f0d40f80a979889e1707614d34943605ea) | 0.0010815     |
| The guardian key is set                    | [`542d87f59f0ba7608464f0c925b3ef31bc06279e69e74e6dc335d7c4a333432b`](https://stellar.expert/explorer/testnet/tx/542d87f59f0ba7608464f0c925b3ef31bc06279e69e74e6dc335d7c4a333432b) | 0.0504926     |
| The guardian starts a recovery             | [`392d9ad1cd8ff8dc06feb2bb71a4bbbf18daef492b19d9eca2177391e55e2333`](https://stellar.expert/explorer/testnet/tx/392d9ad1cd8ff8dc06feb2bb71a4bbbf18daef492b19d9eca2177391e55e2333) | 0.0705059     |
| The recovery is finished                   | [`d13b74ef0a4e06252f4ed49b86ed366c10eed7608c765409548f713cf93d602c`](https://stellar.expert/explorer/testnet/tx/d13b74ef0a4e06252f4ed49b86ed366c10eed7608c765409548f713cf93d602c) | 0.0003756     |
| Charge by the paid-API server              | [`31181a145426139931c5e3977dc5e41b22103aef4e8d1545c6221743592d2fa6`](https://stellar.expert/explorer/testnet/tx/31181a145426139931c5e3977dc5e41b22103aef4e8d1545c6221743592d2fa6) | 0.0012941     |

<!-- reference:end -->

`npm run verify` checks all of it against the network, with no key: the code hashes, every transaction, what the
demo left behind and that the contract holds what it owes. The list it checks is
`packages/cli/reference.json`. To look by hand:

```
npm run build
BERTH_CONTRACT=CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A npm run berth -- info
BERTH_CONTRACT=CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A npm run berth -- audit
```

### In USDC

The same contract with a stablecoin: Circle's USDC on testnet, sent to it by ordinary transfers from an ordinary account. An invoice for 5 USDC, a payment to a drop address, and a subscription of "at most 5 USDC every 30 days" charged once:

| Step                                                                                                     | Transaction                                                                                                                |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A customer opens an account                                                                              | [`012d6c76…`](https://stellar.expert/explorer/testnet/tx/012d6c7624132ac5bd9879a11ea00c5a059eaa45bce8255fc8646a0450b56632) |
| The merchant creates an invoice for 5 USDC                                                               | [`72ae3eb9…`](https://stellar.expert/explorer/testnet/tx/72ae3eb97d52e7b153c7b92337d90b842ea3f05021e5a5574a59ec8b3e80d4ef) |
| The invoice is paid in USDC by a plain transfer to its `W...` address; two attesters report it           | [`f887436f…`](https://stellar.expert/explorer/testnet/tx/f887436f0614c2a35597186b41fb34610841cfb1e46edf21c41880e57b4d0977) |
| 10 USDC are sent to the customer's drop address                                                          | [`270d1a3c…`](https://stellar.expert/explorer/testnet/tx/270d1a3c4c237946658410c0197bca0ec87c825ef9ee05bd8d6686dd1564aae3) |
| They are collected, with no attester's word                                                              | [`33eb0e44…`](https://stellar.expert/explorer/testnet/tx/33eb0e44b148e3c335043ecd7a102a17e6c7546ea122f9fe2e1d25821ec68ad2) |
| The customer signs a limit: at most 5 USDC every 30 days                                                 | [`86ea1948…`](https://stellar.expert/explorer/testnet/tx/86ea1948ddf4a3a04fd04cb1dbacffb6020fe2b3aae39fc1a91a7d8cc46d6f95) |
| The merchant charges 5 USDC under it; a second charge in the same period is refused with `LimitExceeded` | [`daea47a8…`](https://stellar.expert/explorer/testnet/tx/daea47a880fa983b7cff80de9062dfafdb8797844ef78e2dc71b37aff20097d8) |

`npm run verify:usdc` reads each of these from the network, and that the contract holds exactly the USDC it owes. The list it checks is `packages/cli/usdc.json`.

The code on the ledger is the code in this repository. `berth deploy` uploads the built contract kept in
`packages/cli/wasm`, and its hash is the one in the table:

```
sha256sum packages/cli/wasm/berth.wasm packages/cli/wasm/berth_drop.wasm
stellar contract fetch --id CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A --network testnet --out-file onchain.wasm
sha256sum onchain.wasm
```

`npm run bindings` rebuilds both files from the Rust sources.

Two things to know. Testnet is reset from time to time, which removes every contract on it; `npm run demo` makes a
new deployment at any moment and `npm run berth -- verify .berth/record.json` checks that one. And the public RPC
keeps events for about seven days, so the deposit list and the audit of an older deployment show only its last
week; `verify` then says how many deposits it could still see, and looks transactions up in Horizon, which keeps
them longer.

### With no wallet: a passkey

A customer who has no Stellar wallet can still subscribe. Their phone or computer makes a passkey, the kind used to sign in to websites with a fingerprint or a face. A small contract, [`contracts/passkey`](contracts/passkey/src/lib.rs), holds the passkey's public key and becomes the owner of a Berth account: it authorizes exactly what the passkey signed, checked with the network's own P-256 host function, and nothing else. It holds no money, its key cannot be changed and its code cannot be replaced.

Money reaches the account at its drop address by a plain payment, from any wallet or service that can pay a contract address. So the customer needs no wallet of their own: someone sends to the address, and the customer approves the limit with a fingerprint. Whether a given exchange can withdraw to a contract address is up to that exchange, and we have not tested one. The key that pays the network's fee is the merchant's or anyone's; it can decide nothing about the account.

The account takes a signature only if it was made for the site the passkey was made on: the authenticator writes that site's hash into everything it signs, and the contract compares it. It can also be made to ask for more than a touch: created as verified, it refuses any signature that does not say the device checked a fingerprint, a face or a PIN, so a phone or a security key in somebody else's hands signs nothing. The live page makes such an account whenever the device checked one while making the passkey.

This run on testnet used a passkey made in software, the same way a device makes one, on a verified account; in it the owner's own passkey, touched but not verified, is refused:

| Step                                                                 | Transaction                                                                                                                |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| An account contract is made for a passkey                            | [`8aa8942b…`](https://stellar.expert/explorer/testnet/tx/8aa8942b3b43b4c42cc123d8e962602a32c96c646619176b4fbcbcd0f359d943) |
| The passkey opens an account; a key that is not its own pays the fee | [`dcf8eec9…`](https://stellar.expert/explorer/testnet/tx/dcf8eec9eaadc0e5433e23f3feb6a37c6c9f40e8445905ab8ad154f9e4b6a2de) |
| 30 XLM are sent to the account’s drop address, by a plain payment    | [`44172084…`](https://stellar.expert/explorer/testnet/tx/441720840ecd9920b9342196e71eb9054102caa70bda86ab2c8b13d6612defc3) |
| They are collected                                                   | [`b92957e7…`](https://stellar.expert/explorer/testnet/tx/b92957e77009f3bd3eedefb61af7dd88311b00a650cb8941df8f8d274580e90d) |
| The passkey agrees to at most 10 XLM an hour                         | [`84ed5e79…`](https://stellar.expert/explorer/testnet/tx/84ed5e795fd8948aed52ed74466887ed0b0fd1fb9453a5b5ec215120db59605a) |
| The shop charges 4 XLM under it                                      | [`f2015b68…`](https://stellar.expert/explorer/testnet/tx/f2015b682ffd39763ed3e944901d27c08fab776c2ec7b6311c7be1b548303771) |
| The passkey cancels                                                  | [`6aaa1f61…`](https://stellar.expert/explorer/testnet/tx/6aaa1f617c6f7f4b996816914684b95ffd9707e130b39ab35bfc4dfa24968080) |
| The passkey takes the remaining 26 XLM out                           | [`5a215bae…`](https://stellar.expert/explorer/testnet/tx/5a215bae9e60eea77a9129e86a28affa1abd808d43862c07c6e304e870cb6299) |

Account 285 is owned by `CA4GBTUUJIHE5PK4DF4KEVG3WGPBBAXXQZXAPS3TZ3OFFOVMB2YH2VRA`, which is that contract and not a wallet. `npm run verify:passkey` reads all of this from the network: that each transaction did what the table says, that the owner runs the passkey account code in this repository, and that it holds a P-256 key. `node scripts/passkey.mjs` runs the whole flow again on testnet with a new passkey, and also shows a stranger's passkey and a signature for another call refused. In a browser, the last card on the first page does it with a passkey of your own device; `node scripts/web-passkey.mjs` drives that card with Chromium's virtual authenticator.

The same run was repeated in Circle's test USDC, the coin a customer is most likely to hold: account 287 is owned by the passkey account `CDG2KRDNGI3R5H7YSFCBLQ7FMBLRPNAYPET6TGITN2SGYNRUGT2O5BEV`, received 3 USDC at its drop address, agreed to at most 1 USDC an hour, was [charged 0.4 USDC](https://stellar.expert/explorer/testnet/tx/9c8207b5d7aa07aee46af4b098d58ae0694a533ccb4095607cc657672a770b04) by the shop's key alone, and [took the remaining 2.6 USDC out](https://stellar.expert/explorer/testnet/tx/4541cb81d6a7a73df8511fd3db11d29212998b8a5740d46e4af4872aeee7fba9). That record is [`packages/cli/passkey-usdc.json`](packages/cli/passkey-usdc.json), and `npm run judge` checks it with the rest.

The device's prompt does not show what is being signed, as a wallet's does: the page tells the passkey what to sign. The limits of that are in [docs/LIMITS.md](docs/LIMITS.md).

### A plan the merchant cannot break

A signed ceiling protects the customer from the worst case. It does not say what the merchant will do under it: with a ceiling of 10 a month, a merchant that promised 5 can still take 10, and a refund is a favour.

[`contracts/plan`](contracts/plan/src/lib.rs) closes that. A merchant makes a plan by deploying it, and the plan opens the merchant account in Berth for itself, so the account never has another owner. Berth lets only an account's owner charge, move or withdraw, and that owner is now code with these rules:

- `bill` takes exactly the plan's price, at most once a period, and anyone can send it. No key is needed to bill, so there is no billing key to leak.
- `undo`, signed by the subscriber, returns the whole latest charge and ends the subscription, for as long as the plan says. Until that time has passed the charge is set aside and the merchant cannot take it out.
- `pause`, signed by the subscriber, stops billing until a time they name. The longest pause the plan allows is counted from the day the next charge falls due, so pausing again and again does not put a charge off for longer.
- A lower price holds at once. A higher one is only announced, and is charged after the notice written in the plan. It still has to fit under the ceiling the subscriber signed.
- `pay_out`, signed by the merchant, sends out only money that can no longer be undone.

The merchant keeps one right over the money, to be paid, and one over the terms, to lower the price or announce a higher one.

On the site this is not only the demo card. The subscribe page of a merchant whose account is owned by a plan reads the plan from the ledger and shows its price, the time to undo, the pause and the notice before the customer signs; for a merchant owned by a key it says that nothing but the limit binds it. The customer's account page shows the plan beside the subscription, with the last charge, and lets the owner's wallet take that charge back or pause: the page builds the call, holds it to the plan code it knows, and the wallet signs it. This run on testnet used a period of two minutes so that it fits in a few:

| Step                                                                               | Transaction                                                                                                                |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A plan is made: 5 XLM every two minutes, 100 seconds to undo, 45 seconds of notice | [`67ff68fe…`](https://stellar.expert/explorer/testnet/tx/67ff68fec9c6056d4c177e4a712a2d4c8b64bd48064c72c45b4f11aa3a478bed) |
| A subscriber with a wallet agrees to at most 10 XLM every two minutes              | [`c520551c…`](https://stellar.expert/explorer/testnet/tx/c520551c33763ab4a1d5a3997c198f0f72e13cd9a8d3c67f500f7b991927868b) |
| The merchant puts 1 XLM of its own into the account                                | [`d2691ef5…`](https://stellar.expert/explorer/testnet/tx/d2691ef59ee2c7398680cd1d2f54bd302daec3980a9696cf1b1cae5c3c7ecfbd) |
| A stranger’s key bills the subscriber 5 XLM                                        | [`36984ec5…`](https://stellar.expert/explorer/testnet/tx/36984ec5ab5000389f70ca8ef0e9cd074b16a0cbe254806d8677243f44da95a7) |
| The subscriber undoes the charge and gets 5 XLM back                               | [`d2283057…`](https://stellar.expert/explorer/testnet/tx/d2283057e03a4cdba236728435b1f312181399dde9d36a603e377ed0cb1031d0) |
| A subscriber with only a passkey agrees to at most 10 XLM every two minutes        | [`a9be61b8…`](https://stellar.expert/explorer/testnet/tx/a9be61b800b9dca1078bacd881c2f7851a0b6e5870122b8e6216bd6a223a8f7c) |
| The merchant announces a price of 8 XLM                                            | [`ac30a456…`](https://stellar.expert/explorer/testnet/tx/ac30a456e2b3bd041035f277b21ba25a1fc58b94a784276e2949e16479f9ebc7) |
| Billed at once, the subscriber pays the old price                                  | [`3c4cf840…`](https://stellar.expert/explorer/testnet/tx/3c4cf8409d7b4154383c56ee7c6f960b76a802a8c1ead76537d0f1221a6bb733) |
| The subscriber pauses with a passkey                                               | [`9d5fe5d6…`](https://stellar.expert/explorer/testnet/tx/9d5fe5d6b4d59f76e027deaa90ec05811137d637bd008f4e08c225160b8c354e) |
| After the pause and the notice, 8 XLM are billed                                   | [`7b4451b2…`](https://stellar.expert/explorer/testnet/tx/7b4451b2ed926809723dafdd19a572ec50380efdab357207f83ce6a14aea1dd3) |
| The merchant takes out what can no longer be undone                                | [`47cac5a4…`](https://stellar.expert/explorer/testnet/tx/47cac5a426e513b44e60e0fd56175d9748fc8c892783fd62f73fa728c81d03bc) |
| The last charge is freed once its time to undo has passed                          | [`32d0a3be…`](https://stellar.expert/explorer/testnet/tx/32d0a3be8d212860c97672b38165081b381fe4a0cff149cf7fb74607474c3e8a) |

Merchant account 320 is owned by `CBZAZCUIHE36MNQDCSSS7GQB6CX7HXELLUZMHLZR63A4TYLMSU5M4G4E`, which is the plan and not a key. `npm run verify:plan` reads all of this from the network: that each transaction called what the table says, that the owner of the account runs the plan code in this repository and bills through this contract, and what the two subscriptions were charged. `node scripts/plan.mjs` runs it again with a new plan and also shows the refusals: the merchant's own key charging, a second bill in a period, a bill during a pause, a pause that is too long or asked again to stretch it, a wallet that is not the subscriber's asked to undo, and a payout of money that can still be undone. In it one subscriber pauses and undoes the way a wallet does on the account page, by signing a transaction built for it.

Where Berth keeps a fee from each charge, the merchant account receives a little less than the price, so the plan bills only while the account could still give every held charge back whole; the merchant keeps a small float in it. What a plan does not do is in [docs/LIMITS.md](docs/LIMITS.md).

### Paid from the wallet: nothing paid in ahead

Berth charges a subscription out of what the paying account holds in the contract, so a subscriber would have to pay in before the first charge and keep the account funded. [`contracts/purse`](contracts/purse/src/lib.rs) removes that step and keeps the ceiling. The subscriber signs the limit as before, names their wallet to the purse (`enroll`) and gives the purse an ordinary token allowance. At a charge the purse moves from the wallet into the subscriber's own account exactly what the charge is short of, and Berth charges it, in one transaction:

- `fund_and_charge` is signed by the owner of the merchant account, as a charge in Berth is. `fund_and_bill` is for a merchant bound by a plan and anyone can send it; it moves money only if the plan itself then bills its price.
- The purse never moves more than the subscriber's limit still leaves in the period, whatever the allowance says, and it pays into no account but the one the wallet enrolled.
- A charge that is refused, for any reason, takes nothing from the wallet, because the move and the charge are one transaction.
- The subscriber ends it from the wallet alone: by setting the allowance to zero, by `leave`, or by cancelling the subscription.

The merchant holds no allowance at any point. A biller run with `berth bill run --purse <contract>` charges a short account from its wallet in the same round. This run on testnet used a period of two minutes:

| Step                                                                                        | Transaction                                                                                                                | Fee paid, XLM |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------- |
| A purse is made for the reference contract                                                  | [`6356d912…`](https://stellar.expert/explorer/testnet/tx/6356d9120c0eba6feac1c4130113bb73397eeb1fc531c3c2f8924f1822bebb43) | 7.5137129     |
| A subscriber agrees to at most 10 XLM every two minutes and pays nothing in                 | [`cb7ac185…`](https://stellar.expert/explorer/testnet/tx/cb7ac18598d919a37c0fbb9bb8b262e7da53eaaff7e694056047a463505a3dc4) | 0.0586716     |
| The subscriber’s wallet enrolls the account with the purse                                  | [`fb7fbd6d…`](https://stellar.expert/explorer/testnet/tx/fb7fbd6ddf6bd097d42b4a3cea17e633ef220ad59f3c00ed9f914e2cc63072cf) | 0.0355775     |
| The wallet allows the purse up to 40 XLM for 90 days                                        | [`ad4f6d04…`](https://stellar.expert/explorer/testnet/tx/ad4f6d04319c308e6c003218eef873f1084fe3e216421c7d6a06916dbee070e9) | 0.0190667     |
| The merchant charges 5 XLM, and they leave the wallet in this transaction                   | [`13b96fc1…`](https://stellar.expert/explorer/testnet/tx/13b96fc148185a92b696a2a88864fc1c43b81dab070244a037282935dda9d501) | 0.038223      |
| A stranger’s key bills a plan’s 3 XLM from the wallet                                       | [`8166fa19…`](https://stellar.expert/explorer/testnet/tx/8166fa19dd74faa659d2080a805663364dfe73171e1f71e851b9a2b83cbd2d4a) | 0.0823468     |
| The merchant’s biller finds an account that holds nothing and charges 4 XLM from its wallet | [`4c406311…`](https://stellar.expert/explorer/testnet/tx/4c406311e710c49d673e9fc85407a656f401506cf7ab4b762c60684d229e4017) | 0.0025102     |
| The subscriber sets the allowance to zero                                                   | [`0e9eb222…`](https://stellar.expert/explorer/testnet/tx/0e9eb2224862cd7b443f2b95d642e55f330054c10b2949d7358f9fbcd555c018) | 0.0008757     |
| The subscriber leaves the purse                                                             | [`c1878699…`](https://stellar.expert/explorer/testnet/tx/c1878699319c577727869bde642ff83f108475cf057f732810b1c9610c5c9547) | 0.0008167     |
| The subscriber enrolls again                                                                | [`c4302153…`](https://stellar.expert/explorer/testnet/tx/c43021535ec4a57f70f6c71f18877a8f75b0ecdb9b17ae6bc7cbf1c30bcf8575) | 0.0360139     |
| A period later, with the allowance given again, the merchant charges 5 XLM from the wallet  | [`48aca3e1…`](https://stellar.expert/explorer/testnet/tx/48aca3e140cadae6085254158d90cc81b223657c31ba282449b1a028848140c8) | 0.002511      |

Each charge in the table found account 376 empty and took its amount from the wallet `GBPH7USPRIRIRERSCJX63SL7GLEYMGYVNM5HU5STM4T4AAQTN5VF7KUB` in the transaction that made it. The purse is [`CDSKYL626OGUVRVWHVSXYUFCVW5OPAIELLCXSY5MUFTSFFZ44VXXLCDE`](https://stellar.expert/explorer/testnet/contract/CDSKYL626OGUVRVWHVSXYUFCVW5OPAIELLCXSY5MUFTSFFZ44VXXLCDE). `npm run verify:purse` reads all of this from the network: that each transaction called what the table says, that the purse runs the code in this repository and pays into this contract, which wallet it names for the account, and what the three subscriptions were charged. `node scripts/purse.mjs` runs it again with a new purse and also shows what moves nothing: a charge above what the limit leaves, a call by a stranger's key, a second bill of the plan in a period, a wallet that has left and an allowance set to zero. Making the purse cost 7.5 XLM at that day's price for storage, paid once by whoever deploys it; its other fees are compared with paying in ahead in [docs/COSTS.md](docs/COSTS.md#paid-from-the-wallet), and what a purse does not do is in [docs/LIMITS.md](docs/LIMITS.md).

## How it works

[docs/GUIDE.md](docs/GUIDE.md) has all of it: the contract and its ids, [drop addresses](docs/GUIDE.md#drop-addresses), [subscriptions that bill themselves](docs/GUIDE.md#subscriptions-that-bill-themselves), [what attesters can and cannot do](docs/GUIDE.md#what-attesters-can-and-cannot-do), [the guardian key](docs/GUIDE.md#the-guardian-key), every call, the SDK, and the layout of this repository. [docs/DESIGN.md](docs/DESIGN.md) gives the reasons, and [docs/INTEGRATE.md](docs/INTEGRATE.md) is for a merchant who wants to use it.

## Tests

```
cargo test          155 contract tests: 92 of Berth, including a randomised solvency invariant (a 93rd, the long run of it, is run on request), 14 of the passkey account, 21 of the plan and 28 of the purse
npm test            248 tests of the SDK, the attester, the audit, the notifier, the biller, the command line, plan links and the button's tag
npm run demo        the whole flow against testnet
npm run verify      what this README says about the reference deployment, against the network
npm run billing:test  billing against testnet: the race for a period, short accounts, notices; five minutes
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the sandbox, the shop, a subscribe link, billing, the guardian key, the subscribe button, a
                    payment and a subscription on the live contract, a charge paid from the visitor's wallet, a subscription with a passkey and a plan with the visitor as its merchant, driven in a browser by Playwright; about 40 minutes
                    (scripts/web-lib.mjs says what to install first)
```

`cargo test -- --ignored` runs the randomised invariant from forty more starting points, 28,000 steps in all. It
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
twenty minutes, which is the throughput limit described below. Its last run: 240 deposits, 240 credited; 24 drop
payments credited with no attester and 14 late collections refused; 16 overpayments returned, 20 amounts
forwarded, 12 shares credited, 4 charges refused at the limit; an attester restarted afterwards found all 240
already reported and sent nothing; books equal to the stroop.

The first runs of this test found two faults, both fixed. Accounts and invoices were numbered by one counter each,
so two merchants creating an invoice in the same ledger collided and one transaction failed; now every account
numbers its own invoices. And the SDK did not recognise a transaction that passed simulation but failed on the
ledger; now it simulates and sends it again.

## What was built when

Everything in this repository was written during Stellar Hacks: Full Orbit, which opened on 14 December 2026. The work began on 19 December and was kept in a local repository; this public one was opened on 23 December, so its first commits are large snapshots of the work up to then, and every change since is a commit of its own. There is no code from an earlier project, no earlier
version of this one, and it has received no grant or award. What is not ours are the open-source libraries it depends on,
listed in `package.json` and `Cargo.toml`.

## Limits

None of the contracts here (Berth, the drop, the passkey account, the plan, the purse) has been audited. Berth's mainnet deployment has one admin key, one attester and no guardian key, and is there to be checked, not to hold anyone's money. Attesters at the threshold can misdirect a
deposit that is not credited yet (never create money), which is why drop addresses and direct deposits exist.
The public RPC keeps a week of events, and the audit can only check what it can still read. A biller charges
about twelve subscriptions a minute per key. The subscribe and account pages were tried with two wallets, Varial and Albedo.
The demo shop keeps the merchant's test key in the browser, which a real shop would never do;
`examples/shop` shows the same shop with a server.

[docs/LIMITS.md](docs/LIMITS.md) has the full list, with measurements.

## Licence

Apache-2.0
