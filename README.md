# Berth

Subscriptions and payments for a business on Stellar, in one contract. A customer signs one limit, "at most this
much per period", and is billed inside it with no further signature; the contract refuses anything above it.
Every customer and every invoice has an address of its own, so a plain transfer from any wallet is enough.

**Live on Stellar testnet: <https://androlic1.github.io/berth/>** — nothing to install. The same contract is
[deployed on mainnet](#on-mainnet) too, and [docs/demo.mp4](docs/demo.mp4) shows all of it in 84 seconds. Two buttons on the first
page pay into the deployed contract and take a subscription through it, with keys the page makes for you.

![The Berth sandbox: an invoice with a deposit address of its own, on Stellar testnet](docs/img/sandbox.webp)

## Who it is for

A shop or a service that wants to be paid in XLM or a stablecoin on Stellar. Before it can take its first
payment it has four jobs to do, and each of them is usually done with a server that everybody has to trust.

| The job                                   | How it is usually done                                                             | With Berth                                                                                                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Charge a plan every month                 | The customer signs every time, or the merchant is given a key or an open allowance | The customer signs one limit: at most this much per period. A biller charges each period exactly once and keeps no database; the contract refuses anything above the limit |
| Know which customer or order a payment is | One shared address and a memo the payer must not forget; a server matches them     | Every customer and every invoice has an address of its own. The id is inside the address, so a plain transfer from any wallet or exchange is enough                        |
| Credit the payment                        | The merchant's server watches the chain and keeps the books                        | Several attesters must agree and can never credit more than the contract holds. Or nobody is involved at all: a drop address is credited by the contract itself            |
| Show that the books are right             | The operator says so                                                               | Anyone audits them against the ledger, from a web page or with one command, with no key                                                                                    |

An example. A service sells a plan for 5 USDC a month. It sends its customer one link. The customer opens it,
connects a wallet and signs "at most 5 USDC every 30 days". Or it puts one script tag on its own site, which
becomes a subscribe button that opens the same page. From then on `berth bill run` charges the plan once
per period and tells the service's server `billing.paid`, or `billing.past_due` when the account is short. The
customer has a page of their own that shows what was charged, ends the subscription and takes their money out.

The same contract serves an exchange or a custodian that wants a deposit address per customer instead of a memo,
a marketplace that shares income with partners in the transaction that credits it, and an API that is paid per
call inside a budget.

### What it costs

The usual way to give every customer an address of their own on Stellar is an account for each. An account must
hold a minimum balance for as long as it exists, more for every token it can hold, and it has a key that somebody
has to keep. A Berth account is a number in one contract. It is not free either: the network charges for every
new entry a contract stores, and that charge is most of each fee below.

Every fee in these tables is what a transaction of the reference deployment paid on testnet. Each of those
transactions is in the list under [On testnet](#on-testnet) with a link to the explorer, and
`node scripts/reference.mjs` writes the tables from them.

<!-- costs:start -->

| For 10,000 customers        | A Stellar account for each                                                                             | Berth                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| To have the addresses       | 10,000 XLM set aside, 1 XLM minimum balance each, returned only when an account is closed with its key | 1,791 XLM paid once, 0.1790986 for each account opened, most of it the network's charge for storing a new entry |
| To hold USDC as well        | 5,000 XLM more, 0.5 XLM for each trustline                                                             | nothing more: the contract holds the token, an account is a number                                              |
| Keys to keep safe           | 10,000                                                                                                 | none: an address is the contract and the id                                                                     |
| Sweeping the money together | a transaction from each account                                                                        | none: one contract holds it, and each balance is a number in it                                                 |

| What happens                                                                                                    | Who pays the network | The first time, XLM | Every time after, XLM |
| --------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------- | --------------------- |
| An account is opened (the first on a new deployment, then each one after)                                       | its owner            | 0.1963132           | 0.1790986             |
| A merchant creates an invoice (the same)                                                                        | the merchant         | 0.4422239           | 0.3544582             |
| A customer signs a subscription limit (the same)                                                                | the customer         | 0.5424948           | 0.451599              |
| A customer pays a W deposit address (the first payment a deployment ever gets, then each one after)             | the customer         | 0.0884162           | 0.0006496             |
| A customer pays a drop address (the first payment to that address, then later ones to it)                       | the customer         | 0.0883977           | 0.0006311             |
| A payment to a drop address is collected, no attester (the first collection from that address, then later ones) | whoever collects     | 0.1442594           | 0.0013101             |
| A period of a subscription is charged                                                                           | the merchant         | 0.0012935           | 0.0012935             |
| An attester reports a deposit                                                                                   | the attester         | 0.0019743           | not measured apart    |
| A merchant withdraws                                                                                            | the merchant         | 0.0010815           | not measured apart    |
| A guardian key is set                                                                                           | the operator         | 0.0504926           | not measured apart    |

<!-- costs:end -->

Five things to read with them. The fees are testnet's when they were measured, in the evening of 21 December
2026 (UTC), and most of each is the network's price for storage, which is not fixed: it follows how much contract
data the network holds against a target, gently below the target and steeply above it. That evening testnet was
just under its target of 7 GB. The next morning it was over it, and opening an account on the same deployment
cost 5.48 XLM, thirty times the table's figure (transaction
`a36350e04b8990a69e627ad2bc0218f34d510794f05c6f562eaa21f65df38ab4`); whoever runs the demos while that lasts will
see fees like that, paid in test XLM from the faucet. Mainnet's numbers are its own: read the same day, it held
1.63 GB against a target of 3 GB, so by the same rule its price for storage was below what testnet charged when
the table was measured. The table is testnet's; what the same calls paid on mainnet on 23 December is under [On mainnet](#on-mainnet):
first-time calls there cost between a fifth and a half of the table's figures. The first time
costs more than every time after, and both are shown: the first call of a kind on a new deployment, the first
payment to an address and the first collection from a drop address each set something up on the ledger. That
matters most for drop addresses: every invoice has a drop address of its own, so a payer who uses it meets the
first-time fee, while a payer who uses the `W...` address of the same invoice does not. A first collection costs more again when the account has never held that token, because its balance is then a new entry too; the payment on the landing page is such a case, and its links show what it paid. A charge, a withdrawal
or a report costs a hundredth of what creating something does, because nothing new is stored. And the dearest
lines are paid once: an account is opened once, a limit is signed once. What that buys is storage
ahead of time: the contract keeps every entry it writes alive for the next 30 to 60 days and extends it whenever
it is used, and the network charges for that time when the entry is written.

## Try it

With nothing installed: open <https://androlic1.github.io/berth/> and press the two buttons on the first page.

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
opens: how many accounts it has, what it holds and what it owes. Three things to do there:

- **Pay into the live contract, then subscribe on it, under a minute.** One button makes a test key
  in the browser, opens an account of your own on the reference deployment and pays 5 test XLM into it through a
  drop address: the faucet funds the key, then three transactions follow, each with a link to the explorer, no
  wallet and no sandbox. A second button runs a subscription on that same contract: your account agrees to pay a
  shop (a second test key of the browser) at most 1 XLM a day, the shop charges 1 XLM with no signature of
  yours, tries to take a second XLM the same day and is refused by the contract, and you end it. The shop's key
  and account are made ready while the payment runs, so the subscription itself takes about 15 seconds. The account's
  public page and the public audit of the contract then show all of it.

  ![The first page after both buttons: the payment and the subscription on the live contract, each step with its transaction](docs/img/live.webp)

  When testnet's price for storage is high, opening an account there costs tens or hundreds of XLM (see
  [What it costs](#what-it-costs)); the page shows the price before you press. For that case it offers a third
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
[docs/demo.mp4](docs/demo.mp4), 84 seconds with narration, is the public site: a payment and a subscription on the live
contract, the customer's page, the subscribe button, the audit, and the check of the mainnet deployment.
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

| What                                                                                                                                                 | Confirm it with                                                                        | Takes         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------- |
| The contract on testnet is the code in this repository, and the transactions below happened                                                          | `npm run verify`                                                                       | 30 seconds    |
| The same code is deployed on mainnet, and an invoice, a drop payment, a subscription and a charge happened there with real XLM                       | `npm run verify:mainnet`                                                               | half a minute |
| The whole flow works on a fresh deployment, from the first key to the audit                                                                          | `npm run demo`                                                                         | 4 minutes     |
| The contract's rules, among them that the books always balance                                                                                       | `cargo test`                                                                           | 1 minute      |
| The SDK, the attester, the audit, the notifier, the biller and the command line                                                                      | `npm test`                                                                             | 1 minute      |
| A period is charged once, even by six billers at the same instant; short accounts, notices                                                           | `npm run billing:test`                                                                 | 5 minutes     |
| Nothing is lost or doubled when many pay, report and collect at once                                                                                 | `npm run load`                                                                         | 10 minutes    |
| A shop that is paid by `W...` and by drop address and confirms orders by signed notice                                                               | `node examples/shop/e2e.mjs`                                                           | 2 minutes     |
| The browser app: sandbox, shop, a subscribe link, the account page, billing, the guardian key, the subscribe button, a live payment and subscription | `npm run web:e2e` (needs Playwright, see `scripts/web-lib.mjs`)                        | 40 minutes    |
| A subscription on the live contract: charged once by the shop, a second charge refused, ended by the payer                                           | the second button on the first page of `npm run web`                                   | 1 minute      |
| The same on shared demo accounts when testnet prices new entries out of reach: nothing opened, fees of a fraction of a cent                          | the link under the first button on that page                                           | 20 seconds    |
| A call that would cost more than a limit is not sent                                                                                                 | `npm run berth -- account open --as demo-partner --max-fee 0.01`, after `npm run demo` | 5 seconds     |
| A stolen admin key cannot replace the code, and a lost one is replaced by the guardian key                                                           | `npm run demo`, its last step but one; `cargo test guardian`                           | 4 minutes     |

Not finished, and not claimed: the contract has not been audited; the mainnet deployment is a proof that it runs there, not a service; attesters are a program
anyone can run, not a network that exists today; the xBull browser extension has not been tried, only its web wallet; the button has been run in Chromium only. [docs/LIMITS.md](docs/LIMITS.md) lists every limit that is known.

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

## How it works

Since Protocol 30 (CAP-84) a contract address can carry a 64-bit id. The pair is written as a `W...` address: 32
bytes of contract id followed by 8 bytes of id. When a token is transferred to such an address, the token contract
moves the balance to the contract and writes the id into its transfer event.

```
 payer's wallet                token contract                    ledger events
 transfer(to = W...)  ───────► balance moves to the Berth  ────► transfer { to: C..., amount, to_muxed_id }
                               contract address
```

The receiving contract is not called. Berth therefore cannot see the payment, let alone the id. This is the gap
the project closes:

```
 ledger events ──► attesters read the event ──► attest(claim) ──► Berth credits account or invoice
                   (k of n must agree)           checked against
                                                 what Berth holds
```

A claim says: this event, in this transaction, moved this amount of this token to this id. The contract credits
it when enough attesters have reported exactly the same claim, and then only if it holds tokens beyond what it
already owes. Each event can be credited once, ever.

A payer who does know about Berth can skip all of this and call `deposit`, which moves the tokens and credits them
in the same transaction with no attester involved.

### Drop addresses

There is a third way in, for payers who know nothing about Berth and merchants who want no attesters. Every id
also has a drop address: the address a small contract deployed by Berth, with the id as its salt, would have.
Anyone can work it out from the Berth contract id and the id. A token accepts a transfer to it whether or not
anything is deployed there.

```
 payer's wallet                token contract                     anyone, later
 transfer(to = C...drop) ────► balance sits at the drop ────────► collect(id, token)
                               address, which is the id's alone   Berth deploys the drop if needed, has it
                                                                  send everything to Berth, measures what
                                                                  arrived and credits the id with it
```

Nothing in this path can be forged. The amount is what the token moved, measured by the contract in the same
transaction, and the id is fixed by the address. Whoever calls `collect` chooses nothing and gets nothing, so it
can be the merchant's server, the payer's wallet or a stranger. The price is a second transaction, and that the
contract does not learn who sent the money. `docs/DESIGN.md` has the details.

Ids below 2^63 are accounts, ids from 2^63 up are invoices, and id 0 is the house account that collects fees and
payments that match nothing. Account ids run from 1 to 2^31 - 1. An invoice id holds its account's id and the
invoice's number within that account, so tools name it `account-number`: `2-5` is the fifth invoice of account 2.

## Subscriptions that bill themselves

A subscription is a limit the payer signs once: at most this much per period to this merchant account, with an
optional total and end date. The contract holds the limit and refuses any charge above it. That alone is a
permission. Billing turns it into a plan that is paid on time, once, without the payer and without a database.

**The merchant** names its plans and starts a biller:

```
npm run berth -- bill run --merchant 1 --plan pro:5:30d --token USDC \
    --url https://service.example/billing --secret whsec_... --as merchant
```

A plan is a name, a price and a period. The biller finds every subscription to the merchant account, matches
each with the plan it fits (the same token and period, a limit that covers the price) and charges the price once
per period. `bill once` does a single round, for a scheduler. `berth billing <payer> <number> --price 5` says
where one subscription stands: paid, due, short or ended.

**The customer** gets a link, made by `berth plan-link --merchant 1 --plan pro:5:30d --site https://...` or
copied from the sandbox:

```
https://<the site>/#/subscribe/<the merchant's W address>?price=5&every=2592000&token=C...&name=Pro
```

The page shows the plan and the exact terms, and the customer's wallet (Varial, xBull or Albedo) signs up to
three calls: open an account in the contract, put money in it, and agree to "at most 5 USDC every 30 days". The
page sends nothing the customer did not sign and holds no key. Afterwards `#/account/<the customer's W address>`
is the customer's own page: balances, every subscription with what was charged and when, a button that ends
one, and a way to take the money out.

![The customer's own page: balances, a subscription with what was charged, ending it, taking money out](docs/img/account.webp)

**A button for the merchant's own site.** One script tag, on any page:

```html
<script
  src="https://<the site>/button.js"
  data-to="<the merchant's W address>"
  data-price="5"
  data-every="2592000"
  data-name="Pro"
></script>
```

It becomes a button, "Subscribe · 5 XLM every 30 days", that opens the page above (`data-token` names another
token, `data-label` other words, `data-kind="pay"` with an invoice's address makes a pay button). The button is a
link and nothing else: about 90 lines with no dependency, no cookie and no request, it holds no key and reads nothing
from the page it sits on, and a tag that is wrong says so in place of the button. `button-demo.html` on the same
site is a sample shop page that carries one; the sandbox makes the tag for its own plan. [docs/INTEGRATE.md](docs/INTEGRATE.md)
goes from the tag to a server that knows who has paid, in four steps.

![A sample shop page with the subscribe button its script tag turned into](docs/img/button.webp)

**A limit on what a charge may cost.** The network's fee for a call is mostly its price for storage, and that
price is not fixed: it rose more than a hundredfold on testnet within a day while this was being built (see
[What it costs](#what-it-costs)). A biller pays for every charge on its own, so it can be given a limit:
`berth bill run ... --max-fee 0.05`, or `maxFee` in the SDK. A call that would cost more is not sent, the
subscription is looked at again in the next round, and nothing is lost: an unpaid period is still due when the
price has come down. Every command that calls a contract takes `--max-fee` (or `BERTH_MAX_FEE`); `berth deploy`, `berth drops on` and `berth demo` do not. The pages show the fee of a request
while the visitor's wallet is asked to sign it, and say so when it is far above the usual.

**Why a period is charged once.** The ledger is the only record. Whether the current period is paid is read from
the subscription itself, so a biller can be stopped, started again from nothing, or run on two machines. Two
billers at the same instant are the hard case, and neither the limit nor a check before sending is enough for
it: a limit above the price would let both charges through. So before it charges, a biller reads the sequence
number of its key and then the subscription, and sends the charge only in a transaction that uses the very next
number. If anything was sent with that key in between, the network cannot apply the transaction; the biller
reads again and finds the period paid. `npm run billing:test` measures this on testnet: six billers with one key
are started in the same instant, four periods in a row, on a subscription whose limit would allow three charges
per period. In its last run 24 attempts charged 4 periods once each.

**What the merchant's server is told.** Notices are signed and repeated like every other notice (see below):

| Notice             | When                                                                           | What it carries                                                                         |
| ------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `billing.paid`     | Once per paid period, whoever charged it                                       | the plan, the period, `paid_through`, the transaction, `recovered` if it had been short |
| `billing.past_due` | Once when a period is due and the account holds less than the price            | the plan, the period, what is due                                                       |
| `billing.lapsed`   | Once when it has been short for the grace time (three days unless `--grace`)   | the same, and since when                                                                |
| `billing.ended`    | Once when it is over: cancelled, expired, total reached, account changed owner | the reason and until when it was paid                                                   |

An account that is short is charged in the first round after it is topped up. Nothing is charged for periods
that passed unpaid: the contract has no carry-over, so a merchant that was away for three periods cannot take
three prices at once. A lapsed subscription stays on unless the merchant starts the biller with
`--cancel-lapsed`.

## What attesters can and cannot do

This is the part of the design that needs trust, so it is stated plainly.

Attesters **cannot** create money. A claim is credited only up to the tokens the contract really holds beyond its
liabilities, so the sum of all balances can never exceed what is in the contract. This holds even if every
attester is dishonest. A randomised test (`the_books_always_balance`) runs 700 operations, forged claims among
them, and checks the books after each one.

Each ledger event can be credited once, whatever ledger number a claim gives for it, and a single attester below
the threshold can do nothing alone.

Attesters at or above the threshold **can** misdirect a deposit that has arrived and is not yet credited, by
claiming it for the wrong id. Three things limit this. The threshold: with k of n, k attesters must collude. The
challenge window: an operator can set a number of ledgers during which an accepted claim is not spendable, and
reject it. The audit: every credit is public, and `berth audit` compares each one with the ledger, so a wrong
credit is found by anyone who looks, with no key.

Attesters **can** stall: if fewer than the threshold report, deposits wait. The money stays in the contract and is
credited when they do report. A deposit never expires. An invoice can: whether a payment is on time is judged
when it is credited, not when it was sent, so a payment that waited past the invoice's expiry is held for the
merchant to accept or refund instead of settling by itself.

The operator (admin) can pause, change settings and attesters, reject a pending claim, reinstate one rejected by
mistake, hand over the role in two steps, and upgrade the code. The operator cannot move anyone's balance with
those functions, though an upgrade could change any rule, as with every upgradeable contract. That last power is
what the guardian key below takes away from a single key.

A direct `deposit` involves none of this trust, and neither does a payment to a drop address.

| How money comes in              | Works from                                | Trusted for the credit                                                 | Extra transaction      |
| ------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------- | ---------------------- |
| Plain transfer to `W...`        | every wallet that pays a muxed address    | k of n attesters, for which id is credited; nobody for how much exists | the attesters' reports |
| Plain transfer to a drop `C...` | every wallet that pays a contract address | nobody                                                                 | `collect`, by anyone   |
| `deposit` call                  | wallets that sign contract calls          | nobody                                                                 | none                   |

**Proof of reserves is always on.** What the contract owes in a token is one public number, `liabilities`; what it
holds is the token's own record of its balance. No function can raise the first above the second, and
`berth info`, `berth audit` and the audit page show both for any deployment, to anyone.

## The guardian key

One key that can replace the code of a contract that holds everybody's money is the weakest point of any
upgradeable contract, and that key is an ordinary signing key: the kind a large quantum computer would break.
Protocol 30 gave contracts a host function that verifies ML-DSA-65 signatures (FIPS 204), which are not known to
be breakable that way. Berth uses it for a second key over the contract.

```
npm run berth -- guardian new vault                      # a key in .berth/keys; it needs no account and no XLM
npm run berth -- guardian set vault --delay 17280 --as admin
npm run berth -- upgrade --as admin                      # refused before anything is sent: it needs --guardian
npm run berth -- upgrade --as admin --guardian vault     # goes through, signed by both
```

While a guardian key is set:

- **The code changes only with both signatures.** `upgrade` needs the admin's signature and the guardian's. A
  thief with the admin key cannot put other code in. A thief with the guardian key cannot either: all that key
  can do alone is start a recovery, which waits out its delay in public.
- **A lost or stolen admin key is replaced.** The guardian signs for a new admin; anyone sends that
  (`berth recover start`), and after the delay the guardian was given, anyone completes it (`berth recover
finish`). The delay is the time the owner has to notice a recovery they did not start; an owner who holds both
  keys ends one by replacing the guardian key.
- **The guardian is replaced or removed only with its own signature** beside the admin's.

Three choices in how it is built:

- The guardian key signs a message, never a transaction, and has no account. `berth guardian sign ... --nonce n`
  makes the signature on a machine that is never online; the text it prints is carried to any machine that sends
  it with `--proof`. The message names the network, the contract, the action and a number that is used once, so
  a signature fits one action on one contract, once.
- The contract keeps 32 bytes, the SHA-256 of the key, not the 1,952 bytes of the key. The key comes with each
  signature and is checked against the hash. Setting a guardian this way costs a few hundredths of an XLM
  (the measured fee is in the table under "What it costs") where storing the key cost 1.6, and the key is not
  published until it is first used.
- A signature by the guardian has no date on it. It stays good until the guardian's next signature is used on
  that contract, whatever that one is for; an owner who signed for something and thought better of it uses the
  number up with any other signed action.
- Everything else about the contract is untouched by it: with no guardian set, `upgrade` works as before.

What it does not do is in [docs/LIMITS.md](docs/LIMITS.md): the admin's other powers stay with the admin key,
and a guardian key that is lost cannot be replaced, which leaves the code as it is for good.

## What it can do

Accounts

- Open an account (anyone for themselves, or only the operator, as configured), hand it to a new owner
- A deposit address per account, payable by plain transfer from a wallet, exchange or contract that can send to a muxed address
- Withdraw to any address, including another muxed address such as an exchange deposit address
- Move balances between accounts inside the contract without touching the token
- Allowances with an expiry, for a service that spends on an owner's behalf; they end for good when the account
  changes owner

Invoices

- An invoice with its own address, an amount, an optional expiry and a note
- Part payments accumulate; the invoice settles when the amount is reached
- A fee in basis points (at most 5%) on settlement and on subscription charges, credited to a fee account
- Overpayments and payments after settlement, expiry or cancellation are held apart; the merchant refunds them to
  any address or keeps them
- Cancel an open invoice
- Exact invoices: anything the invoice did not ask for goes back to its sender in the same transaction, with no
  step for the merchant

Rules for incoming money

- An account can give up to eight other accounts a share of its income, in hundredths of a percent
- It can also send what is left straight out of the contract to an address, so a merchant's wallet fills by itself
- A rule applies to income only (deposits, settled invoices, subscription charges) and a share received through a
  rule is never passed on again, so rules cannot loop
- If the transfer out fails, the money stays in the account; a rule ends when the account changes owner

Subscriptions

- The payer sets every bound: the merchant account, the token, the most per period, the length of a period, and
  optionally a total and an end date
- The merchant's owner charges any amount inside those bounds without a signature from the payer
- What was not charged in one period does not carry over
- Either side ends it; it also ends for good when the paying account changes owner, even if the account later
  returns to the same owner. If the merchant account changes owner, the new owner is the one who charges
- `chargeable` tells the merchant what a charge could take right now

Billing

- Plans: a name, a price and a period; every subscription is billed for the plan it fits
- A biller that charges each period once and keeps no database; safe to stop, restart or run twice
- Signed notices for paid, past due, lapsed and ended; an account that was short is charged once it is topped up
- A subscribe link the customer opens and signs with a wallet of their own, and a page of the customer's own to
  see charges, end a subscription and withdraw

Deposits

- k-of-n attesters over identical claims, at most 20 attesters
- Replay protection per ledger event, kept forever
- Solvency cap on every credit
- Optional challenge window with permissionless finalize, operator reject and reinstate
- Direct deposits credited atomically
- Drop addresses: a contract address per id, credited by `collect` with no attester, callable by anyone
- Payments without an id, to an unknown id, or in the wrong token for an invoice go to the house account, where the
  operator can return them

Operations

- Pause and resume, two-step admin handover, upgrade
- A post-quantum guardian key (ML-DSA-65): upgrades need both signatures, and it replaces a lost admin key
- Typed events for everything that changes
- Views for every piece of state

Tooling

- `@berth/sdk`: typed client, deposit address encoding, event scanning, local claim hashing, where a subscription
  stands for a price, and calls built for a wallet to sign
- `@berth/attester`: the service that reports deposits, the audit, the biller, and the notifier that posts signed
  notices to a server and repeats them with growing pauses until it answers
- `@berth/cli`: every function as a command, plus `demo` and `verify`
- `@berth/web`: the browser sandbox, the demo shop and the four public pages (pay, subscribe, account, audit)
- `examples/shop`: a web shop in one file. Every order is an exact invoice, the buyer pays a `W...` or a drop
  address, and the order is confirmed by a signed notice. With it comes a pay button any page can embed
- `examples/paid-api`: an HTTP API that charges per call under a subscription, and a client with a budget

## Using the SDK

```ts
import { Berth, TESTNET, nativeToken, toUnits, payToAddress } from '@berth/sdk';

const berth = new Berth({ contractId, network: TESTNET, signer: merchantKey });

const { value: account } = await berth.openAccount();
const address = berth.addressOf(account); // W..., hand this to the customer

const { value: invoice } = await berth.createInvoice({
  merchant: account,
  token: nativeToken(TESTNET),
  amount: toUnits('12.5'),
  memo: 'order 1001',
});
console.log(invoice.address); // W..., unique to this invoice

// The payer needs nothing from Berth. A plain transfer does this:
await payToAddress({
  network: TESTNET,
  signer: customerKey,
  token: nativeToken(TESTNET),
  to: invoice.address,
  amount: toUnits('12.5'),
});
```

The same invoice with no attester: pay its drop address and let anyone collect.

```ts
const drop = berth.dropAddress(invoice.id); // C..., worked out locally
await payToAddress({ network: TESTNET, signer: customerKey, token: nativeToken(TESTNET), to: drop, amount });
await berth.collect(invoice.id, nativeToken(TESTNET)); // any key may send this
```

A subscription and a split:

```ts
// The customer, once: at most 10 XLM every 30 days to the merchant's account.
const { value: number } = await berth.as(customerKey).subscribe({
  payer: customerAccount,
  merchant: account,
  token: nativeToken(TESTNET),
  limit: toUnits('10'),
  periodSeconds: 30 * 24 * 3600,
});

// The merchant, whenever it is due. No signature from the customer.
await berth.charge(customerAccount, number, toUnits('10'));

// The merchant gives a partner 20% of everything account earns from now on.
await berth.setRule(account, { shares: [{ to: partnerAccount, percent: 20 }] });
```

Billing the plan instead of charging by hand, and asking where a subscription stands:

```ts
import { Biller } from '@berth/attester';
import { fileStore } from '@berth/attester/file';

const pro = { name: 'pro', token: nativeToken(TESTNET), price: toUnits('10'), periodSeconds: 30 * 24 * 3600 };
const biller = new Biller({
  berth, // signs as the owner of the merchant account
  rpcUrl: TESTNET.rpcUrl,
  merchant: account,
  plans: [pro],
  delivery: { url: 'https://service.example/billing', secret },
  store: fileStore('billing.json'),
});
await biller.run(60_000); // or `await biller.round()` from a scheduler

const now = await berth.billing(customerAccount, number, pro.price);
console.log(now?.state, now?.paidThrough); // 'paid' | 'due' | 'short' | 'ended'
```

A call for the customer's own wallet to sign, as the subscribe page does it. `buildCall` simulates the call and
returns the transaction; the wallet signs it and `submitSigned` sends it.

```ts
import { buildCall, submitSigned } from '@berth/sdk';

const xdr = await buildCall(
  { network: TESTNET, contractId, from: walletAddress },
  {
    call: 'subscribe',
    payer: customerAccount,
    merchant: account,
    token,
    limit: toUnits('10'),
    periodSeconds: 2592000,
  },
);
const signed = await wallet.signTransaction(xdr); // Varial, xBull, Albedo...
await submitSigned(TESTNET, signed);
```

Telling your server, and checking that a notice is real:

```ts
import { Notifier, verifyNotice } from '@berth/attester';

await new Notifier({ rpcUrl, contractId, url: 'https://shop.example/hook', secret, store }).run(5000);

// In the receiving server:
const ok = await verifyNotice(secret, request.headers['berth-signature'], rawBody);
```

A notice carries the event's id as `id` in its signed body and again in the header `berth-delivery`. A receiver
that has seen that id before can ignore the repeat, which makes delivery safe to retry. The signature covers the
body and the timestamp, not the header, so take the id from the body or check that the header equals it, as
`examples/shop/server.mjs` does.

Running an attester:

```ts
import { Attester } from '@berth/attester';
import { fileStore } from '@berth/attester/file';

const attester = new Attester({ berth: berth.as(attesterKey), store: fileStore('state.json') });
await attester.run(5000);
```

It keeps only a cursor. Reporting a deposit twice changes nothing, so after a crash it resumes from the saved
cursor, and a periodic rescan picks up anything it missed. It reads before it writes, so a restart with empty state
costs no fees.

## Layout

```
contracts/berth     the contract (Rust, Soroban SDK 30)
contracts/drop      the fifty-line contract behind every drop address
packages/sdk        TypeScript client: calls, addresses, events, billing state, calls for a wallet
packages/attester   attester service, audit, notifier and biller
packages/cli        command line, with the built contract in wasm/ and the reference record
apps/web            sandbox, demo shop and the pay, subscribe, account and audit pages (Vite, React)
docs/DESIGN.md      storage, errors, events, decisions
docs/LIMITS.md      everything that is known not to work or not to be finished
examples/shop       a web shop with a server, its pay button, and an end-to-end test
examples/paid-api   an API that charges per call, and a client with a budget
scripts             bindings generation, load test, billing test, browser tests, reference record
```

## Tests

```
cargo test          92 contract tests, including a randomised solvency invariant
npm test            225 tests of the SDK, the attester, the audit, the notifier, the biller, the command line, plan links and the button's tag
npm run demo        the whole flow against testnet
npm run verify      what this README says about the reference deployment, against the network
npm run billing:test  billing against testnet: the race for a period, short accounts, notices; five minutes
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the sandbox, the shop, a subscribe link, billing, the guardian key, the subscribe button and a
                    payment and a subscription on the live contract, driven in a browser by Playwright; about 40 minutes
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

Everything in this repository was written during Stellar Hacks: Full Orbit, which opened on 14 December 2026. The first commit is from 19 December, and the history shows the rest. There is no code from an earlier project, no earlier
version of this one, and it has received no grant or award. What is not ours are the open-source libraries it depends on,
listed in `package.json` and `Cargo.toml`.

## Limits

The contract has not been audited. Its mainnet deployment has one admin key, one attester and no guardian key, and is there to be checked, not to hold anyone's money. Attesters at the threshold can misdirect a
deposit that is not credited yet (never create money), which is why drop addresses and direct deposits exist.
The public RPC keeps a week of events, and the audit can only check what it can still read. A biller charges
about twelve subscriptions a minute per key. The subscribe and account pages were tried with two wallets, Varial and Albedo.
The demo shop keeps the merchant's test key in the browser, which a real shop would never do;
`examples/shop` shows the same shop with a server.

[docs/LIMITS.md](docs/LIMITS.md) has the full list, with measurements.

## Licence

Apache-2.0
