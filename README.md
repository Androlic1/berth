# Berth

Subscriptions on Stellar in which the merchant cannot overcharge you, you can take the last charge back, and
your money can stay in your own wallet until the moment of the charge.

1. **The merchant cannot overcharge.** A plan is a small contract that owns the merchant account in place of a
   key. It bills exactly the price, once a period, whoever sends the transaction. The merchant's own key cannot
   charge, and a higher price is charged only after the notice written in the plan.
2. **The subscriber takes the last charge back.** For as long as the plan says, the subscriber undoes the latest
   charge and gets all of it back without asking anyone. Until then the merchant cannot take that money out.
3. **The money stays in the wallet.** Nothing has to be paid in ahead. With a purse, a small contract that the
   customer gives an ordinary token allowance, the amount leaves the customer's wallet in the transaction of
   the charge itself. The merchant is handed no allowance, and a charge that is refused takes nothing.

Also in the contract:

- **A ceiling the customer signs.** "At most this much per period", signed once. The contract refuses a charge
  above it or twice in a period, so a biller keeps no database.
- **A subscriber without a wallet.** A passkey owns the account through a small contract that checks its
  signature on chain. It has been run with virtual and software authenticators, not yet on a physical phone.
- **Drop addresses.** Every customer and every invoice has an address of its own. A plain payment to it is
  credited by the contract itself, which measures what the token moved; no server and no attester is in that path.
- **An audit with no key.** One read-only command, or a web page, sets what the contract owes in each token
  against what the token says it holds. A daily job runs it against the deployments on testnet and mainnet.
- **A guardian key.** A post-quantum key (ML-DSA-65). With it set, the admin alone cannot replace the code, and
  a lost admin key is replaced after a delay. The guardian key moves no money by itself, but whoever holds it
  can become the admin once that delay has passed, so it belongs offline.

