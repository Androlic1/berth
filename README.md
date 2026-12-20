# Berth

One Stellar contract that gives every customer and every invoice its own deposit address.

![The Berth sandbox: an invoice with a deposit address of its own, on Stellar testnet](docs/img/sandbox.webp)

A 105-second walk through it, recorded from the app running on testnet: [docs/demo.mp4](docs/demo.mp4). Twenty
seconds of it, an invoice being created and paid:

![An invoice is created, paid with a plain transfer and settled](docs/img/paying.webp)

A payer sends one plain token transfer to a `W...` address. No memo to forget, no contract call, no
account to create per customer. The money lands in one contract, is credited to the right account or invoice, and
the contract's books can be checked against the ledger by anyone, without a key.

Berth is for anyone who takes payments from many people on Stellar: exchanges and custodians that today rely on
memos, shops and payment processors that issue invoices, marketplaces that share revenue, services that bill
every month, and programs or AI agents that pay for an API per call inside a budget.

On top of that one mechanism it does what a payments product needs:

- **Two kinds of address for every id.** A `W...` address takes a plain transfer from any wallet or exchange that can send to
  a muxed address, and is confirmed by attesters. A drop address is an ordinary contract address of its own: what
  is sent there is credited by the contract itself, exactly as much as arrived, with no attester and nobody to
  trust. It also serves a wallet that cannot read a `W...` address yet.
- **Several attesters must agree** before a deposit to a `W...` address is credited, and the contract never
  credits more than it holds. One attester that lies gets nowhere. The demo shows it trying.
- **Anyone can audit the books** against the ledger, from a public web page or one command, with no key.
- **Subscriptions the payer limits.** The customer signs once: at most this much per period. The merchant charges
  without asking again, and the contract refuses anything above the limit.
- **Income that splits itself.** An account can pass a share of everything it earns to partners, or send it
  straight out to a wallet, in the transaction that credits it.
- **Exact invoices.** An overpayment or a late payment goes back to its sender by itself.
- **Any Stellar asset.** XLM, a stablecoin, anything with a token contract; balances and books are kept per token.
- **Signed notices to your server**, repeated until it answers.

It consists of a Soroban contract, a TypeScript SDK, an attester, an auditor and a notifier, a command line, a
browser app, a web shop with an embeddable pay button and a paid-API example. All of it runs on testnet today.

## Try it

You need Node 22.12 or newer. Rust is only needed to rebuild or test the contract.

```
git clone <this repository>
cd berth
npm install
```

**In a terminal, about three minutes:**

```
npm run demo
```

This creates six fresh keys, funds them from the testnet faucet, deploys a new Berth with two attesters, and runs
the whole product: a customer pays a deposit address with an ordinary transfer, both attesters report it, an
invoice is paid in two parts and settles with a fee, a mistaken extra payment is held apart and refunded, the
merchant starts sharing 20% of its income with a partner, an exact invoice returns an overpayment by itself, a
subscription is charged inside the customer's limit and refused above it, an invoice is paid through its drop
address and collected by a bystander with no attester involved, one attester lies and gets nowhere, the merchant
withdraws, and the books are audited against the ledger. Every step prints its transaction hash with an
explorer link.

**In a browser:**

```
npm run web
```

Open the address it prints (http://localhost:5173) and press "Start the sandbox". The page creates its own keys,
deploys its own copy of the contract in about half a minute, issues a test USDC of its own, and lets you play
merchant, customer, partner, attester and operator. A list of ten things to try is on the right. Nothing is
preconfigured and no secret is needed: the keys are made in your browser and hold test assets only.

The same app has two pages that need no sandbox and work for any Berth contract on testnet. Both only read the
public ledger:

- `#/pay/<W address>` is the page a payer gets: what is due, a QR code for the `W...` address or the drop
  address, a choice of wallets to pay with (Freighter, xBull, Albedo), live progress, and a receipt in which
  every payment is checked against the ledger.
- `#/audit/<contract id>` runs the audit in the visitor's browser and shows the verdict.

| The page a payer gets                                                  | The audit anyone can run                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Payment page with the drop address of an invoice](docs/img/pay.webp) | ![Public audit page with its verdict](docs/img/audit.webp) |

