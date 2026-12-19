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
about two minutes and ends with the line `OK: nothing contradicts the ledger`. Exit code 0 means every step did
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
`--as demo-attester-a` or `--as demo-attester-b`. For example:

```
npm run berth -- invoice create --merchant 1 --amount 5 --memo test --as demo-merchant
npm run berth -- pay <the W address it prints> 5 --as demo-customer
npm run berth -- attest once --as demo-attester-a
npm run berth -- attest once --as demo-attester-b
npm run berth -- invoice show 1-2
```

## The browser demo

```
npm run web
```

Serves the sandbox on http://localhost:5173. Press "Start the sandbox"; setup takes about twenty seconds. To check
it without a person, see `scripts/web-walkthrough.mjs`, which drives the page with Playwright and prints `PASSED`.

`npm run web:build` produces a static site in `apps/web/dist` that can be hosted anywhere.

## Tests

```
npm test             # SDK, attester, audit, command line: 45 tests, no network
cargo test           # contract: 48 tests, about a minute
```

## If something fails

- `friendbot answered 5xx` or a timeout: the testnet faucet or RPC is briefly unavailable. Run it again.
- `getEvents failed`: the public RPC limits request rates. Wait a few seconds and run it again.
- The reference deployment in the README is gone: testnet was reset. `npm run demo` creates a new one.

## Working on the code

- The contract is in `contracts/berth/src`. After changing its interface run `npm run bindings`, which rebuilds the
  contract, regenerates `packages/sdk/src/bindings.ts` and copies the wasm into `packages/cli/wasm`.
- `npm run format` formats the TypeScript, `cargo fmt` the Rust.
- Never commit anything under `.berth/` or any `*.secret` file.
