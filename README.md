# Berth

One Stellar contract that gives every customer and every invoice its own deposit address.

A payer sends a plain token transfer from any wallet to a `W...` address. No memo to forget, no contract call, no
account to create per customer. The money lands in one contract, is credited to the right account or invoice, and
the contract's books can be checked against the ledger by anyone, without a key.

On top of that one mechanism it does what a payments product needs:

- **Several attesters must agree** before a deposit is credited, and the contract never credits more than it
  holds. One attester that lies gets nowhere. The demo shows it trying.
- **Anyone can audit the books** against the ledger, from a public web page or one command, with no key.
- **Subscriptions the payer limits.** The customer signs once: at most this much per period. The merchant charges
  without asking again, and the contract refuses anything above the limit.
- **Income that splits itself.** An account can pass a share of everything it earns to partners, or send it
  straight out to a wallet, in the transaction that credits it.
- **Exact invoices.** An overpayment or a late payment goes back to its sender by itself.
- **Signed notices to your server**, repeated until it answers.

Berth is for anyone who takes payments from many people on Stellar: exchanges and custodians that today rely on
memos, merchants and payment processors that issue invoices, marketplaces that share revenue, services that bill
every month, and programs or AI agents that pay for an API per call inside a budget.

It consists of a Soroban contract, a TypeScript SDK, an attester, an auditor and a notifier, a command line, a
browser app and a paid-API example. All of it runs on testnet today.

## Try it

You need Node 22.12 or newer. Rust is only needed to rebuild or test the contract.

```
git clone <this repository>
cd berth
npm install
```

**In a terminal, about two minutes:**

```
npm run demo
```

This creates six fresh keys, funds them from the testnet faucet, deploys a new Berth with two attesters, and runs
the whole product: a customer pays a deposit address with an ordinary transfer, both attesters report it, an
invoice is paid in two parts and settles with a fee, a mistaken extra payment is held apart and refunded, the
merchant starts sharing 20% of its income with a partner, an exact invoice returns an overpayment by itself, a
subscription is charged inside the customer's limit and refused above it, one attester lies and gets nowhere, the
merchant withdraws, and the books are audited against the ledger. Every step prints its transaction hash with an
explorer link.

**In a browser:**

```
npm run web
```