The app is a static site: `npm run web:build` writes it to `apps/web/dist`, and any static host serves it. It
needs no server and no key of its own. For GitHub Pages the repository carries a workflow, `pages`, that builds
and publishes it when started by hand, once Pages is switched on with "GitHub Actions" as its source.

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
| Contract                      | `CCPJVWXHHPVX2TBVUR7VXDPQY3VPEVWNL6T3FCC6SKLPZRQ33RYMMDXY`         |
| Code hash                     | `4e475c8f11e40625b7de96fed6db5e2b7f2d31c89f59c9d9dd61952fe66b87d8` |
| Code hash of a drop           | `38b3ffc7d9364e9c2874f56ee33b83ee3c42794e9967d75c821a1c733e22f1bc` |
| Deployment                    | `5410f5995ccb3aea1d7184d4020f990687d22c65023d3a3f0260f02d4528d013` |
| Payment to a W address        | `ac410b736daffbe4d49f28f3c7eee373486adaadfc5165e280f84b5a50c66356` |
| Payment to a drop address     | `f27879ced8fdcb32b914194d5235795e43aab0e1711a7d49714fbc2a9e105ddb` |
| Its collection by a bystander | `3c631dd126508aad5aab772670dbf4adae47e30ed5260e7a6c8c58f7a4f3282f` |
| Refund from an invoice        | `084da7b055515164d2d942aa0969c8bbdbb0cd86f3c16cd920f9067833f6addf` |
| Income rule set               | `60330b73f5067441dbe0f4ba7daf9b865914f32beded3c16d01ac732151c99e7` |
| Subscription charge           | `67781be7500bf7e91d541474833879fafee19f814cc75b6d06c3a0d87a9762b7` |
| Charge by the paid-API server | `c0d80200e6a67b9e2efe0ea7284f46e8fc54119ef612ed602ab8c305a1c3a2e4` |
| Withdrawal                    | `f920712fe96cc207763721ad8a3e82f2464aa362ec6a02a3150a719921091315` |

Look at it without any key:

```
npm run build
BERTH_CONTRACT=CCPJVWXHHPVX2TBVUR7VXDPQY3VPEVWNL6T3FCC6SKLPZRQ33RYMMDXY npm run berth -- info
BERTH_CONTRACT=CCPJVWXHHPVX2TBVUR7VXDPQY3VPEVWNL6T3FCC6SKLPZRQ33RYMMDXY npm run berth -- audit
```

The code on the ledger is the code in this repository. `berth deploy` uploads the built contract kept in
`packages/cli/wasm`, and its hash is the one in the table:

```
sha256sum packages/cli/wasm/berth.wasm packages/cli/wasm/berth_drop.wasm
stellar contract fetch --id CCPJVWXHHPVX2TBVUR7VXDPQY3VPEVWNL6T3FCC6SKLPZRQ33RYMMDXY --network testnet --out-file onchain.wasm
sha256sum onchain.wasm
```

`npm run bindings` rebuilds both files from the Rust sources.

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

- `@berth/sdk`: typed client, deposit address encoding, event scanning, local claim hashing
- `@berth/attester`: the service that reports deposits, the audit, and the notifier that posts signed notices to
  a server and repeats them with growing pauses until it answers
- `@berth/cli`: every function as a command, plus `demo`
- `@berth/web`: the browser sandbox, the public payment page and the public audit page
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
contracts/drop      the fifty-line contract behind every drop address
packages/sdk        TypeScript client
packages/attester   attester service, audit and notifier
packages/cli        command line, with the built contract in wasm/
apps/web            browser sandbox, payment page, audit page (Vite, React)
docs/DESIGN.md      storage, errors, events, decisions
examples/shop       a web shop, its pay button, and an end-to-end test
examples/paid-api   an API that charges per call, and a client with a budget
scripts             bindings generation, load test, browser walkthrough
```

## Tests

```
cargo test          77 contract tests, including a randomised solvency invariant
npm test            114 tests of the SDK, the attester, the audit, the notifier and the command line
npm run demo        the whole flow against testnet
npm run load        a load test against testnet, about ten minutes (see below)
npm run web:e2e     the browser sandbox driven by Playwright (see the script for setup)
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

