# Berth

Subscriptions on Stellar that the merchant cannot overcharge, that give back the days you did not use, under
one budget you set. It is for a merchant that sells a plan in XLM or a stablecoin, and for its subscribers.

One subscriber, one merchant, on the first card of the live site: you subscribe to a plan of 2 XLM every ten
minutes and are billed once; a second charge in the same period is refused; you cancel, and the part of the
period you did not use comes back in the same transaction, without asking the merchant. Five steps on testnet:
four send real transactions and link to them, one is the refused charge, which sends nothing. About 50 seconds
on a first visit, nothing to install.

A merchant starts at [For merchants](https://androlic1.github.io/berth/#/merchant): with a testnet wallet,
make a plan, hand customers its subscribe link or button, bill, and take out what has been earned. Three
steps, about five minutes; [docs/TRY.md](docs/TRY.md#a-merchant-in-five-minutes) has the same from the command line.

1. **Unused days come back.** A plan is a small contract that owns the merchant account in place of a key. It
   bills exactly the price, once a period, whoever sends the transaction; the merchant's own key cannot charge.
   Every charge is set aside and earned by time: a subscriber who cancels gets the unused share back at once,
   and the merchant can take out only what has been earned. The latest charge can also be undone whole for as
   long, and as often per paying account, as the plan says.
2. **One budget and one switch for all subscriptions.** With a purse the money stays in the customer's wallet
   until the transaction of the charge; the merchant is handed no allowance, and a refused charge takes
   nothing. The wallet sets one ceiling across every merchant it pays ("at most 50 USDC every 30 days to all
   subscriptions together") and stops all of them with one call. The purse rests on an ordinary token
   allowance, which expires and is renewed (the SDK asks for 90 days).
3. **A plan's track record, before you sign.** The plan counts what it does: charges made, charges undone,
   cancellations with a refund, price rises. The subscribe page shows it from the ledger ("charged 14 times, 1
   undone, price never raised"), and no call can write it.

Also in the contract:

- **A ceiling the customer signs.** "At most this much per period", signed once. The contract refuses a charge
  above it or twice in a period, so a biller keeps no database.
- **A subscriber without a wallet.** A passkey owns the account through a small contract that checks its
  signature on chain. Run with virtual and software authenticators, not yet on a physical phone.
- **Drop addresses.** Every customer and every invoice has an address of its own. A plain payment to it is
  credited by the contract itself, which measures what the token moved; no server and no attester is in that path.
- **An audit with no key.** One read-only command, or a web page, sets what the contract owes in each token
  against what the token says it holds. A daily job runs it against the deployments on testnet and mainnet.
- **A guardian key.** A post-quantum key (ML-DSA-65). With it set, the admin alone cannot replace the code, and
  a lost admin key is replaced after a delay; whoever holds it can become the admin then, so it belongs offline.

**Live on Stellar testnet: <https://androlic1.github.io/berth/>**, with nothing to install.
[docs/demo.mp4](docs/demo.mp4) shows the site in 105 seconds, as it was before the three points above were
added. The main contract is also [deployed on mainnet](docs/DEPLOYMENTS.md#on-mainnet), as proof that it runs
there and not as a service to put money in. One plan of 0.1 XLM every 30 days stands on mainnet beside it since
26 December 2026, made, billed once and cancelled with a refund by `scripts/mainnet-plan.mjs`
([the list](docs/DEPLOYMENTS.md#a-plan-on-mainnet)); the purse is on testnet only.

![The first card after one press: subscribed, billed, a second charge refused, cancelled with the unused share back, and the plan's own record](docs/img/story.webp)

## For judges

**In under a minute, with nothing installed.** Open <https://androlic1.github.io/berth/> and press its one
button, **Subscribe, be charged, cancel, get the rest back**: the story above, each step linked to its
transaction. Then open [My subscriptions](https://androlic1.github.io/berth/#/mine): what the wallet has across
merchants, what cancelling now would return, the budget, and **Stop all**; the subscription made there is paid
from the wallet, so both cover it. [For merchants](https://androlic1.github.io/berth/#/merchant) is the other
side, with a wallet of your own. Under **Try more**, each closed
until opened, further cards charge a standing subscription in Circle's test USDC (15 seconds), make **you the
merchant** of a plan whose own key is refused three times (80 seconds), charge a subscription **from your own
wallet** with nothing paid in ahead (a minute), and subscribe with **no wallet**, only a passkey (a minute).

**In two minutes, from a clone.** `npm install && npm run judge`. It reads only and needs no key. It compares the
contract code in this repository with the code deployed on testnet and on mainnet, looks up every transaction
listed in [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md) and reads from each that it did what the list says, and
sets what each contract holds against what it owes. It prints one line per claim. The same command runs on
GitHub every day: [the `claims` workflow](https://github.com/Androlic1/berth/actions/workflows/claims.yml).

| Criterion       | Where to look                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| Working product | The live site; [docs/TRY.md](docs/TRY.md); [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md)                 |
| Innovation      | The three points above; [what exists already](#what-exists-already-and-what-is-new-here)              |
| Market fit      | [Who it is for](#who-it-is-for); the merchant's page; fees measured in [docs/COSTS.md](docs/COSTS.md) |
| Code quality    | [Tests](#tests); [docs/THREATS.md](docs/THREATS.md) names the test for each threat; [Limits](#limits) |

On the testnet deployment the author runs both attesters and holds the admin key.

## How to run

```
npm install
npm run judge     # two minutes, reads only: checks the listed deployments against testnet and mainnet
npm test          # two minutes: 264 tests of the SDK and the services
cargo test        # nine minutes on a first build: 184 contract tests, two of them property tests
npm run web       # the site on http://localhost:5173, the same as the live one
```

Node 22.12 or newer; Rust only for `cargo test`. No key, account or secret is needed for any of them.
[docs/TRY.md](docs/TRY.md) has every other run, and [AGENTS.md](AGENTS.md) the same for an automated reviewer.

## What exists already, and what is new here

- **Recurring payments.** The common build: the customer signs every time, or gives the merchant an allowance.
  Berth: the customer signs one limit, and the contract refuses a charge above it or twice in a period. Six
  billers racing charge once.
- **What the merchant can take.** The common build: whatever the allowance or the limit lets through; a refund
  is a favour. Berth: a plan owns the merchant account, bills the price once a period and nothing else, returns
  the unused share of a period to a subscriber who cancels, and lets the merchant take out only what time has
  earned. The subscriber also undoes the latest charge in full, pauses, and gets notice of a higher price.
- **Where the money waits.** The common build: paid in ahead to a contract, or in the wallet under an allowance
  the merchant holds. Berth: in the customer's wallet until the charge, if they choose. A purse holds the
  allowance, not the merchant, and moves only what a charge inside the signed limit is short of, in the
  transaction of that charge.
- **All subscriptions together.** The common build: each subscription is its own allowance, and nothing bounds
  their sum. Berth: one budget set by the wallet across every merchant, enforced in the charging transaction,
  one call that stops them all, and each plan's own record to read before signing.
- **Who can subscribe.** The common build: someone who has a wallet and its seed phrase. Berth: also someone
  with a passkey and no wallet; money arrives by a plain payment to the account's drop address.
- **Trusting the books.** The common build: the operator's word. Berth: anyone audits them from a web page or
  with one command, with no key.

Outside Stellar the nearest relatives are spend permissions on smart wallets (Coinbase's Spend Permissions,
ERC-7715) and payment streams (Superfluid, Sablier). A spend permission is the same signed ceiling and stops
there: inside it the merchant charges what and when it likes. A stream fixes the rate but pays by the second
whether or not the service was delivered. The parts we have found nowhere else are the plan, in which the
merchant gives up its own key's right to charge and a cancellation returns the unused time without asking, and
one budget across merchants.

[docs/COMPARISON.md](docs/COMPARISON.md) has the comparison in full, row by row.

## Who it is for

A merchant that sells a plan and is paid in a stablecoin or XLM on Stellar, and its subscribers. Everything
else below is secondary to that.

The merchant's path, which works today on testnet with Varial, xBull or Albedo:

1. **Make the plan.** On [For merchants](https://androlic1.github.io/berth/#/merchant) the merchant's wallet
   signs one transaction that creates the plan contract, and a second that puts in a small float. From the
   command line: `berth fixed-plan create --price 5 --every 30d`.
2. **Give customers the link.** The page and the command print a subscribe link and one script tag that becomes
   a subscribe button. The customer opens it, connects a wallet and signs "at most 5 USDC every 30 days"; the
   page shows them that the plan binds the merchant, and the plan's record.
3. **Bill, and take out what is earned.** Once a period anyone can send the transaction that bills a subscriber
   exactly the price: the page with the merchant's wallet, or `berth fixed-plan bill` from a scheduled job.
   What a charge has earned by time is taken out with `berth fixed-plan pay-out` or the page's button.

What the guarantee costs the merchant: it can charge only the price, a subscriber who cancels takes back the
unused part of the period without asking, and where Berth keeps a fee on a charge (1% on the reference
deployment) the merchant bears it also on money that is returned, and keeps a small float of its own in the
plan's account, without which the plan bills nobody. Why a merchant would accept that: its subscribe page can
show, from the ledger and not from its own word, that it cannot overcharge and that leaving is free, which
makes a first payment to a merchant the customer does not know easier, and a refund nobody has to ask for
leaves no refund request to handle or dispute.

What is not there yet: a plan is billed by a call somebody has to send each period, and this repository has no
service that watches a plan and sends it unattended (`berth bill run` does that for a merchant account owned by
a key, which is not bound by a plan). Berth has no pilot user: everything here was run by the author.

What that costs on the network, as measured on testnet ([docs/COSTS.md](docs/COSTS.md) has the dates and the
rest):

- **Each month.** The merchant pays 0.0012935 XLM for the charge. The subscriber pays 0.0006496 XLM for the
  transfer to the account's address, or makes no transaction at all when the money stays in the wallet; a
  charge from the wallet cost the merchant 0.0027174 XLM, and a plan's bill 0.0016602 XLM for whoever sends it.
- **Once.** The subscriber pays 0.1790986 XLM to open an account and 0.451599 XLM to sign the limit, and the
  merchant 0.1790986 XLM for its account. With a purse the subscriber also pays 0.0868682 XLM to enroll,
  0.0190667 XLM for an allowance of 90 days and 0.075592 XLM to set a budget; those were measured on a day when
  storage cost less. Cancelling a plan with the refund costs the subscriber 0.0015067 XLM.

Most of the one-time fees is the network's price for storage, which moves from day to day; the same calls cost
between a fifth and a half as much on mainnet on 23 December 2026.

Briefly, the rest: the same contract also serves an exchange that wants a deposit address per customer instead
of a memo, a marketplace that shares income with partners, and an API that is paid per call inside a budget.

## Deployments

- **Testnet:** [`CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A`](https://stellar.expert/explorer/testnet/contract/CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A).
  The whole flow in XLM and in Circle's test USDC, a passkey subscriber, a plan and a purse were run there.
- **Mainnet:** [`CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P`](https://stellar.expert/explorer/public/contract/CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P),
  since 23 December 2026. An invoice, a drop payment, a subscription and a charge happened there with real XLM.
  It shows that the contract works on the public network; it is not a service to put money in.

Both run the same code, hash `db501e376ce270b41b94589ad4e9aebad9dbd755e024b570bf51666bc67096c4`.
[docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md) lists every transaction with its explorer link and the fee it paid:
[on testnet](docs/DEPLOYMENTS.md#on-testnet), [in USDC](docs/DEPLOYMENTS.md#in-usdc),
[with a passkey](docs/DEPLOYMENTS.md#with-no-wallet-a-passkey),
[a plan](docs/DEPLOYMENTS.md#a-plan-the-merchant-cannot-break),
[paid from the wallet](docs/DEPLOYMENTS.md#paid-from-the-wallet-nothing-paid-in-ahead-one-budget-one-switch) and
[on mainnet](docs/DEPLOYMENTS.md#on-mainnet). The web app reads and writes testnet, except its page `#/mainnet`,
which asks the visitor's own wallet and nothing else, for the one plan recorded on mainnet.

## How it works

[docs/GUIDE.md](docs/GUIDE.md) has all of it: the contract and its ids, [drop addresses](docs/GUIDE.md#drop-addresses),
[subscriptions that bill themselves](docs/GUIDE.md#subscriptions-that-bill-themselves),
[what attesters can and cannot do](docs/GUIDE.md#what-attesters-can-and-cannot-do),
[the guardian key](docs/GUIDE.md#the-guardian-key), every call, the SDK, and the layout of this repository.
[docs/DESIGN.md](docs/DESIGN.md) gives the reasons, and [docs/INTEGRATE.md](docs/INTEGRATE.md) is for a merchant
who wants to use it.

## Tests

```
cargo test            184 contract tests: 92 of Berth with a randomised solvency invariant, 14 of the passkey
                      account, 38 of the plan, 40 of the purse. The plan and the purse each have a property
                      test: random sequences of calls with the rules checked after every call, 64 sequences
                      here, and 1,500 each passed with BERTH_CASES=1500 (docs/THREATS.md lists the rules)
npm test              264 tests of the SDK, the attester, the audit, the notifier, the biller and the command line
npm run judge         every listed deployment and transaction, against testnet and mainnet
npm run billing:test  billing against testnet: six billers racing for a period, short accounts, notices
npm run load          a load test against testnet: nothing lost or doubled when many pay and collect at once
npm run web:e2e       the site driven in a browser by Playwright, twelve scripts, about 45 minutes
```

[docs/TRY.md](docs/TRY.md#tests) has each of them in full, the last results of the load test, and
[what is finished with the command that confirms it](docs/TRY.md#what-is-finished-and-how-to-confirm-it).
[docs/THREATS.md](docs/THREATS.md) names the contract test for each threat.

## Limits

- None of the contracts here (Berth, the drop, the passkey account, the plan, the purse) has been audited.
- Berth's mainnet deployment has one admin key, one attester and no guardian key, and is there to be checked,
  not to hold anyone's money.
- Attesters at the threshold can misdirect a deposit that is not credited yet (never create money), which is
  why drop addresses and direct deposits exist.
- The public RPC keeps a week of events, and the audit can only check what it can still read.
- The passkey account was run by hand once with an Android phone's passkey (account 562 on testnet), and otherwise with Chromium's virtual authenticator; not with a security key or an iPhone.
- A plan remembers a paying account, not a person: a new account gets a new trial. Its record counts activity
  and is not a recommendation. The budget and the switch cover what is paid from the wallet through the purse,
  not a balance kept in the contract.

[docs/LIMITS.md](docs/LIMITS.md) has the full list, with measurements.

## What was built when

Everything in this repository was written during Stellar Hacks: Full Orbit, which opened on 14 December 2026.
The work began on 19 December and was kept in a local repository; this public one was opened on 23 December, so
its first commits are large snapshots of the work up to then, and every change since is a commit of its own.
There is no code from an earlier project, no earlier version of this one, and it has received no grant or award.
What is not ours are the open-source libraries it depends on, listed in `package.json` and `Cargo.toml`.

## Licence

Apache-2.0