Open the address it prints (http://localhost:5173) and press "Start the sandbox". The page creates its own keys,
deploys its own copy of the contract in about half a minute, and lets you play merchant, customer, partner,
attester and operator. A list of eight things to try is on the right. Nothing is preconfigured and no secret is
needed: the keys are made in your browser and hold test XLM only.

The same app has two pages that need no sandbox and work for any Berth contract on testnet. Both only read the
public ledger:

- `#/pay/<W address>` is the page a payer gets: what is due, a QR code, a button for the Freighter wallet, live
  progress, and a receipt in which every payment is checked against the ledger.
- `#/audit/<contract id>` runs the audit in the visitor's browser and shows the verdict.

**By hand**, after either of the above or with any deployment:

```
npm run berth -- help
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
```

## On testnet

A reference deployment, created by `npm run demo` from the code in this repository:

| What                          | Value                                                              |
| ----------------------------- | ------------------------------------------------------------------ |
| Contract                      | `CDZ4T4RXJNKWPLEOUQUU2Z24QD6MG74NH2JVPVPQMF5N4DFVVKYECSJF`         |
| Code hash                     | `e2f9f08a4faf308795d96d2ed6a9c3809c36f06067391a45c38c4709c198649e` |
| Deployment                    | `0f30fd07a72a262ada249aa1c19df96e761c71c5637d2fee3c2c753cd567a99a` |
| Payment to a W address        | `8a7f9a0e932858e6b16e659d9e648911dee104ba664aafac8100c92a7823cc4a` |
| Refund from an invoice        | `5fdfa008d66290b0f62d5ca78ea1ad5a0ff71aa2b193152e1dba70cd8bf8f806` |
| Income rule set               | `d8758436f15168c6a6a385a355f98c0f4fb4e79b1e655e2b96d0e817daef18b7` |
| Subscription charge           | `0a27f86282899651fc536a7abddd56289305a5b9eab83b063aa6e587b5266b81` |
| Charge by the paid-API server | `351475019d7f389681d7d5be3cce90b35a12bf4b62330b2f4ca33ebf90f9c6b3` |
| Withdrawal                    | `8a7918610ff666e4c1f4e59fbac7ec91acefcf6b1809497b06a290db7dd2f426` |

Look at it without any key:

```
npm run build
BERTH_CONTRACT=CDZ4T4RXJNKWPLEOUQUU2Z24QD6MG74NH2JVPVPQMF5N4DFVVKYECSJF npm run berth -- info
BERTH_CONTRACT=CDZ4T4RXJNKWPLEOUQUU2Z24QD6MG74NH2JVPVPQMF5N4DFVVKYECSJF npm run berth -- audit
```

Two things to know. Testnet is reset from time to time, which removes every contract on it; `npm run demo` makes a
new deployment at any moment. And the public RPC keeps events for about seven days, so the deposit list and the
audit of an older deployment show only its last week.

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

Ids below 2^63 are accounts, ids from 2^63 up are invoices, and id 0 is the house account that collects fees and
payments that match nothing. Account ids run from 1 to 2^31 - 1. An invoice id holds its account's id and the
invoice's number within that account, so tools name it `account-number`: `2-5` is the fifth invoice of account 2.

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

A direct `deposit` involves none of this trust.

## What it can do

Accounts

- Open an account (anyone for themselves, or only the operator, as configured), hand it to a new owner
- A deposit address per account, payable by plain transfer from any wallet, exchange or contract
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

Deposits

- k-of-n attesters over identical claims, at most 20 attesters
- Replay protection per ledger event, kept forever
- Solvency cap on every credit
- Optional challenge window with permissionless finalize, operator reject and reinstate
- Direct deposits credited atomically
- Payments without an id, to an unknown id, or in the wrong token for an invoice go to the house account, where the
  operator can return them

Operations

- Pause and resume, two-step admin handover, upgrade
- Typed events for everything that changes
- Views for every piece of state

Tooling

- `@berth/sdk`: typed client, deposit address encoding, event scanning, local claim hashing
- `@berth/attester`: the service that reports deposits, the audit, and the notifier that posts signed notices to
  a server and repeats them with growing pauses until it answers
- `@berth/cli`: every function as a command, plus `demo`
- `@berth/web`: the browser sandbox, the public payment page and the public audit page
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

// The payer needs nothing from Berth. Any wallet's transfer does this:
await payToAddress({
  network: TESTNET,
  signer: customerKey,
  token: nativeToken(TESTNET),
  to: invoice.address,
  amount: toUnits('12.5'),
});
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

Telling your server, and checking that a notice is real:

```ts
import { Notifier, verifyNotice } from '@berth/attester';

await new Notifier({ rpcUrl, contractId, url: 'https://shop.example/hook', secret, store }).run(5000);

// In the receiving server:
const ok = await verifyNotice(secret, request.headers['berth-signature'], rawBody);
```

A notice carries the event's id in `berth-delivery`. A receiver that has seen that id before can ignore the
repeat, which makes delivery safe to retry.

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
packages/sdk        TypeScript client
packages/attester   attester service, audit and notifier
packages/cli        command line, with the built contract in wasm/
apps/web            browser sandbox, payment page, audit page (Vite, React)
docs/DESIGN.md      storage, errors, events, decisions
examples/paid-api   an API that charges per call, and a client with a budget
scripts             bindings generation, load test, browser walkthrough
```

## Tests

```
cargo test          67 contract tests, including a randomised solvency invariant
npm test            61 tests of the SDK, the attester, the audit, the notifier and the command line
npm run demo        the whole flow against testnet
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the browser sandbox driven by Playwright (see the script for setup)
```

`cargo test -- --ignored` runs the randomised invariant from forty more starting points, 28,000 steps in all. It
takes about six minutes.

To rebuild the contract and regenerate the client from it, install the Stellar CLI and run `npm run bindings`.

### Under load

`npm run load` deploys a fresh contract on testnet with three attesters of which two must agree, and then leans on
it: four merchants open accounts and create twenty invoices at the same time, some of them exact; one account
shares a quarter of its income and another forwards everything to a wallet; twelve wallets pay in the same
ledgers for six rounds (to accounts, to invoices, to ids that do not exist, in amounts down to one stroop); three
attesters report every deposit while racing each other; merchants move and withdraw money while that is going on;
and four merchants race to charge one payer whose limit lets only some of them through. At the end every deposit
must be credited exactly once and exactly as paid, the audit must pass, the refused charges must be exactly the
ones over the limit, and balances plus escrow must equal what the contract owes and holds. The last run: 72
deposits, 72 credited, 6 overpayments returned, 7 amounts forwarded, 8 shares credited, 4 charges refused at the
limit, nothing lost or doubled, books equal to the stroop. A heavier run,
`LOAD_PAYERS=24 LOAD_WAVES=8 npm run load`, put 240 deposits through with the same result; reporting them took the
attesters about twenty minutes, which is the throughput limit described below.

The first runs of this test found two faults, both fixed. Accounts and invoices were numbered by one counter each,
so two merchants creating an invoice in the same ledger collided and one transaction failed; now every account
numbers its own invoices. And the SDK did not recognise a transaction that passed simulation but failed on the
ledger; now it simulates and sends it again.

## Limits

- Not audited. Do not put real money in it.
- Throughput. An attester sends one transaction per deposit and the network takes one transaction per key per
  ledger, so one attester reports about twelve deposits a minute; under a burst, credits arrive late but arrive.
  Accounts are numbered by a single counter, so only one account opens per ledger and others are retried. Each
  account creates one invoice per ledger; a merchant who needs more spreads them over several accounts.
- An attested credit is only as timely as the attesters. The contract cannot be made to see a plain transfer;
  that is a property of the protocol, not of this code.
- The attester and the audit read events from an RPC that keeps about seven days. An attester must not be offline
  longer than that, or it needs an archive source of events. The audit of older history has the same limit.
- Amounts in the command line and the demo assume 7 decimals, which every Stellar asset has. The contract itself
  makes no assumption.
- Fee-on-transfer tokens work for direct deposits (the contract credits what it received) but an attested claim
  states the amount in the event, so the solvency cap, not the claim, is what protects the books there.

- The fee is taken when an invoice settles, when its escrow is swept, and on each subscription charge. A merchant who cancels an invoice and refunds
  the escrow to an address of their own pays none, and a fee smaller than one unit rounds down to zero. The fee is
  a default for cooperating merchants, not something the contract can force.
- An allowance lets the spender move the amount to any account, including their own, and withdraw it from there.
- An exact invoice returns extra money to the address the transfer came from. If the payer used an exchange or
  another custodian, that address is the custodian's, not the payer's, and getting it back from there is between
  them. For such payers a merchant should use an ordinary invoice and refund by hand.
- A subscription charges the payer's balance inside the contract. It cannot reach into a wallet, so a payer who
  wants to be charged keeps the account funded.
- Periods are measured with the ledger's clock, which closes a ledger about every five seconds.
- The notifier delivers each notice at least once and gives up after thirty tries, about a day. A receiver must
  treat a repeated `berth-delivery` id as already handled.
- No request to the RPC waits longer than thirty seconds. A read is asked again; a write whose answer never came
  is reported and not sent again, because it may have been applied.
- The wallet button on the payment page uses `@stellar/freighter-api`. It was tried with the real extension, which
  is now called Varial, on testnet: transaction
  `9372eefb210e3ade621d6e873e48f0b37811683a9aec73942cd3af89104481c7`. The package is marked as superseded by
  `@stellar/varial-sdk`; it still receives fixes and works, and moving to the new one is left for later. Before
  asking for a signature the wallet once showed a warning about the fee that did not apply; the payment went
  through.
- This version must be deployed fresh. Stored accounts gained a field since earlier versions, so upgrading an
  older deployment in place is not supported.
- The contract and the code around it were reviewed three times by independent passes that tried to break them.
  The third found only faults outside the contract (see docs/DESIGN.md). The second pass found that a payment made into an invoice through `deposit` would have been reported to
  the attesters a second time (the solvency cap would have refused the credit, but it should never have been
  asked for), that the notifier could stall on an old cursor, and that an allowance came back to life if an
  account returned to an earlier owner. All of it is fixed and covered by tests; what remains is listed here.
  That is not an audit.

## How this was built

This project was built during the hackathon with an AI coding assistant (Claude). The design, code, tests and this
text were produced that way, and everything stated here was checked by running it on testnet.

## Licence

Apache-2.0
