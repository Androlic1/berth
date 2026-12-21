# Berth

Payments for a business on Stellar, in one contract: an address of its own for every customer and every invoice,
and subscriptions that bill themselves inside a limit the customer signed.

![The Berth sandbox: an invoice with a deposit address of its own, on Stellar testnet](docs/img/sandbox.webp)

## Who it is for

A shop or a service that wants to be paid in XLM or a stablecoin on Stellar. Before it can take its first
payment it has four jobs to do, and each of them is usually done with a server that everybody has to trust.

| The job                                   | How it is usually done                                                             | With Berth                                                                                                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Know which customer or order a payment is | One shared address and a memo the payer must not forget; a server matches them     | Every customer and every invoice has an address of its own. The id is inside the address, so a plain transfer from any wallet or exchange is enough                        |
| Credit the payment                        | The merchant's server watches the chain and keeps the books                        | Several attesters must agree and can never credit more than the contract holds. Or nobody is involved at all: a drop address is credited by the contract itself            |
| Charge a plan every month                 | The customer signs every time, or the merchant is given a key or an open allowance | The customer signs one limit: at most this much per period. A biller charges each period exactly once and keeps no database; the contract refuses anything above the limit |
| Show that the books are right             | The operator says so                                                               | Anyone audits them against the ledger, from a web page or with one command, with no key                                                                                    |

An example. A service sells a plan for 5 USDC a month. It sends its customer one link. The customer opens it,
connects a wallet and signs "at most 5 USDC every 30 days". From then on `berth bill run` charges the plan once
per period and tells the service's server `billing.paid`, or `billing.past_due` when the account is short. The
customer has a page of their own that shows what was charged, ends the subscription and takes their money out.

The same contract serves an exchange or a custodian that wants a deposit address per customer instead of a memo,
a marketplace that shares income with partners in the transaction that credits it, and an API that is paid per
call inside a budget.

## Try it

Three ways, from the quickest. None needs a key, an account or a secret: every demo makes its own keys and funds
them from the testnet faucet.

**1. Check this README against the network, half a minute.** You need Node 22.12 or newer.

