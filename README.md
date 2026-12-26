# Berth

Subscriptions on Stellar that the merchant cannot overcharge, that give back the days you did not use, under
one budget you set. It is for a merchant that sells a plan in XLM or a stablecoin, and for its subscribers.

Two conditions on that sentence. The first two parts bind the merchant, not Berth's own admin: the admin key
can pause Berth, and while it is paused no charge is made and no refund or withdrawal goes through; where no
guardian key is set, the admin alone can also replace Berth's code. The budget covers what is paid from the
wallet through the purse, not a balance kept in the contract. The subscribe page and the merchant's page show
the admin's address and whether a guardian key is set, read from the ledger. On the testnet deployment a
guardian key is set and the author holds it together with the admin key; the mainnet deployment has none.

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

- **A ceiling the customer signs.** "At most this much per period", signed once. The contract adds up what is
  charged in a period and refuses a charge that would take the sum above the limit, so a biller keeps no
  database. One charge a period holds where a plan bills, or where the limit equals the price.
- **A subscriber without a wallet.** A passkey owns the account through a small contract that checks its
  signature on chain. Run with Chromium's virtual authenticator and keys made in software, and once by hand
  with an Android phone's passkey in Chrome (account 562 on testnet, 25 December 2026); not with an iPhone or
  a security key.

<details>
<summary>Apart from subscriptions, also in the contract: drop addresses, an audit with no key, a guardian key</summary>

- **Drop addresses.** Every customer and every invoice has an address of its own. A plain payment to it is
  credited by the contract itself, which measures what the token moved; no server and no attester is in that path.
- **An audit with no key.** One read-only command, or a web page, sets what the contract owes in each token
  against what the token says it holds. A daily job runs it against the deployments on testnet and mainnet.
- **A guardian key.** A post-quantum key (ML-DSA-65). With it set, the admin alone cannot replace the code, and
  a lost admin key is replaced after a delay; whoever holds it can become the admin then, so it belongs offline.