- Not audited. Do not put real money in it.
- Throughput. An attester sends one transaction per deposit and the network takes one transaction per key per
  ledger, so one attester reports about twelve deposits a minute; under a burst, credits arrive late but arrive.
  Accounts are numbered by a single counter, so only one account opens per ledger and others are retried. Each
  account creates one invoice per ledger; a merchant who needs more spreads them over several accounts.
- An attested credit is only as timely as the attesters. The contract cannot be made to see a plain transfer;
  that is a property of the protocol, not of this code. A drop address does not depend on attesters at all.
- A drop address needs a wallet that can send to a contract (`C...`) address, and a second transaction to
  collect. The contract does not learn the sender, so an exact invoice paid through its drop cannot return an
  overpayment by itself; the extra waits in the invoice for the merchant to refund. A payment counts when it is
  collected, not when it was sent: collected after the invoice closed, it is held as a late payment for the
  merchant to refund or accept. Money at the drop of an id that names nothing goes to the house account, as it
  does for a `W...` address.
- The attester and the audit read events from an RPC that keeps about seven days. An attester must not be offline
  longer than that, or it needs an archive source of events. The audit of older history has the same limit, and
  so does the check of what is left to pay on an invoice: a payment to its `W...` address that has stayed
  uncredited for longer than the RPC keeps events is no longer seen as on its way. Attesters credit a payment
  within a few ledgers, so that takes attesters that were down for a week.
- The audit reads what the contract holds and what it owes in two requests, and sets them side by side only
  when both were answered from the same ledger; otherwise it reads both again. A withdrawal that lands between
  the two would otherwise make a solvent contract look short for one run. If the two cannot be read from one
  ledger after several tries, the audit says exactly that instead of reporting a shortfall.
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
- No request to the RPC waits longer than thirty seconds. A read is asked again. A write is one signed
  transaction, and once it is signed the SDK follows that transaction to its end: a read of its status that
  fails is made again and does not fail the call, so the caller is not led to make the call twice. A send
  that gets no answer may have arrived all the same, so the same signed transaction is handed over again,
  which cannot apply it twice, and then looked for by its hash. On testnet, calls and payments whose status
  reads failed, whose answer to the send was thrown away, or whose first send never arrived each ended as
  one transaction on the ledger with its result returned. A call ends with `OutcomeUnknownError`, which
  carries the hash to look up, only when the server answers nothing at all for thirty seconds after an
  unanswered send, or nothing can be read until two minutes after the transaction ran out; a payment then
  says that it may have gone through. A new transaction is made only when the first is known not to have
  been applied: the network did not take it (too busy, or it refused it), or it was taken into a
  queue and then pushed aside by another transaction of the same key. The second case is proven from the
  ledger: the key's sequence number has moved past the transaction's while no ledger holds the transaction.
  Measured on testnet with two programs using one key at the same moment, the one that lost used to wait five
  minutes for its transaction; now it is done in under half a minute. Two programs that make the very same call with one key
  at the same moment would build one and the same transaction, applied once and reported to both as theirs. So
  the SDK marks every call it signs with a random valid-from time in the past (the network takes no memo on a
  contract call), which makes them two transactions: five such pairs on testnet gave ten invoices. A plain
  payment (`berth pay`, the payment page) is not marked: two identical payments from one account in the same
  moment are one transaction and the money moves once. A key per program is still the better setup.
