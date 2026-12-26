# How Berth works, and how to use it

The contract, drop addresses, subscriptions, attesters, the guardian key, every call, the SDK and the layout of the repository.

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

The page shows the plan and the exact terms, and one button, **Subscribe**, takes the customer's wallet (Varial,
xBull or Albedo) through up to three calls: open an account in the contract, put money in it, and agree to "at
most 5 USDC every 30 days". Each is a transaction of its own, because a Stellar transaction carries one contract
call, so the wallet asks for each; a call the ledger shows as done is not asked for again. The
page sends nothing the customer did not sign and holds no key. Afterwards `#/account/<the customer's W address>`
is the customer's own page: balances, every subscription with what was charged and when, a button that ends
one, and a way to take the money out.

![The customer's own page: balances, a subscription with what was charged, ending it, taking money out](img/account.webp)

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
site is a sample shop page that carries one; the sandbox makes the tag for its own plan. [docs/INTEGRATE.md](INTEGRATE.md)
goes from the tag to a server that knows who has paid, in four steps.

![A sample shop page with the subscribe button its script tag turned into](img/button.webp)

**A limit on what a charge may cost.** The network's fee for a call is mostly its price for storage, and that
price is not fixed: it rose more than a hundredfold on testnet within a day while this was being built (see
[What it costs](COSTS.md)). A biller pays for every charge on its own, so it can be given a limit:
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

**A merchant bound by a plan contract** has no key that can charge, so its biller is another one:

```
npm run berth -- bill run --fixed-plan <plan> [--purse <contract>] [--free-earned] \
    [--url https://your-server.example/berth --secret <a secret you choose>] --as <any funded key>
```

Each round it reads the plan's terms, finds the subscriptions made out to the plan's account (once by going
through the accounts, afterwards from the contract's `subscribed` events) and has the plan bill each one that
is due. The plan asks for no signature, so the key only pays the network's fee and can move nobody's money.
A subscriber whose account holds less than the price is passed over, reported once (`billing.past_due`) and
billed in the round after the money is there; with `--purse` it is billed from the wallet that enrolled the
account, and when the purse refuses, the reason is in the report. A paused subscription waits, an ended one
is reported once (`billing.ended`), and one whose signed limit is below the plan's price is named once and
never sent a bill. A period is never billed twice: the plan refuses the second bill, whoever sends it, and
the biller counts that as paid. After the bills it calls `release_all` for charges whose period is over and
that no later bill freed, so the merchant can take them out; `--free-earned` frees the running period's
earnings too, at one more transaction a round. It stops billing for the round, and says why, when the plan's
float is too low, the plan is closed or Berth is paused. It keeps a file (`.berth/plan-biller-<first eight characters of the plan>.json`,
or `--state`) with what it found and what it has reported, and goes on from it after a stop; without the
file it finds everything again. `bill once --fixed-plan` is one round, for a scheduler. `--max-fee` does not
apply to it yet. There is no `billing.lapsed` for a plan and no `--cancel-lapsed`: this biller never ends a
subscription. The run on testnet is in
[DEPLOYMENTS.md](DEPLOYMENTS.md#a-plan-billed-with-nobody-at-the-keyboard). In code it is `PlanBiller` with
`planLedger(...)` from `@berth/attester`.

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

What it does not do is in [docs/LIMITS.md](LIMITS.md): the admin's other powers stay with the admin key,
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

### A plan the merchant cannot break

A merchant that wants to be held to its price deploys a plan. The plan opens the merchant account for itself, and
from then on it is the only thing that can charge.

```ts
import {
  deployFixedPlan,
  billFixedPlan,
  cancelFixedPlan,
  undoFixedPlanBill,
  pauseFixedPlan,
  releaseFixedPlanBills,
  payOutFixedPlan,
  fixedPlanRecord,
  fixedPlanRefundNow,
  fixedPlanFree,
} from '@berth/sdk';

const { plan } = await deployFixedPlan({
  network,
  payer: merchantKey,
  wasmHash: PLAN_CODE,
  salt,
  berth: contractId,
  token,
  merchant: merchantKey.publicKey(),
  price: toUnits('5'),
  periodSeconds: 30 * 86400,
  trialSeconds: 7 * 86400, // once for a paying account
  undoSeconds: 3 * 86400,
  maxUndos: 1, // whole undos one paying account gets; afterwards refunds are by time
  noticeSeconds: 14 * 86400,
  maxPauseSeconds: 60 * 86400,
});
const { account } = await fixedPlanTerms(network, plan); // subscribers subscribe to this merchant account

await billFixedPlan({ network, plan, payer: anyKey, subscriber, number }); // no signature asked
await undoFixedPlanBill({ network, plan, payer: anyKey, subscriber, number, signer: subscriberKey });
await pauseFixedPlan({ network, plan, payer: anyKey, subscriber, number, until, signer: subscriberKey });

// The subscriber leaves at any moment and gets the unused share of the period back.
await fixedPlanRefundNow(network, plan, subscriber, number); // what that would return now
const { refund } = await cancelFixedPlan({
  network,
  plan,
  payer: anyKey,
  subscriber,
  number,
  signer: subscriberKey,
  toWallet: true, // out to the address that owns the account; left out, into the account
});

// The merchant: free what time has earned, then take it out. `fixedPlanFree` is what can go out now.
await releaseFixedPlanBills({ network, plan, payer: anyKey, subscriptions: [{ subscriber, number }] });
await payOutFixedPlan({ network, plan, payer: merchantKey, merchant: merchantKey, to, amount });

await fixedPlanRecord(network, plan); // { since, charges, charged, undone, cancelled, refunded, priceRises, priceCuts }
```

Every charge is set aside whole. What it has earned, `floor(amount * seconds used / period)`, becomes the
merchant's when `release` is called for it (by anyone, and by the next bill of that subscription); the rest goes
back to the subscriber on a cancellation. Keep a small float of the merchant's own in the account: where Berth
keeps a fee the account receives less than the price, and the plan bills only while the account holds
everything set aside (`FloatTooLow` otherwise). `berth fixed-plan show <plan>` prints the terms, the record
and what is set aside and free; `berth fixed-plan cancel <plan> <payer-id> <number> [--to-wallet]` is the
subscriber's cancellation from a terminal. For the merchant, `berth fixed-plan create --price 5 --every 30d`
makes a plain plan (no trial, undo or pause) with its float and prints the subscribe link, `berth fixed-plan
bill <plan> <payer-id> <number>` bills one subscriber, `berth bill run --fixed-plan <plan>` bills all of them every period, and `berth fixed-plan pay-out <plan>` takes out what is
free and leaves the float in. A wallet does the same on the site's page `#/merchant`, through
`buildFixedPlanDeploy`, which returns the transaction for the wallet to sign and the address the plan will have.
That page bills with one button every subscriber that is due: one whose account holds the price through the
plan's `bill`, one whose wallet pays through the purse's `fund_and_bill`, each a transaction the merchant's
wallet signs.

`signer` is a wallet's key or `{ account, sign }` for a passkey. The plan's refusals arrive as `FixedPlanError`
with a `reason` such as `NotDue`, `Paused`, `HeldBack`, `TooLate` or `UndoUsed`; Berth's own, such as `LimitExceeded` when the
price is above what the subscriber signed, stay `BerthError`. `PLAN_CODE` is the SHA-256 of `contracts/plan` as
uploaded to the network; `scripts/plan.mjs` uploads it and prints it.

### Paid from the wallet

A subscriber who would rather not pay in ahead enrolls the account with a purse and gives it a token allowance.
A charge then takes from the wallet what the account is short of, in the same transaction.

```ts
import { approvePurse, enrollPurse, chargeFromWallet, billFromWallet, purseShortfall } from '@berth/sdk';

// The subscriber, once: the limit as ever, then the wallet behind the account and an allowance.
await berth.as(walletKey).subscribe({ payer, merchant, token, limit, periodSeconds });
await enrollPurse({ network, purse, payer: walletKey, account: payer, wallet: walletKey });
await approvePurse({ network, wallet: walletKey, purse, token, amount: toUnits('60') }); // 90 days

// The merchant: one call moves the shortfall in and charges. `moved` is what left the wallet.
const { moved } = await chargeFromWallet({
  network,
  purse,
  merchant: merchantKey,
  subscriber: payer,
  number,
  amount,
});
// A plan's price, sent by anyone:
await billFromWallet({ network, purse, plan, payer: anyKey, subscriber: payer, number });
// What a charge would take from the wallet now; fails with the refusal the charge would meet.
await purseShortfall(network, purse, payer, number, amount);
```

A biller made with `berth.withPurse(purse)`, or run as `berth bill run --purse <contract>`, charges an account
it finds short from its wallet in the same round. The purse's refusals arrive as `PurseError` with a `reason`
such as `AboveLimit`, `AllowanceTooLow`, `WalletTooLow`, `NotEnrolled`, `OverBudget` or `Stopped`. For a wallet in a browser,
`buildPurseCall` builds the allowance, `enroll`, `leave`, the budget, `stop` and `resume` as transactions for
the subscriber's wallet to sign, and `{ call: 'purse_bill', purse, plan, payer, number }` as the plan's bill
paid from the subscriber's wallet, for any wallet to sign: the merchant's page sends it with the merchant's.
A bill the purse would refuse fails there with the `PurseError`, before a wallet is asked. The subscribe page
of the site offers a customer of a plan on the reference contract the two signatures, `enroll` and the
allowance, in place of paying in, as a choice made before its one button is pressed.

One budget and one switch, signed by the wallet, cover everything paid from it through the purse:

```ts
import { setPurseBudget, clearPurseBudget, stopPurse, resumePurse, purseBudget } from '@berth/sdk';

// At most 50 USDC every 30 days to all subscriptions together. A charge above it is refused whole (OverBudget).
await setPurseBudget({
  network,
  purse,
  payer: walletKey,
  wallet: walletKey,
  token,
  limit: toUnits('50'),
  periodSeconds: 30 * 86400,
});
await purseBudget(network, { purse, wallet, token }); // { limit, periodSeconds, from, used } or undefined
await stopPurse({ network, purse, payer: walletKey, wallet: walletKey }); // every charge refused (Stopped)
await resumePurse({ network, purse, payer: walletKey, wallet: walletKey });
```

`purseAccountsOf` lists the accounts a wallet enrolled and `purseStopped` says whether it stopped. From a
terminal: `berth purse show --purse <contract> --wallet <address>`, `berth purse budget --purse <contract>
--limit 50 --every 30d --token USDC --as <key>`, `berth purse stop|resume --purse <contract> --as <key>`.
`scripts/purse.mjs` uploads the code, makes a purse for a Berth contract and runs all of it on testnet.

## Layout

```
contracts/berth     the contract (Rust, Soroban SDK 30)
contracts/drop      the fifty-line contract behind every drop address
contracts/passkey   an account contract that lets one passkey own a Berth account
contracts/plan      a plan that owns a merchant account: fixed price, refund of unused time, undo, pause, notice, its own record
contracts/purse     pays a subscriber's account from their wallet at the moment of a charge; one budget, one switch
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
