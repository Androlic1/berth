# Berth

One Stellar contract that gives every customer and every invoice its own deposit address.

A payer sends a plain token transfer from any wallet to a `W...` address. No memo to forget, no contract call, no
account to create per customer. The money lands in one contract, is credited to the right account or invoice, and
the contract's books can be checked against the ledger by anyone, without a key.

Berth is for anyone who takes payments from many people on Stellar: exchanges and custodians that today rely on
memos, merchants and payment processors that issue invoices, marketplaces, and agents that need a fresh address
per job.

It consists of a Soroban contract, a TypeScript SDK, an attester service, a command line and a browser demo. All of
it runs on testnet today.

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

This creates five fresh keys, funds them from the testnet faucet, deploys a new Berth with two attesters, and runs
the whole product: a customer pays a deposit address with an ordinary transfer, both attesters report it, an
invoice is paid in two parts and settles with a fee, a mistaken extra payment is held apart and refunded, one
attester lies and gets nowhere, the merchant withdraws, and the books are audited against the ledger. Every step
prints its transaction hash with an explorer link.

**In a browser:**

```
npm run web
```

Open the address it prints (http://localhost:5173) and press "Start the sandbox". The page creates its own keys,
deploys its own copy of the contract in about twenty seconds, and lets you play merchant, customer, attester and
operator. A list of six things to try is on the right. Nothing is preconfigured and no secret is needed: the keys
are made in your browser and hold test XLM only.

**By hand**, after either of the above or with any deployment:

```
npm run berth -- help
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
```

## On testnet

A reference deployment, created by `npm run demo` from the code in this repository:

| What                   | Value                                                              |
| ---------------------- | ------------------------------------------------------------------ |
| Contract               | `CCFIL6TNXM7KFA6TT4LZNQTE3L7XFZVSYPFSIZV4FNRBOBFNJ2S5IFDZ`         |
| Code hash              | `6422ae44100dde75bb1b2bda34bf430014478ca41c819befde893e703d703dd7` |
| Deployment             | `0506429a8aa557b565f075efb7d2f6b10e312e8d43c5c4357769f6bba0186e72` |
| Payment to a W address | `6c5b9d65e16eb66df3d11105c4c5e6251abd2657026619dd4b4e10783450aad0` |
| Refund from an invoice | `e955653931d80148542fd09388369c827d0c52b83e2152a76900f9bdd3364699` |
| Withdrawal             | `dfe0c852c4b262cb3a409ef32f0a51c25591ea12a1e840b3e96d9e04eef550ee` |

Look at it without any key:

```
npm run build
BERTH_CONTRACT=CCFIL6TNXM7KFA6TT4LZNQTE3L7XFZVSYPFSIZV4FNRBOBFNJ2S5IFDZ npm run berth -- info
BERTH_CONTRACT=CCFIL6TNXM7KFA6TT4LZNQTE3L7XFZVSYPFSIZV4FNRBOBFNJ2S5IFDZ npm run berth -- audit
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
- Allowances with an expiry, for a service that spends on an owner's behalf; they end when the account changes owner

Invoices

- An invoice with its own address, an amount, an optional expiry and a note
- Part payments accumulate; the invoice settles when the amount is reached
- A fee in basis points (at most 5%) on settlement, credited to a fee account
- Overpayments and payments after settlement, expiry or cancellation are held apart; the merchant refunds them to
  any address or keeps them
- Cancel an open invoice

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
- `@berth/attester`: the service that reports deposits, and the audit
- `@berth/cli`: every function as a command, plus `demo`
- `@berth/web`: the browser sandbox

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
packages/attester   attester service and audit
packages/cli        command line, with the built contract in wasm/
apps/web            browser sandbox (Vite, React)
docs/DESIGN.md      storage, errors, events, decisions
scripts             bindings generation, browser walkthrough
```

## Tests

```
cargo test          48 contract tests, including a randomised solvency invariant
npm test            45 tests of the SDK, the attester, the audit and the command line
npm run demo        the whole flow against testnet
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the browser sandbox driven by Playwright (see the script for setup)
```

`cargo test -- --ignored` runs the randomised invariant from forty more starting points, 28,000 steps in all. It
takes about six minutes.

To rebuild the contract and regenerate the client from it, install the Stellar CLI and run `npm run bindings`.

### Under load

`npm run load` deploys a fresh contract on testnet with three attesters of which two must agree, and then leans on
it: four merchants open accounts and create twenty invoices at the same time, twelve wallets pay in the same
ledgers for six rounds (to accounts, to invoices, to ids that do not exist, in amounts down to one stroop), three
attesters report every deposit while racing each other, and merchants move and withdraw money while that is going
on. At the end every deposit must be credited exactly once and exactly as paid, the audit must pass, and balances
plus escrow must equal what the contract owes and holds. The last run: 78 deposits, 78 credited, nothing lost or
doubled, books equal to the stroop. A heavier run, `LOAD_PAYERS=24 LOAD_WAVES=8 npm run load`, put 246 deposits
through with the same result; reporting them took the attesters about twenty minutes, which is the throughput
limit described below.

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

- The fee is taken when an invoice settles or its escrow is swept. A merchant who cancels an invoice and refunds
  the escrow to an address of their own pays none, and a fee smaller than one unit rounds down to zero. The fee is
  a default for cooperating merchants, not something the contract can force.
- An allowance lets the spender move the amount to any account, including their own, and withdraw it from there.
- The contract was reviewed once by a second, independent pass that tried to break it; what it found is fixed or
  listed here. That is not an audit.

## How this was built

This project was built during the hackathon with an AI coding assistant (Claude). The design, code, tests and this
text were produced that way, and everything stated here was checked by running it on testnet.

## Licence

Apache-2.0
