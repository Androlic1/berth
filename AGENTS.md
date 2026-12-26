# Running Berth

Notes for anyone, person or agent, who has just cloned this repository and wants to see it work.

## Requirements

- Node 22.12 or newer and npm. Nothing else for the demos.
- Network access to `soroban-testnet.stellar.org` and `friendbot.stellar.org`. `npm run verify` also asks
  `horizon-testnet.stellar.org` about transactions older than the RPC keeps.
- Rust (stable) only for `cargo test`. The Stellar CLI only for `npm run bindings`.

No secret, key or environment variable is needed. Every demo creates its own keys and funds them from the
testnet faucet.

## How to run

```
npm install
npm run verify
npm run demo
```

`npm run verify` takes half a minute and only reads. It compares the contract code in this repository with the
code of the reference deployment on testnet, looks up every transaction `docs/DEPLOYMENTS.md` lists, reads what each one
asks for (that it creates this very contract from that code, calls the named function of this contract, or pays
an address this contract gives) and reads the state they left. It prints one line per claim, `ok`, `FAIL` or `?` (could not be checked), and ends with
`Everything listed holds.` Exit code 0 means every claim was confirmed, 2 that one failed, 3 that one could not
be checked, for example because the network did not answer. A listed transaction that neither the RPC server nor
Horizon has is a failure on testnet, which keeps every transaction until it is reset. Every line says what was read
from the network: what a transaction does and how much it moves, the label of an invoice worked out from its id,
the state as the contract gives it. What the record itself calls a transaction, and what it says about how a state
came about, follows in square brackets as the record's words; that part is shown and not checked, and it has to be
one line of plain text without square brackets, so it cannot pass for a line of the check. With `--json` those
words are a field of their own, `record`. A record with a field that is missing, misspelt or unknown, one that
lists nothing, or one that lists a thing twice is not checked at all: `verify` says what is wrong and exits with 2.
`--decimals` is refused, since every amount it shows is of a Stellar asset.

`npm run demo` builds the TypeScript packages and runs the whole flow against testnet with fresh keys. It takes
about four minutes, and the audit at its end prints the line `OK: nothing contradicts the ledger`. Exit code 0 means every step did
what it should; a failed audit exits with 2.

It writes the deployment and its keys to `.berth/` in the repository root, which is ignored by git, and what it
did to `.berth/record.json`; `npm run berth -- verify .berth/record.json` checks that record against the network.
After it, these work without further setup:

```
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
npm run berth -- account show 1
npm run berth -- help
```

To act as one of the demo's keys, add `--as demo-merchant`, `--as demo-customer`, `--as demo-new-admin`,
`--as demo-attester-a`, `--as demo-attester-b` or `--as demo-partner`. The demo ends with the admin role moved
from `demo-admin` to `demo-new-admin` by the guardian key, so `demo-admin` is refused from then on. The guardian
key it made is `demo-guardian`: `npm run berth -- guardian show`, and
`npm run berth -- upgrade --as demo-new-admin --guardian demo-guardian` replaces the code with both signatures. For example:

```
npm run berth -- invoice create --merchant 1 --amount 5 --memo test --as demo-merchant
npm run berth -- pay <the W address it prints> 5 --as demo-customer
npm run berth -- attest once --as demo-attester-a
npm run berth -- attest once --as demo-attester-b
npm run berth -- invoice show 1-4
```

The demo leaves account 1 (merchant) with a rule that gives 20% of its income to account 2 (partner), account 3
(customer) with money in it, and two ended subscriptions, 3/1 and 3/2. To try more by hand:

```
npm run berth -- rule show 1
npm run berth -- invoice create --merchant 1 --amount 5 --exact --as demo-merchant
npm run berth -- notify once --url http://localhost:9000/hook --secret anything
```

Billing a plan. The customer agrees to at most 1 XLM a minute, the merchant's biller charges the plan, and a
second run inside the same minute charges nothing:

