# Running Berth

Notes for anyone, person or agent, who has just cloned this repository and wants to see it work.

## Requirements

- Node 22.12 or newer and npm. Nothing else for the demos.
- Network access to `soroban-testnet.stellar.org` and `friendbot.stellar.org`.
- Rust (stable) only for `cargo test`. The Stellar CLI only for `npm run bindings`.

No secret, key or environment variable is needed. Every demo creates its own keys and funds them from the
testnet faucet.

## How to run

```
npm install
npm run demo
```

`npm run demo` builds the TypeScript packages and runs the whole flow against testnet with fresh keys. It takes
about three minutes and ends with the line `OK: nothing contradicts the ledger`. Exit code 0 means every step did
what it should; a failed audit exits with 2.

It writes the deployment and its keys to `.berth/` in the repository root, which is ignored by git. After it, these
work without further setup:

```
npm run berth -- info
npm run berth -- deposits
npm run berth -- audit
npm run berth -- account show 1
npm run berth -- help
```

To act as one of the demo's keys, add `--as demo-merchant`, `--as demo-customer`, `--as demo-admin`,
`--as demo-attester-a`, `--as demo-attester-b` or `--as demo-partner`. For example:

```
npm run berth -- invoice create --merchant 1 --amount 5 --memo test --as demo-merchant
npm run berth -- pay <the W address it prints> 5 --as demo-customer
npm run berth -- attest once --as demo-attester-a
npm run berth -- attest once --as demo-attester-b
npm run berth -- invoice show 1-3
```

The demo leaves account 1 (merchant) with a rule that gives 20% of its income to account 2 (partner), account 3
(customer) with money in it, and one cancelled subscription. To try the newer features by hand:

```
npm run berth -- rule show 1
npm run berth -- subscribe 3 --merchant 1 --limit 2 --every 1d --as demo-customer
npm run berth -- charge 3 2 1.5 --as demo-merchant
npm run berth -- subscription show 3 2
npm run berth -- invoice create --merchant 1 --amount 5 --exact --as demo-merchant
npm run berth -- notify once --url http://localhost:9000/hook --secret anything
```

A payment with no attester, through a drop address:

```
npm run berth -- address 1                  # prints the W address and the drop address of account 1
npm run berth -- pay <the drop address> 3 --as demo-customer
npm run berth -- collect 1 --as demo-partner    # any key may collect; the money goes to account 1
```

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

Serves the sandbox on http://localhost:5173. Press "Start the sandbox"; setup takes about half a minute. To check
it without a person, see `scripts/web-walkthrough.mjs`, which drives the page with Playwright through the whole
flow, in XLM and in the sandbox's test USDC, and prints `PASSED`.

Two pages work without the sandbox, for any Berth contract on testnet: `#/audit/<contract id>` and
`#/pay/<W address>`. For example http://localhost:5173/#/audit/ followed by the contract id from the README.

`npm run web:build` produces a static site in `apps/web/dist` that can be hosted anywhere. The workflow
`.github/workflows/pages.yml` publishes it to GitHub Pages; it runs only when started by hand.

## Tests

```
npm test             # SDK, attester, audit, command line: 114 tests, no network
cargo test           # contract: 77 tests, about a minute
```

## If something fails

- `friendbot answered 5xx` or a timeout: the testnet faucet or RPC is briefly unavailable. Run it again.
- `fetch failed` at the first step, `== Keys`: this machine reaches the internet through a proxy, and Node does
  not use the proxy settings of the system by itself. Set `NODE_USE_ENV_PROXY=1` (Node 22.21 or newer) and run it
  again; in PowerShell, `$env:NODE_USE_ENV_PROXY='1'`.
- `getEvents failed`: the public RPC limits request rates. Wait a few seconds and run it again.
- The reference deployment in the README is gone: testnet was reset. `npm run demo` creates a new one.

## Working on the code

- The contract is in `contracts/berth/src` and the contract behind drop addresses in `contracts/drop/src`. After
  changing either run `npm run bindings`, which rebuilds both, regenerates `packages/sdk/src/bindings.ts` and
  copies the wasm files into `packages/cli/wasm` (and the drop into `contracts/drop/wasm`, which the contract
  tests read).
- `npm run format` formats the TypeScript, `cargo fmt` the Rust.
- Never commit anything under `.berth/` or any `*.secret` file.
