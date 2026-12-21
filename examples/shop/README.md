# A web shop: Berth as checkout for Stellar

`server.mjs` is a small shop. Every order gets its own Berth invoice, and
with it its own deposit address. The buyer pays that address with an
ordinary transfer from a wallet: no memo, no contract call. The order is
confirmed when the shop receives a signed notice that the contract settled
the invoice.

How it works:

1. The page (`public/index.html`) lists the products. "Buy" sends
   `POST /orders {"product": "tee"}`.
2. The server creates an exact invoice for the price, with the order id as
   its memo and an expiry in 15 minutes, and answers with the invoice's `W...`
   address and a link to the pay page: `<PAY_PAGE>#/pay/<W address>`.
3. The buyer pays. The page asks `GET /orders/<id>` every few seconds.
4. Attesters report the payment and the contract settles the invoice. The
   notifier, which here runs inside the server, posts the `invoice_paid`
   event to `POST /webhook`, signed with `WEBHOOK_SECRET`.
5. The webhook checks the signature, ignores a delivery it has already
   handled, asks the contract whether the invoice really is paid, and only
   then marks the order paid. The page turns green.

Because the invoice is exact, whatever a buyer pays to that address above
the price, or after the order expired or was cancelled, goes back to the
wallet it came from in the transaction that credits it. For such payments the
shop never has to refund by hand.

## With no attester at all

Every order also has a drop address, shown on the order next to the `W...`
address. A payment to it needs no attester: the token holds the money at an
address that belongs to that one invoice, and anyone can call `collect` to
bring it in, at which point the contract credits exactly what arrived. The
server looks at the drop addresses of its recent orders every few seconds
and collects what it finds, because it is the one waiting for the money. The
order is then confirmed by the same signed notice as any other.

A shop that only hands out drop addresses does not depend on attesters for
anything. The price is that the contract does not learn who paid, so it
cannot send anything back by itself. A payment through a drop address counts
when it is collected; what arrives above the price, or is collected after
the order closed, is held with the invoice. The server keeps collecting for
an hour past an order's expiry, the order page tells the buyer how much is
held, and the server's log prints the `berth invoice refund` command that
returns it. Amounts under a hundredth of the price are left at the drop, so
nobody can make the shop pay for a transaction with a stroop.

## Run it

Against any deployment. With the keys `berth demo` leaves behind, from the
repository root:

    npm run demo          # once: deploys a contract, prints its id, leaves keys in .berth/
    npm run web           # in a second terminal: the pay page on http://localhost:5173
    cd examples/shop
    BERTH_CONTRACT=C... BERTH_SECRET=$(cat ../../.berth/keys/demo-merchant.secret) node server.mjs

Open http://localhost:8788, buy something and press "Pay with Stellar". To
pay without a wallet, and to do what the attesters of a real deployment do
all the time:

    npm run berth -- pay <the W address on the page> 5 --as demo-customer
    npm run berth -- attest once --as demo-attester-a
    npm run berth -- attest once --as demo-attester-b

Settings, all optional except the first two: `BERTH_CONTRACT`,
`BERTH_SECRET` (the key that owns the merchant account), `MERCHANT_ACCOUNT`
(default 1), `PAY_PAGE` (where the web app is hosted, default
`http://localhost:5173/`), `PORT` (default 8788), `WEBHOOK_SECRET` (default:
a new random one at every start).

## Test it

    npm run build
    node examples/shop/e2e.mjs

Takes about two minutes and needs nothing but the network. It makes its own
keys, deploys a fresh contract with two attesters and a 1% fee, starts the
server, buys a product over HTTP, pays 0.5 XLM too much with a plain
transfer and runs the attesters. It fails unless the order stays pending
until the signed notice arrives, forged and stale notices are refused, a
signed notice the ledger contradicts confirms nothing, a replayed delivery
changes nothing, the 0.5 XLM is back with the payer, and the audit of the
contract passes. Then, with the attesters stopped, it pays a second order
to its drop address and checks that the shop collects it and the order is
confirmed. It ends with `PASSED: 40 checks` and exit code 0.

## The pay button

`embed/berth-button.js` works on any site, with no dependency and no build
step:

    <a data-berth-pay="W..." data-berth-page="https://your-berth-app.example/">Pay 5 XLM</a>
    <script src="berth-button.js"></script>

Every such element becomes a button that opens the pay page for that
address in a small window, or in a new tab if the browser blocks windows.
For elements added later, call `BerthButton.scan()`; the shop page does
that when an order is created. The button is only a link. It moves no money
and proves nothing to your server.

## The integration in ten lines

    // 1. An invoice per order. `berth` is `new Berth({ contractId, network }).as(merchantKey)`.
    const { value: invoice } = await berth.createInvoice({
      merchant: 1n, token: nativeToken(TESTNET), amount: toUnits('5'), memo: orderId, refundExcess: true,
    });
    // 2. Show the buyer where to pay.
    const payUrl = `${PAY_PAGE}#/pay/${invoice.address}`;
    // 3. Confirm the order from the signed notice. `body` is the raw request body.
    if (!(await verifyNotice(WEBHOOK_SECRET, request.headers['berth-signature'], body))) return refuse(401);
    const notice = JSON.parse(body);
    if (notice.type === 'invoice_paid' && notice.data.invoice === invoice.id.toString()) markPaid(orderId);

Run the notifier next to it: `berth notify run --url https://shop.example/webhook --secret ...`,
or `new Notifier({...}).run(4000)` as `server.mjs` does.

## Limits

- Testnet only, and prices are in test XLM. Nothing here has been audited.
- Orders, and the list of deliveries already handled, are kept in memory. A
  restart forgets them, and the notifier inside the server then starts from
  the current ledger, so a payment that settles while the server is down is
  not noticed. A real shop keeps orders in a database and runs the notifier
  as its own process with a state file (`berth notify run`), which misses nothing.
- For payments to the `W...` address someone has to run attesters for the
  contract. Until enough of them have reported a payment, the order stays
  pending. The server does not run one. Payments to the drop address need
  none; the server collects them itself, with the key that creates invoices.
- An order is only shown as expired by the clock. The contract decides at the
  moment a payment is credited, not when it was sent: a payment sent in the
  last seconds can be credited after the expiry, and then it goes back to the
  payer and the order stays unpaid. Through the drop address the same payment
  is held with the invoice instead, for the shop to refund.
- Every order costs the shop one transaction, and anyone can press "Buy".
  The server stops at 100 unpaid orders and creates one invoice per ledger;
  a real shop needs a proper rate limit, and would cancel abandoned invoices.
- A returned overpayment needs a sender the contract can pay back. That
  holds for payments from ordinary wallets.
- The pay page is the Berth web app, hosted wherever `PAY_PAGE` says. The
  shop only links to it. The page is served over plain HTTP here; put it
  behind HTTPS before anyone but you uses it.
- The UI was checked in Chromium at 360 and 1200 pixels wide, not in other
  browsers.