```
npm run berth -- subscribe 3 --merchant 1 --limit 1 --every 60 --as demo-customer    # prints "subscription 3/3"
npm run berth -- bill once --merchant 1 --plan basic:1:60 --as demo-merchant
npm run berth -- billing 3 3 --price 1          # paid until the end of the period
npm run berth -- bill once --merchant 1 --plan basic:1:60 --as demo-merchant        # 0 charged now
npm run berth -- plan-link --merchant 1 --plan basic:1:60    # the link a customer with a wallet would open
```

`bill run` keeps charging every period until stopped; with `--url` and `--secret` it posts the notices
`billing.paid`, `billing.past_due`, `billing.lapsed` and `billing.ended`. `npm run billing:test` checks all of
it against testnet in about five minutes and prints `PASSED`: six billers started at the same instant never
charge a period twice, and an account that runs short is reported once, charged when topped up and ended only
when the merchant asked for that.

A merchant account owned by a plan contract is billed by `berth bill once|run --fixed-plan <plan>` with any
funded key (`packages/attester/src/plan-biller.ts`, tests in `packages/attester/test/plan-biller.test.ts`).
`node scripts/plan-biller.mjs` runs it against the reference plan on testnet with three new subscribers, in
about four minutes, and prints `all checks passed`; with `OUT=packages/cli/plan-biller.json` it writes the
record that `npm run verify:plan-biller` and `npm run judge` check. The run bills every subscriber of that plan
that is due, so afterwards the totals in `packages/cli/plan.json` for subscribers it billed have to be brought
up to date, as was done for account 443.

One standing plan on testnet is billed every day by the workflow `.github/workflows/daily-bill.yml`, which
runs `npm run bill:daily`: the build, then `node scripts/daily-bill.mjs`, one round of
`berth bill once --fixed-plan` with the purse against the plan in `packages/cli/daily-plan.json`. It needs no
secret and can be run from a clone; a second run in a day bills nothing and says "not due". It prints its
report, which on GitHub is the run's summary. Exit code 0 means the round ran, whether or not everyone could
pay; 1 is a fault such as the network not answering; 2 means the plan is not on the network because testnet
was reset. `node scripts/daily-plan.mjs` makes the plan and its two subscribers again, runs the first round and
writes that record, `apps/web/src/daily-plan.ts` and the marked passage of `docs/DEPLOYMENTS.md`; afterwards
run `npm run format` and set the workflow's `cron` to about half an hour after the time of day the new
subscribers fall due, which the passage names. `npm run verify:daily-plan` and `npm run judge` check the
record. `node scripts/daily-plan.mjs --renew` gives the wallet subscriber's allowance again, with the key that
run kept in `.berth/keys`.

A payment with no attester, through a drop address:

```
npm run berth -- address 1                  # prints the W address and the drop address of account 1
npm run berth -- pay <the drop address> 3 --as demo-customer
npm run berth -- collect 1 --as demo-partner    # any key may collect; the money goes to account 1
```

Any command that calls a contract takes `--max-fee <XLM>` (or `BERTH_MAX_FEE`; not `deploy`, `drops on` or `demo`): when the network would charge more than that
for the call, nothing is sent and the command says what the fee was. Testnet's price for storage can be many
times its usual; `npm run berth -- account open --as demo-partner --max-fee 0.01` shows the refusal.

`notify` posts to whatever listens at that address; with nothing there it reports the notices as failed and keeps
them for the next run.

## The shop example

`examples/shop` is a web shop in one file with a pay button any page can embed. `node examples/shop/e2e.mjs`
deploys a fresh contract, starts the shop, pays one order to its `W...` address and one to its drop address with
no attester, and checks 40 things. It prints `PASSED: 40 checks`. Its README has the commands to run the shop by
hand.

## The paid API example

`examples/paid-api` holds a server that charges per call under a subscription and a client with a budget. Its
README has the two commands; both use keys the demo left in `.berth/keys`.

## The browser demo

```
npm run web
```

Serves the app on http://localhost:5173. The first page has one open card and a list, "Try more", of others
that open when pressed; its last row, "More demos", opens five of them. There "Buy from the demo shop" opens a shop that is paid on testnet, and "Run every
role in a sandbox" has the button "Start the sandbox", which opens every role side by side. Either takes about half a minute to set up, because the page
makes its own keys and deploys its own contract.

