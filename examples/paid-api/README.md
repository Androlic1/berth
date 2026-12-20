# A paid API for programs

`server.mjs` sells an HTTP endpoint for a fixed price per call. `client.mjs`
is a program with a budget that buys from it. Neither needs a card, an
account with the other, or a signature per call.

How it works:

1. Without payment the server answers `402 Payment Required` and says how to
   pay: the contract, the merchant account and the price.
2. The client opens an account in the contract, puts money in it and
   subscribes to the merchant account with a limit it chooses, for example
   0.2 XLM per hour. That is the only transaction it ever signs.
3. Each call carries the subscription's name and a short proof signed by the
   account owner. The server checks the proof and asks the contract how much
   it may still take. If the price fits, it serves the call.
4. Every 15 seconds the server takes what it served, in one `charge` per
   subscription. The contract refuses anything above the limit, so a server
   that miscounts, or is compromised, still cannot overcharge.
5. When the limit is used up the server answers 402 again until the next
   period.

Run it against any deployment. With the keys `berth demo` leaves behind:

    npm run build
    cd examples/paid-api
    BERTH_CONTRACT=C... BERTH_SECRET=$(cat ../../.berth/keys/demo-merchant.secret) node server.mjs
    BERTH_CONTRACT=C... CLIENT_SECRET=$(cat ../../.berth/keys/demo-partner.secret) node client.mjs

What the server risks: calls it served between two rounds are lost if the
caller cancels or empties the account first. Shorten `SETTLE_MS` to risk
less. What the caller risks: nothing beyond the limit it set.

The proof is good for a minute and is not tied to one request, so whoever
sees it can make calls on the caller's limit until it expires. Serve this
over HTTPS, as you would any bearer credential. The damage is bounded by
the limit either way.

If the network is too busy to take a charge, or refuses it because the same key sent something else in that
moment, the charge is tried again a few times and otherwise goes into the next round; nothing was sent, so
nothing is watched for. Give the server a key of its own if another program writes for the merchant too.

If the answer to a charge is lost on the way, the server watches the ledger for as long as that transaction
could still be applied, five minutes, before it decides whether to charge again. Calls on that subscription are
still served meanwhile, counted against the same limit. If the contract refuses a charge because more was served
than the limit now allows, the server takes what is still allowed and writes off the rest.

The server's count is kept in memory. Stop it with Ctrl-C and it charges
what is owed before it exits; kill it and the calls since the last round
were free.