</details>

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
transaction. Then open [My subscriptions](https://androlic1.github.io/berth/#/mine). After the one button it
shows the subscription that was just cancelled under **Ended**, with what came back and its transaction, and
one button, **Subscribe again, paid from the wallet**. That button makes a second subscription, paid from the
wallet through the purse (up to a minute); the page then lists it with what cancelling now would return, the
plan's record, the wallet's budget and **Stop all**, which both cover it. [For merchants](https://androlic1.github.io/berth/#/merchant) is the other
side, with a wallet of your own. One standing plan on testnet is billed every day by a public job;
[its runs](https://github.com/Androlic1/berth/actions/workflows/daily-bill.yml) list each charge with its
transaction. Under **Try more**, each closed
until opened, three cards make **you the merchant** of a plan whose own key is refused three times (80
seconds), charge a subscription **from your own wallet** with nothing paid in ahead (a minute), and subscribe
with **no wallet**, only a passkey (a minute); a fourth row is the plan on mainnet. The last row, **More
demos**, holds the rest: a charge in Circle's test USDC, an account of your own, the shared demo accounts, the
sandbox and the demo shop.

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
npm test          # two minutes: 300 tests of the SDK and the services
cargo test        # nine minutes on a first build: 184 contract tests, two of them property tests
npm run web       # the site on http://localhost:5173, the same as the live one
```

Node 22.12 or newer; Rust only for `cargo test`. No key, account or secret is needed for any of them.
[docs/TRY.md](docs/TRY.md) has every other run, and [AGENTS.md](AGENTS.md) the same for an automated reviewer.

## What exists already, and what is new here

We read these projects on 26 December 2026, each in its own README or code. Nothing is claimed about a project
that is not named here.

- **Vowena Protocol** ([github.com/vowena/protocol](https://github.com/vowena/protocol), testnet). The
  subscriber gives the contract a token allowance. Anyone can send `charge`, which moves the plan's amount
  from the wallet to the merchant when it is due. The merchant can change the amount at once inside a ceiling
  the subscriber accepted. `cancel` returns nothing; `refund` is signed by the merchant and paid from its own
  wallet. It has trials, a grace period and plan migrations the subscriber accepts.
- **PayFlow** ([github.com/SiLioLabs/PayFlow](https://github.com/SiLioLabs/PayFlow), testnet). Also an
  allowance to the contract and a `charge` anyone can send, with a keeper that charges in batches. Its README
  describes no refund on cancelling, a daily cap for its pay-per-use call, and an admin that can replace the
  code.
- **FlowFi.** Its README names payment streams and recurring subscriptions in one contract. We verified
  nothing more.
- **OpenZeppelin's stellar-contracts** has a spending limit policy for smart accounts: it caps the total of
  the `transfer` calls an account authorizes on one token in a rolling window. It is for a smart account, not
  for a wallet owned by a key, and knows nothing of subscriptions or merchants.

So these parts of Berth are not particular to it: a ceiling the customer signs once, a charge anyone can send
when a period is due, money that waits in the wallet under an allowance to a contract and not to the
merchant, and trials. What we did not find in the projects above:

- **A refund the subscriber takes alone, backed by money held back.** A plan owns the merchant account, so the
  merchant's key cannot charge or withdraw. Every charge is set aside and earned by time; a subscriber who
  cancels gets the unused share back in that transaction, and the merchant can take out only what has been
  earned. In Vowena a refund is the merchant's to sign.
- **A time to undo.** For as long, and as often per paying account, as the plan says, the subscriber takes the
  latest charge back whole.
- **One budget and one switch across merchants, for an ordinary wallet.** The wallet's owner, with a key and
  no smart account, sets one ceiling for everything charged through the purse and stops all of it with one
  call, enforced in the charging transaction. It does not cover a balance kept in the contract.
- **A plan's own record on the ledger.** Charges, charges undone, cancellations with a refund and price
  rises, counted by the plan and shown before the customer signs.

A plan's other terms: the subscriber can pause where the plan allows it, and a higher price is charged only
after the notice the plan was made with. That notice can be none; the command line makes plans with at least
a week, and the subscribe page shows what the plan says. Also here and not compared above: a subscriber with a
passkey and no wallet, drop addresses, and an audit anyone runs with no key.

Outside Stellar the nearest relatives are spend permissions on smart wallets (Coinbase's Spend Permissions,
ERC-7715) and payment streams (Superfluid, Sablier). A spend permission is the same signed ceiling and stops
there: inside it the merchant charges what and when it likes. A stream fixes the rate and pays by the second;
where the payer can cancel it, nothing is paid for the time after, so unused time is not paid for there
either. A stream has no price per period, no trial and no way to take back what was already streamed.

[docs/COMPARISON.md](docs/COMPARISON.md) has the comparison in full, row by row.

## Who it is for

A merchant that sells a plan and is paid in a stablecoin or XLM on Stellar, and its subscribers. Everything
else below is secondary to that.

The merchant's path, which works today on testnet with Varial, xBull or Albedo:

1. **Make the plan.** On [For merchants](https://androlic1.github.io/berth/#/merchant) one press of **Make
   the plan** asks the merchant's wallet for two signatures, one after the other: a transaction that creates
   the plan contract, and one that puts in a small float. A Stellar transaction carries one contract call, so
   they cannot be one. From the
   command line: `berth fixed-plan create --price 5 --every 30d`.
2. **Give customers the link.** The page and the command print a subscribe link and one script tag that becomes
   a subscribe button. The customer opens it, connects a wallet and signs "at most 5 USDC every 30 days"; the
   page shows them that the plan binds the merchant, and the plan's record.
3. **Bill, and take out what is earned.** Once a period anyone can send the transaction that bills a subscriber
   exactly the price: the page with the merchant's wallet, or `berth bill run --fixed-plan <plan>`, a process
   that bills every subscriber that is due with any funded key and frees what has been earned. The page has
   one button, **Bill what is due**, for both kinds of subscriber: one that pays from its account, and one that
   pays from its wallet through the purse, whose refusal (its budget, its stop switch, an allowance that has
   run out) the page shows by name.
   What a charge has earned by time is taken out with `berth fixed-plan pay-out` or the page's button.

What the guarantee costs the merchant: it can charge only the price, a subscriber who cancels takes back the
unused part of the period without asking, and where Berth keeps a fee on a charge (1% on the reference
deployment) the merchant bears it also on money that is returned, and keeps a small float of its own in the
plan's account, without which the plan bills nobody. Why a merchant would accept that: its subscribe page can
show, from the ledger and not from its own word, that it cannot overcharge and that leaving is free, which
makes a first payment to a merchant the customer does not know easier, and a refund nobody has to ask for
leaves no refund request to handle or dispute.

A plan is billed by a call somebody has to send each period. `berth bill run --fixed-plan <plan>` sends it
unattended, and with `--purse` also for subscribers who pay from their wallet; it was run against the plan on
testnet on 26 December 2026 ([the list](docs/DEPLOYMENTS.md#a-plan-billed-with-nobody-at-the-keyboard)). A
public job, [`daily-bill`](https://github.com/Androlic1/berth/actions/workflows/daily-bill.yml), runs one
round of it every day against one standing plan on testnet, 0.5 XLM a day with one subscriber that pays from
its account and one that pays from its wallet, and writes what it billed to the summary of each run
([the plan and its first round](docs/DEPLOYMENTS.md#a-standing-plan-billed-every-day-by-a-public-job),
[how the job works](docs/TRY.md#the-daily-job)). A merchant still has to run that process for its own plan:
there is no hosted service. Berth has no pilot user: everything here was run by the author.

The job needs no secret: a plan's bill can be sent by anyone, so it sends with a testnet key that is public on
purpose (`scripts/daily-key.mjs`) and fills it from the faucet. `npm run bill:daily` runs the same round from
a clone. A subscriber that cannot pay is reported and does not fail the run; a second run in a day bills
nothing and says "not due". Exit code 1 is a fault, such as the network not answering. Exit code 2 means the
plan is gone because testnet was reset; `node scripts/daily-plan.mjs` then makes the plan and its two
subscribers again.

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
[the plan billed unattended](docs/DEPLOYMENTS.md#a-plan-billed-with-nobody-at-the-keyboard),
[the standing plan billed every day](docs/DEPLOYMENTS.md#a-standing-plan-billed-every-day-by-a-public-job),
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
npm test              300 tests of the SDK, the attester, the audit, the notifier, the two billers and the command line
npm run judge         every listed deployment and transaction, against testnet and mainnet
npm run billing:test  billing against testnet: six billers racing for a period, short accounts, notices
npm run load          a load test against testnet: nothing lost or doubled when many pay and collect at once
npm run web:e2e       the site driven in a browser by Playwright, twelve scripts, about an hour
```

[docs/TRY.md](docs/TRY.md#tests) has each of them in full, the last results of the load test, and
[what is finished with the command that confirms it](docs/TRY.md#what-is-finished-and-how-to-confirm-it).
[docs/THREATS.md](docs/THREATS.md) names the contract test for each threat.

## Limits

- None of the contracts here (Berth, the drop, the passkey account, the plan, the purse) has been audited.
- Berth's mainnet deployment has one admin key, one attester and no guardian key, and is there to be checked,
  not to hold anyone's money.
- A plan binds the merchant and runs on Berth. While Berth's admin has paused it, a plan bills nobody and a
  cancellation with a refund, an undo and a withdrawal are refused; a subscriber can still end a subscription
  in Berth itself, which returns nothing. Where no guardian key is set the admin alone can replace Berth's
  code. On testnet the guardian key and the admin key are both the author's.
- A plan's float can be run down on purpose: each throwaway account that subscribes, is billed and undoes or
  cancels at once costs the merchant Berth's fee on what is returned, and with the float gone the plan bills
  nobody until the merchant puts more in. [docs/LIMITS.md](docs/LIMITS.md) has what a merchant can set against
  it.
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