To check it without a person, `npm run web:e2e` drives the pages in a browser with Playwright, which is not a
dependency of this repository (the first lines of `scripts/web-lib.mjs` have the command that installs it). It
builds the site, then runs twelve scripts, each of which can be run alone once the site is built and prints
`PASSED`:

- `scripts/web-walkthrough.mjs`: the sandbox through the whole flow, in XLM and in its test USDC
- `scripts/web-shop.mjs`: the demo shop, from order to download, receipt and audit
- `scripts/web-subscribe.mjs`: a subscribe link, whose one button does the steps that are left, and the
  customer's account page, with the sandbox's customer key signing in place of a wallet
- `scripts/web-billing.mjs`: a biller left running in the page across a period and a reload
- `scripts/web-guardian.mjs`: the guardian key in the sandbox: a takeover refused, an upgrade with both
  signatures, a recovery through its delay
- `scripts/web-button.mjs`: the script tag the sandbox gives for its plan, on the sample shop page
  (`button-demo.html`), through the button to a finished subscription; a broken tag and a hostile plan name
- `scripts/web-live.mjs`: the landing page reading the reference deployment, a payment into it with no
  sandbox, a subscription on it that is charged once, refused a second charge and ended, a charge paid
  from the visitor's wallet through the purse with nothing paid in ahead, the first card (one subscription
  from start to refund on the standing plan), the page of my subscriptions (`#/mine`: what cancelling
  returns, the budget, stop and resume on a subscription paid from the wallet, the subscription the first card
  cancelled listed with its refund, a cancellation with its refund) and the not-found page
- `scripts/web-passkey.mjs`: the landing page's card for a subscriber with no wallet: a passkey of Chromium's
  virtual authenticator opens an account, agrees to a limit, is charged, cancels and takes its money out
- `scripts/web-plan.mjs`: the landing page's merchant card: a plan made by the browser's key, billed, the
  merchant's key refused three times, and the charge paused and undone by the subscriber; then the real
  subscribe and account pages reading the recorded plan
- `scripts/web-plan-wallet.mjs`: a plan on the sandbox's contract, subscribed to through its link and paused,
  resumed and undone from the account page with the sandbox's customer key
- `scripts/web-merchant.mjs`: the page for merchants (`#/merchant`) on the reference contract, with stand-ins
  for wallets: a plan and its float made by one press of the merchant's wallet, the subscribe link and the
  button's tag, a customer who subscribes through the link with one press and pays into an account, a second
  who pays from the wallet through the purse, a signature declined in the middle and a reload in the middle
  after which the page goes on from the step that is left, one press that bills both, one that frees what the
  charges earned and takes it out, and in the next period the second customer's budget, stop switch and an
  allowance at zero each refusing the bill by name; about twenty minutes
- `scripts/web-mainnet.mjs`: the mainnet page (`#/mainnet`): that it asks no wallet for anything while no plan is
  recorded there, and its five steps rehearsed against testnet with a stand-in for the wallet

Four pages work without the sandbox, for any Berth contract on testnet: `#/audit/<contract id>`,
`#/pay/<W address>`, `#/subscribe/<merchant W address>?price=..&every=..` and `#/account/<W address>`.
`#/mine` shows what a connected wallet, or the test key of the browser, is subscribed to on the reference
contract, and `#/merchant` is where a merchant's wallet makes a plan, gets its link, bills and takes income out. For
example http://localhost:5173/#/audit/ followed by the contract id from the README.

`npm run web:build` produces a static site in `apps/web/dist` that can be hosted anywhere. The workflow
`.github/workflows/pages.yml` publishes it to GitHub Pages; it runs only when started by hand.

## Tests

```
npm test             # SDK, attester, audit, biller, command line, plan links, button tag, the merchant's page, the steps of a subscription: 300 tests, no network
cargo test           # contracts: 184 tests, about three minutes once built (two property tests take most of it)
```

## If something fails

- `friendbot answered 5xx` or a timeout: the testnet faucet or RPC is briefly unavailable. Run it again.
- `fetch failed` at the first step, `== Keys`: this machine reaches the internet through a proxy, and Node does
  not use the proxy settings of the system by itself. Set `NODE_USE_ENV_PROXY=1` (Node 22.21 or newer) and run it
  again; in PowerShell, `$env:NODE_USE_ENV_PROXY='1'`.