```
git clone <this repository>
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

This makes six keys of its own (a later run uses them again), deploys a new Berth with two attesters, and runs everything once: a customer pays a
deposit address with an ordinary transfer, both attesters report it, an invoice is paid in two parts and settles
with a fee, a mistaken extra payment is held apart and refunded, the merchant starts sharing 20% of its income
with a partner, an exact invoice returns an overpayment by itself, a subscription is charged inside the
customer's limit and refused above it, a plan is billed once per period by a biller that is run four times, an
invoice is paid through its drop address and collected by a bystander with no attester involved, one attester
lies and gets nowhere, the merchant withdraws, and the books are audited against the ledger. Every step prints
its transaction hash with an explorer link. The audit at its end prints `OK: nothing contradicts the ledger`, and
`npm run berth -- verify .berth/record.json` then checks that run the same way `npm run verify` checks the
reference deployment.

**3. In a browser.**

```
npm run web
```

Open the address it prints (http://localhost:5173). Two things to do there:

- **Buy something in the demo shop.** Three products, a button, and about half a minute while the page makes
  its own keys and deploys its own copy of the contract. Every order is an exact invoice with an address of its
  own; "Pay from the demo wallet" sends a plain transfer to the order's drop address and the contract credits it
  with no attester; the page hands over the download when the ledger says the order is paid. The same order can
  be paid from Freighter, xBull or Albedo, or by scanning a QR code.
- **Start the sandbox** and play merchant, customer, partner, attester and operator. A list of things to try is
  on the right. Under Subscriptions the merchant sets a plan and runs the biller, and the panel gives the link a
  customer with a wallet of their own would open.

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
needs no server and no key of its own. For GitHub Pages the repository carries a workflow, `pages`, that builds
and publishes it when started by hand, once Pages is switched on with "GitHub Actions" as its source.

A three-minute walk through the shop, a subscription from link to charge to its end, a lying attester
and the audit, recorded from the app running on testnet, is in [docs/demo.mp4](docs/demo.mp4).

**By hand**, after the demo or with any deployment:

```
npm run berth -- help
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
```

## What is finished, and how to confirm it

Everything in this table runs on testnet today. The middle column is the command that shows it.

| What                                                                                        | Confirm it with                                                 | Takes      |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------- |
| The contract on testnet is the code in this repository, and the transactions below happened | `npm run verify`                                                | 30 seconds |
| The whole flow works on a fresh deployment, from the first key to the audit                 | `npm run demo`                                                  | 4 minutes  |
| The contract's rules, among them that the books always balance                              | `cargo test`                                                    | 1 minute   |
| The SDK, the attester, the audit, the notifier, the biller and the command line             | `npm test`                                                      | 1 minute   |
| A period is charged once, even by six billers at the same instant; short accounts, notices  | `npm run billing:test`                                          | 5 minutes  |
| Nothing is lost or doubled when many pay, report and collect at once                        | `npm run load`                                                  | 10 minutes |
| A shop that is paid by `W...` and by drop address and confirms orders by signed notice      | `node examples/shop/e2e.mjs`                                    | 2 minutes  |
| The browser app: sandbox, shop, a subscribe link, the account page, billing                 | `npm run web:e2e` (needs Playwright, see `scripts/web-lib.mjs`) | 30 minutes |

Not finished, and not claimed: the contract has not been audited and is not on mainnet; attesters are a program
anyone can run, not a network that exists today; on the subscribe and account pages only one wallet (Albedo) has
been tried. [docs/LIMITS.md](docs/LIMITS.md) lists every limit that is known.

## On testnet

A reference deployment, created by `npm run demo` from the code in this repository. Every transaction is a link
to the explorer:

<!-- reference:start -->

| What                           | Value                                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract                       | [`CA4E3SYZLV42JDMHJNUFJDWC7KPUEAJA5HIUM6ZOJJSTVQQTMUACI7PS`](https://stellar.expert/explorer/testnet/contract/CA4E3SYZLV42JDMHJNUFJDWC7KPUEAJA5HIUM6ZOJJSTVQQTMUACI7PS)           |
| Code hash                      | `5bd365b0574112743e625642927afc934a87758d4cb77398fcdef8809c7e4a6a`                                                                                                                |
| Code hash of a drop            | `38b3ffc7d9364e9c2874f56ee33b83ee3c42794e9967d75c821a1c733e22f1bc`                                                                                                                |
| Deployment                     | [`e6420bc32f75f8f34c446d47bf0b867c70c79f636ba3de31d3a153786dd1fbc9`](https://stellar.expert/explorer/testnet/tx/e6420bc32f75f8f34c446d47bf0b867c70c79f636ba3de31d3a153786dd1fbc9) |
| Payment to a W address         | [`fa97e93d0382e00a872154796ea76baa309d9807f3f5bb70ccaa526e38d0fecb`](https://stellar.expert/explorer/testnet/tx/fa97e93d0382e00a872154796ea76baa309d9807f3f5bb70ccaa526e38d0fecb) |
| Refund from an invoice         | [`a487b811aee0b9b494ec5bb257d6f38e8230b310bdc9d8a3eb9687551db61b56`](https://stellar.expert/explorer/testnet/tx/a487b811aee0b9b494ec5bb257d6f38e8230b310bdc9d8a3eb9687551db61b56) |
| Income rule set                | [`ac6a504f885ac072d03922366e9890a1a60aa9b0fc0e71401c956649c439bf23`](https://stellar.expert/explorer/testnet/tx/ac6a504f885ac072d03922366e9890a1a60aa9b0fc0e71401c956649c439bf23) |
| Subscription charge            | [`a753a45819607b97b7111bf40144b6de369ac251b13e79fd4fa8d57f083179b0`](https://stellar.expert/explorer/testnet/tx/a753a45819607b97b7111bf40144b6de369ac251b13e79fd4fa8d57f083179b0) |
| Billing, first period          | [`333e5eed087db87d95c42de84ea4c4e37b74afd3466d025fe06d3cc8299e7ef1`](https://stellar.expert/explorer/testnet/tx/333e5eed087db87d95c42de84ea4c4e37b74afd3466d025fe06d3cc8299e7ef1) |
| Billing, next period           | [`a0ec55bedc49c89c5edb80c4b036d8c3844f12f7ebd2b4b7f96748e4f7d3a671`](https://stellar.expert/explorer/testnet/tx/a0ec55bedc49c89c5edb80c4b036d8c3844f12f7ebd2b4b7f96748e4f7d3a671) |
| Payment to a drop address      | [`e46de5a8d46059be1b13e9ab750d78afc9011ed333d48891c5d3074b5b4c5217`](https://stellar.expert/explorer/testnet/tx/e46de5a8d46059be1b13e9ab750d78afc9011ed333d48891c5d3074b5b4c5217) |
| Its collection by a bystander  | [`50aba93eb7b7b4f758cf5d12d32b5957a44604104430b1700df18b5f9748490d`](https://stellar.expert/explorer/testnet/tx/50aba93eb7b7b4f758cf5d12d32b5957a44604104430b1700df18b5f9748490d) |
| Withdrawal                     | [`e50782372ed41cd9294f06a101db16d51caf1633240c9cdbe65136d7836a49b1`](https://stellar.expert/explorer/testnet/tx/e50782372ed41cd9294f06a101db16d51caf1633240c9cdbe65136d7836a49b1) |
| The guardian key is set        | [`497ae962ba218950cce9ed2b052b0a17eea968e96df0795ccd2d0c9c438b013a`](https://stellar.expert/explorer/testnet/tx/497ae962ba218950cce9ed2b052b0a17eea968e96df0795ccd2d0c9c438b013a) |
| The guardian starts a recovery | [`22fa315b21875bea3b110c53ecead63014ac7314a8715a8fb30e992061805f47`](https://stellar.expert/explorer/testnet/tx/22fa315b21875bea3b110c53ecead63014ac7314a8715a8fb30e992061805f47) |
| The recovery is finished       | [`bbe2e9794c714d30738f62b0e202ce0a23ff3731a5c4415f49aa41795daaf5e2`](https://stellar.expert/explorer/testnet/tx/bbe2e9794c714d30738f62b0e202ce0a23ff3731a5c4415f49aa41795daaf5e2) |

<!-- reference:end -->

`npm run verify` checks all of it against the network, with no key: the code hashes, every transaction, what the
demo left behind and that the contract holds what it owes. The list it checks is
`packages/cli/reference.json`. To look by hand:

```
npm run build
BERTH_CONTRACT=CA4E3SYZLV42JDMHJNUFJDWC7KPUEAJA5HIUM6ZOJJSTVQQTMUACI7PS npm run berth -- info
BERTH_CONTRACT=CA4E3SYZLV42JDMHJNUFJDWC7KPUEAJA5HIUM6ZOJJSTVQQTMUACI7PS npm run berth -- audit
```

The code on the ledger is the code in this repository. `berth deploy` uploads the built contract kept in
`packages/cli/wasm`, and its hash is the one in the table:

```
sha256sum packages/cli/wasm/berth.wasm packages/cli/wasm/berth_drop.wasm
stellar contract fetch --id CA4E3SYZLV42JDMHJNUFJDWC7KPUEAJA5HIUM6ZOJJSTVQQTMUACI7PS --network testnet --out-file onchain.wasm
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