**Live on Stellar testnet: <https://androlic1.github.io/berth/>**, with nothing to install.
[docs/demo.mp4](docs/demo.mp4) shows the live site in 105 seconds. The same contract is
[deployed on mainnet](docs/DEPLOYMENTS.md#on-mainnet), as proof that it runs there and not as a service to put
money in.

![The first page after a payment and a subscription on the live contract, each step with its transaction](docs/img/live.webp)

## For judges

**In ten seconds, with nothing installed.** Open <https://androlic1.github.io/berth/> and press the first
button, **Charge a live subscription**: a standing subscription in Circle's test USDC is charged once and then
refused above its limit, with nothing for you to hold or sign. The next card makes **you the merchant** of a
plan, and your own key is refused when it tries to charge more, to charge twice and to take the money while the
subscriber can still undo. The card after it charges a subscription **from your own wallet** with nothing paid
in ahead. The last is for a subscriber with **no wallet**, only a passkey.

**In a minute, from a clone.** `npm install && npm run judge`. It reads only and needs no key. It compares the
contract code in this repository with the code deployed on testnet and on mainnet, looks up every transaction
listed in [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md) and reads from each that it did what the list says, and
sets what each contract holds against what it owes. It prints one line per claim. The same command runs on
GitHub every day: [the `claims` workflow](https://github.com/Androlic1/berth/actions/workflows/claims.yml).

| Criterion       | Where to look                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| Working product | The live site; [docs/TRY.md](docs/TRY.md); [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md)                 |
| Innovation      | The three points above; [what exists already](#what-exists-already-and-what-is-new-here)              |
| Market fit      | [Who it is for](#who-it-is-for); every fee measured in [docs/COSTS.md](docs/COSTS.md)                 |
| Code quality    | [Tests](#tests); [docs/THREATS.md](docs/THREATS.md) names the test for each threat; [Limits](#limits) |

On the testnet deployment the author runs both attesters and holds the admin key.

## How to run

```
npm install
npm run judge     # one minute, reads only: checks the listed deployments against testnet and mainnet
npm test          # two minutes: 250 tests of the SDK and the services
cargo test        # seven minutes on a first build: 155 contract tests
npm run web       # the site on http://localhost:5173, the same as the live one
```

Node 22.12 or newer; Rust only for `cargo test`. No key, account or secret is needed for any of them.
[docs/TRY.md](docs/TRY.md) has every other run, and [AGENTS.md](AGENTS.md) the same for an automated reviewer.

## What exists already, and what is new here

- **Recurring payments.** The common build: the customer signs every time, or gives the merchant an allowance.
  Berth: the customer signs one limit, and the contract refuses a charge above it or twice in a period. Six
  billers racing charge once.
- **What the merchant can take.** The common build: whatever the allowance or the limit lets through; a refund
  is a favour. Berth: a plan owns the merchant account, bills the price once a period and nothing else, and the
  subscriber undoes the latest charge in full, pauses, and gets notice of a higher price.
- **Where the money waits.** The common build: paid in ahead to a contract, or in the wallet under an allowance
  the merchant holds. Berth: in the customer's wallet until the charge, if they choose. A purse holds the
  allowance, not the merchant, and moves only what a charge inside the signed limit is short of, into the
  customer's own account.
- **Who can subscribe.** The common build: someone who has a wallet and its seed phrase. Berth: also someone
  with a passkey and no wallet; money arrives by a plain payment to the account's drop address.
- **Trusting the books.** The common build: the operator's word. Berth: anyone audits them from a web page or
  with one command, with no key.

Outside Stellar the nearest relatives are spend permissions on smart wallets (Coinbase's Spend Permissions on
Base, the permission requests of ERC-7715) and payment streams (Superfluid, Sablier). A spend permission is the
same signed ceiling per period, and it stops there: inside the ceiling the merchant charges what and when it
likes. A stream fixes the rate, but it pays by the second whether or not the service was delivered, and the
payer has no step at which a payment comes back. On Stellar, passkey accounts are built with passkey-kit and
OpenZeppelin's smart accounts; Berth's passkey owner is a small contract of the same kind and claims nothing new
there. The part we have found nowhere else is the plan: the merchant gives up its own key's right to charge, and
the subscriber takes the latest charge back without asking.

[docs/COMPARISON.md](docs/COMPARISON.md) has the comparison in full, row by row.

## Who it is for

A service that sells a plan and is paid in a stablecoin or XLM on Stellar, and its subscriber.

An example. A service sells a plan for 5 USDC a month. It sends its customer one link, or puts one script tag on
its own site, which becomes a subscribe button. The customer opens it, connects a wallet and signs "at most 5
USDC every 30 days". From then on `berth bill run` charges the plan once per period and tells the service's
server `billing.paid`, or `billing.past_due` when the account is short. The customer has a page of their own
that shows what was charged, ends the subscription and takes their money out.

What that costs on the network, as measured on testnet ([docs/COSTS.md](docs/COSTS.md) has the dates and the
rest):

- **Each month.** The merchant pays 0.0012935 XLM for the charge. The subscriber pays 0.0006496 XLM for the
  transfer to the account's address, or makes no transaction at all when the money stays in the wallet; a
  charge from the wallet cost the merchant 0.002511 XLM.
- **Once.** The subscriber pays 0.1790986 XLM to open an account and 0.451599 XLM to sign the limit, and the
  merchant 0.1790986 XLM for its account. With a purse the subscriber also pays 0.0355775 XLM to enroll and
  0.0190667 XLM for an allowance of 90 days; those two were measured on a day when storage cost less.

Most of the one-time fees is the network's price for storage, which moves from day to day; the same calls cost
between a fifth and a half as much on mainnet on 23 December 2026. Berth has no pilot user yet: everything above
was run by the author.

The same contract also serves an exchange that wants a deposit address per customer instead of a memo, a
marketplace that shares income with partners, and an API that is paid per call inside a budget.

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
[paid from the wallet](docs/DEPLOYMENTS.md#paid-from-the-wallet-nothing-paid-in-ahead) and
[on mainnet](docs/DEPLOYMENTS.md#on-mainnet). The web app reads and writes testnet only.

## How it works

[docs/GUIDE.md](docs/GUIDE.md) has all of it: the contract and its ids, [drop addresses](docs/GUIDE.md#drop-addresses),
[subscriptions that bill themselves](docs/GUIDE.md#subscriptions-that-bill-themselves),
[what attesters can and cannot do](docs/GUIDE.md#what-attesters-can-and-cannot-do),
[the guardian key](docs/GUIDE.md#the-guardian-key), every call, the SDK, and the layout of this repository.
[docs/DESIGN.md](docs/DESIGN.md) gives the reasons, and [docs/INTEGRATE.md](docs/INTEGRATE.md) is for a merchant
who wants to use it.

## Tests

```
cargo test            155 contract tests: 92 of Berth with a randomised solvency invariant, 14 of the passkey
                      account, 21 of the plan, 28 of the purse
npm test              250 tests of the SDK, the attester, the audit, the notifier, the biller and the command line
npm run judge         every listed deployment and transaction, against testnet and mainnet
npm run billing:test  billing against testnet: six billers racing for a period, short accounts, notices
npm run load          a load test against testnet: nothing lost or doubled when many pay and collect at once
npm run web:e2e       the site driven in a browser by Playwright, ten scripts, about 40 minutes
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
- A biller charges about twelve subscriptions a minute per key.
- The passkey account has not been run with a phone's passkey, and the purse has been run in XLM only.
- The subscribe and account pages were tried with two wallets, Varial and Albedo.

[docs/LIMITS.md](docs/LIMITS.md) has the full list, with measurements.

## What was built when

Everything in this repository was written during Stellar Hacks: Full Orbit, which opened on 14 December 2026.
The work began on 19 December and was kept in a local repository; this public one was opened on 23 December, so
its first commits are large snapshots of the work up to then, and every change since is a commit of its own.
There is no code from an earlier project, no earlier version of this one, and it has received no grant or award.
What is not ours are the open-source libraries it depends on, listed in `package.json` and `Cargo.toml`.

## Licence

Apache-2.0