- `getEvents failed`: the public RPC limits request rates. Wait a few seconds and run it again.
- The reference deployment in the README is gone, and `npm run verify` prints `?` and `FAIL` lines for the
  contract and every transaction: testnet was reset.
  `npm run demo` creates a new deployment and `npm run berth -- verify .berth/record.json` checks it.

## Working on the code

- The contract is in `contracts/berth/src` and the contract behind drop addresses in `contracts/drop/src`. After
  changing either run `npm run bindings`, which rebuilds both, regenerates `packages/sdk/src/bindings.ts` and
  copies the wasm files into `packages/cli/wasm` (and the drop into `contracts/drop/wasm`, which the contract
  tests read).
- The plan a merchant binds itself with is in `contracts/plan/src`. It imports the built Berth contract from
  `packages/cli/wasm/berth.wasm`, and `npm run bindings` copies its own wasm there too. After changing it, upload
  it and run it on testnet with `OUT=packages/cli/plan.json node scripts/plan.mjs`, then put the hash that run
  prints into `apps/web/src/plan-code.ts`, and make the standing plan of the site's first card again with
  `node scripts/story.mjs`, which writes `apps/web/src/story.ts`. Its property test is
  `contracts/plan/src/prop.rs`; `BERTH_CASES=1500 cargo test -p berth-plan prop` runs 1,500 sequences
  (about ten minutes), an ordinary `cargo test` runs 64.
- The purse that pays a subscription from the subscriber's wallet is in `contracts/purse/src`. It imports the
  built Berth and plan contracts from `packages/cli/wasm`, and `npm run bindings` copies its own wasm there too.
  After changing it, upload it, make a purse for the reference contract and run it on testnet with
  `OUT=packages/cli/purse.json node scripts/purse.mjs`, then put the purse and the hash that run prints into
  `apps/web/src/reference.ts`. `npm run verify:purse` checks that record. Its property test is
  `contracts/purse/src/prop.rs`, run the same way with `-p berth-purse`. A new plan code means a new purse
  build too, because the purse imports the plan's wasm.
- `npm run format` formats the TypeScript, `cargo fmt` the Rust.
- To make a run of the demo the reference deployment: `node scripts/reference.mjs .berth/record.json`. It writes
  `packages/cli/reference.json`, the table in `docs/DEPLOYMENTS.md` with the fee each transaction paid (read from Horizon),
  the two tables on cost and the contract the landing page reads.
  Then `node scripts/shared-demo.mjs` opens the shared demo accounts of the landing page on that deployment and
  writes `apps/web/src/shared-demo.ts`; the shop key in that file is a public testnet key on purpose, the
  first of two exceptions to the last line of this list.
- `scripts/daily-key.mjs` holds the second: the testnet key the daily job sends its bills with, written once
  by `scripts/daily-plan.mjs`. A bill can be sent by anyone and does the same whoever sends it, so the key
  holds no right over the plan or anyone's money and only pays the network's fees.
- `packages/cli/mainnet.json` records the mainnet deployment and `npm run verify:mainnet` checks it, reading
  only. Nothing in this repository sends to mainnet unless `--network mainnet` is given, or
  `scripts/mainnet-plan.mjs` is run with `--send`, a key and `--max-total`. Without `--send` that script only
  simulates and prints fees. It makes the one plan the site's page `#/mainnet` uses and writes
  `packages/cli/mainnet-plan.json`, `apps/web/src/mainnet-plan.ts` and the marked passage of
  `docs/DEPLOYMENTS.md`; while that record is absent the page offers nothing and `verify:mainnet` and `judge`
  pass without it.
- On mainnet only a wallet the visitor connected signs. Every place in `apps/web` that signs with a key of the
  site's own calls `localKeyMaySign` first (`apps/web/src/places.ts`); `apps/web/test/places.test.ts` holds
  that, and which files may hold a key at all. `scripts/web-mainnet.mjs` runs the mainnet page on testnet.
- Never commit anything under `.berth/` or any `*.secret` file, and no key anywhere else but the two public
  testnet keys named above.