- Wallets on the payment page. The page builds the transaction and the wallet only signs it, so what a wallet
  can pay depends on what it can read. Tried on testnet on 19 December 2026:
  - Freighter (the extension, now called Varial) pays a `W...` address: transaction
    `9372eefb210e3ade621d6e873e48f0b37811683a9aec73942cd3af89104481c7`. Its package, `@stellar/freighter-api`, is
    marked as superseded by `@stellar/varial-sdk`; it still receives fixes and works, and moving is left for
    later. Before asking for a signature the wallet once showed a warning about the fee that did not apply.
    That payment was made before the page offered a choice of wallets; Freighter was not tried again since.
  - Albedo 1.3.0 pays a `W...` address (`1b8d9a59e66cc6b41ee1085cf78dd84cb7512631ec753848196147a604d0aa68`) and
    a drop address, and collects (`fa60f4635d15b395d437282ef0a8953c6fb23972aaeba2535bda2f01c23ceafb`,
    `0a82745b94ac58dda8aa548d1ff98003f5181381d65020c2bf1dbc27f07d065f`). In its own preview it shows a `W...`
    address as "unsupported address"; it signs the transfer all the same.
  - xBull's web wallet 1.40.0 cannot read a `W...` address: its transaction decoder is older than Protocol 30
    and stops at the new address type. It pays a drop address, which is an ordinary contract address, and
    collects (`f6ea15e52f9025d481254932b69bc646139f70805b7dfc378ea2122444481c5c`,
    `692c4df87a2d17e252eb1262027cb32c8b5961ef839a06eaec0cca37b549e148`). The page moves xBull to the drop
    address by itself and says why. That is one more use of a drop address: it works with a wallet that has not
    caught up with muxed contract addresses.
  - Albedo and xBull sign in a window of their own, which a browser opens only straight after a click. So with
    them the payer collects a drop payment with a second click. A blocked window is reported as such, and so
    is a window closed without an answer; the buttons return in both cases. The xBull extension and other
    wallets were not tried.
- One invoice open in several places. The payment page locks its buttons while a payment of the invoice is on
  its way. Tabs of one browser take turns: the paying tab holds a lock of the browser for as long as the wallet
  takes to answer, and a second tab waits. What is due is read from the ledger again before anything is sent,
  after the wallet has signed too (`Berth.due` in the SDK). Money waiting at the invoice's drop address counts
  as paid, and so does a payment to its `W...` address that is on the ledger and not credited yet. Those are
  separate reads and the ledger moves between them, so the invoice is read first and last: the answer is used
  only when both reads agree and every read in between comes from a ledger no older than the first read and no
  newer than the last. A server that is behind the others is not believed, in either direction.
  Otherwise everything is read again, and if a read fails or the invoice keeps changing the page does not
  guess: it sends nothing and says so. Two different browsers or devices cannot warn each other before either
  payment is on the ledger. If both pay, the contract credits the invoice once and holds the second amount
  apart until the merchant returns it.
- A wallet has five minutes to answer a request from the page, and the page counts them down. The transaction
  itself stays valid thirty seconds longer, so an answer given in the last second can still be checked and
  taken into a ledger; an answer after the five minutes is not sent. When the five minutes are over the page
  stops waiting, closes the wallet's window if it has one, and gives the buttons back, so a wallet that never
  answers cannot hold the page. The same holds when a wallet is asked for its address: a window left open is
  closed after five minutes and the wallet buttons come back. A transaction with less than fifteen seconds left is never sent, on the first
  try or on a later one after the network said it was busy: measured on testnet, with ten seconds left it
  sometimes missed its last ledger. A payment is reported as not made only once that is known: the network
  refused it, a ledger has closed after its time ran out without it, or another transaction of the same account
  used its sequence number first. From the command line a transaction is valid for two minutes.
- This version must be deployed fresh. Stored accounts gained a field since earlier versions, so upgrading an
  older deployment in place is not supported.
- The contract and the code around it were reviewed four times by independent passes that tried to break them.
  The third found only faults outside the contract. The fourth, aimed at drop addresses, could not break the
  contract either; it found one rule worth changing (money at the drop of an account that does not exist now
  goes to the house account instead of waiting for whoever opens it) and faults in the tools around it (see
  docs/DESIGN.md). The second pass found that a payment made into an invoice through `deposit` would have been reported to
  the attesters a second time (the solvency cap would have refused the credit, but it should never have been
  asked for), that the notifier could stall on an old cursor, and that an allowance came back to life if an
  account returned to an earlier owner. All of it is fixed and covered by tests; what remains is listed here.
  That is not an audit.

## Licence

Apache-2.0