The page shows the plan and the exact terms, and the customer's wallet (Freighter, xBull or Albedo) signs up to
three calls: open an account in the contract, put money in it, and agree to "at most 5 USDC every 30 days". The
page sends nothing the customer did not sign and holds no key. Afterwards `#/account/<the customer's W address>`
is the customer's own page: balances, every subscription with what was charged and when, a button that ends
one, and a way to take the money out.

![The customer's own page: balances, a subscription with what was charged, ending it, taking money out](docs/img/account.webp)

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
those functions, though an upgrade could change any rule, as with every upgradeable contract.

A direct `deposit` involves none of this trust, and neither does a payment to a drop address.

| How money comes in              | Works from                                | Trusted for the credit                                                 | Extra transaction      |
| ------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------- | ---------------------- |
| Plain transfer to `W...`        | every wallet that pays a muxed address    | k of n attesters, for which id is credited; nobody for how much exists | the attesters' reports |
| Plain transfer to a drop `C...` | every wallet that pays a contract address | nobody                                                                 | `collect`, by anyone   |
| `deposit` call                  | wallets that sign contract calls          | nobody                                                                 | none                   |

**Proof of reserves is always on.** What the contract owes in a token is one public number, `liabilities`; what it
holds is the token's own record of its balance. No function can raise the first above the second, and
`berth info`, `berth audit` and the audit page show both for any deployment, to anyone.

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
const signed = await wallet.signTransaction(xdr); // Freighter, xBull, Albedo...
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
cargo test          77 contract tests, including a randomised solvency invariant
npm test            209 tests of the SDK, the attester, the audit, the notifier, the biller, the command line and plan links
npm run demo        the whole flow against testnet
npm run verify      what this README says about the reference deployment, against the network
npm run billing:test  billing against testnet: the race for a period, short accounts, notices; five minutes
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the sandbox, the shop, a subscribe link and billing, driven in a browser by Playwright;
                    about half an hour (scripts/web-lib.mjs says what to install first)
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

## Limits

The contract has not been audited and is not deployed on mainnet. Attesters at the threshold can misdirect a
deposit that is not credited yet (never create money), which is why drop addresses and direct deposits exist.
The public RPC keeps a week of events, and the audit can only check what it can still read. A biller charges
about twelve subscriptions a minute per key. The subscribe and account pages were tried with one wallet, Albedo.
The demo shop keeps the merchant's test key in the browser, which a real shop would never do;
`examples/shop` shows the same shop with a server.

[docs/LIMITS.md](docs/LIMITS.md) has the full list, with measurements.

## Licence

Apache-2.0
