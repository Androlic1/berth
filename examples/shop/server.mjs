// A web shop in one file: every order gets its own Berth invoice, the buyer
// pays its deposit address with a plain transfer, and the order is confirmed by a
// signed notice, never by anything the browser says.
//
// Every order has two addresses. A payment to the W... address is confirmed
// by the deployment's attesters. A payment to the drop address needs nobody:
// this server sees it waiting and collects it, as anyone could.
//
//   BERTH_CONTRACT=C...  BERTH_SECRET=S...  MERCHANT_ACCOUNT=1  node server.mjs
//
// BERTH_SECRET is the key that owns the merchant account. Here it only ever
// signs `create_invoice`. Optional: PAY_PAGE (default http://localhost:5173/),
// PORT (default 8788), WEBHOOK_SECRET (default: a new one at every start).
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Keypair } from '@stellar/stellar-sdk';
import { Notifier, verifyNotice } from '@berth/attester';
import {
  Berth,
  InvoiceStatus,
  TESTNET,
  fromUnits,
  invoiceLabel,
  latestLedger,
  nativeToken,
  toUnits,
} from '@berth/sdk';

if (!process.env.BERTH_CONTRACT || !process.env.BERTH_SECRET) {
  console.error('set BERTH_CONTRACT and BERTH_SECRET, see README.md');
  process.exit(1);
}
const PORT = Number(process.env.PORT ?? 8788);
const PAY_PAGE = process.env.PAY_PAGE ?? 'http://localhost:5173/';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? randomBytes(32).toString('hex');
const MERCHANT = BigInt(process.env.MERCHANT_ACCOUNT ?? '1');
const TOKEN = nativeToken(TESTNET);
/** How long a buyer has to pay. After it the contract sends a payment back. */
const EXPIRY_SECONDS = 15 * 60;
/** Orders waiting for payment at one time. Each one cost the shop a transaction. */
const MAX_OPEN_ORDERS = 100;
const key = Keypair.fromSecret(process.env.BERTH_SECRET);
const berth = new Berth({ contractId: process.env.BERTH_CONTRACT, network: TESTNET }).as(key);

const PRODUCTS = [
  { id: 'sticker', name: 'Holo sticker pack', blurb: 'Six stickers that survive a dishwasher.', price: '1' },
  { id: 'mug', name: 'Night-shift mug', blurb: 'Black outside, cyan inside, 350 ml.', price: '2.5' },
  { id: 'tee', name: 'Ledger tee', blurb: 'Heavy cotton, one small print on the chest.', price: '5' },
  { id: 'lamp', name: 'Neon desk lamp', blurb: 'A magenta tube on a concrete base.', price: '12' },
];

/** Orders by their id, and the same orders by the id of their invoice. Kept in memory. */
const orders = new Map();
const byInvoice = new Map();
/** `berth-delivery` ids already handled. A notice is delivered at least once. */
const handled = new Set();

/** What the browser may know about an order. */
function view(order) {
  // The contract stops settling an invoice at its expiry, so the page can
  // say so without waiting for an event that only a late payment causes.
  const expired = order.status === 'pending' && Date.now() > order.expiresAt;
  return {
    id: order.id,
    product: order.product,
    name: order.name,
    price: order.price,
    status: expired ? 'expired' : order.status,
    invoice: order.invoice,
    address: order.address,
    dropAddress: order.dropAddress,
    payPage: PAY_PAGE,
    payUrl: `${PAY_PAGE}#/pay/${order.address}`,
    expiresAt: new Date(order.expiresAt).toISOString(),
    paidAt: order.paidAt,
    paidBy: order.paidBy,
    txHash: order.txHash,
    returned: order.returned,
    held: order.held,
  };
}

// One key sends one transaction per ledger, so invoices are created in turn.
let creating = Promise.resolve();
function createOrder(product) {
  const made = creating.then(async () => {
    const id = `ord-${randomBytes(5).toString('hex')}`;
    const expiresAt = Math.floor(Date.now() / 1000) + EXPIRY_SECONDS;
    const amount = toUnits(product.price);
    // Exact: whatever is paid above the price, or after the order closed,
    // goes back to its sender by itself. The memo ties the invoice to the order.
    const invoice = (
      await berth.createInvoice({
        merchant: MERCHANT,
        token: TOKEN,
        amount,
        expiresAt: BigInt(expiresAt),
        memo: id,
        refundExcess: true,
      })
    ).value;
    const order = {
      id,
      product: product.id,
      name: product.name,
      price: product.price,
      amount,
      status: 'pending',
      invoiceId: invoice.id,
      invoice: invoiceLabel(invoice.id),
      address: invoice.address,
      dropAddress: DROPS ? berth.dropAddress(invoice.id) : undefined,
      expiresAt: expiresAt * 1000,
    };
    orders.set(id, order);
    byInvoice.set(invoice.id.toString(), order);
    console.log(`order ${id}: ${product.price} XLM for ${product.name}, invoice ${order.invoice}`);
    return order;
  });
  creating = made.catch(() => {});
  return made;
}

/**
 * Looks at the drop address of every recent order and collects what has
 * arrived. Collecting needs no permission and decides nothing: the contract
 * credits what the token moved to the invoice the address belongs to. The
 * shop does it because it is the one waiting for the money.
 *
 * The contract cannot see who paid a drop address, so it cannot send
 * anything back by itself. What arrives above the price, or after the order
 * closed, is held with the invoice, and the order page says so. The shop
 * then refunds it with `berth invoice refund`.
 */
async function collectDrops() {
  for (const order of orders.values()) {
    if (!order.dropAddress) continue;
    // Paid and expired orders are still looked at for an hour past their
    // expiry: money sent there late would otherwise wait unseen.
    if (Date.now() > order.expiresAt + 3_600_000) continue;
    try {
      const waiting = await berth.collectable(order.invoiceId, TOKEN);
      // Dust is left where it is. Collecting costs a transaction, and
      // nobody should be able to make the shop pay for one with a stroop.
      if (waiting <= 0n || waiting * 100n < order.amount) continue;
      // The same key creates invoices, and sends one transaction per ledger.
      const collected = creating.then(() => berth.collect(order.invoiceId, TOKEN));
      creating = collected.catch(() => {});
      const { value, hash } = await collected;
      console.log(`order ${order.id}: collected ${fromUnits(value)} XLM from its drop address, ${hash}`);
      const invoice = await berth.invoice(order.invoiceId);
      if (invoice && invoice.status !== InvoiceStatus.Open && invoice.escrow > 0n) {
        order.held = fromUnits(invoice.escrow);
        console.log(
          `order ${order.id}: ${order.held} XLM is held with the invoice (late or extra, sender unknown); ` +
            `refund it with: berth invoice refund ${order.invoice} ${order.held} --to <address>`,
        );
      }
    } catch (error) {
      // Someone else collected first, which is just as good.
      if (error?.errorName !== 'NothingToCollect') {
        console.log(`order ${order.id}: collecting failed, will try again: ${error?.message ?? error}`);
      }
    }
  }
}

/**
 * A notice from the notifier. The signature is the only thing that makes it
 * worth reading; the body alone could have come from anyone.
 */
async function webhook(request, body) {
  const signed = await verifyNotice(WEBHOOK_SECRET, request.headers['berth-signature'], body);
  if (!signed) return [401, { error: 'bad signature' }];
  const delivery = String(request.headers['berth-delivery'] ?? '');
  const notice = JSON.parse(body);
  if (!delivery || delivery !== notice.id)
    return [400, { error: 'berth-delivery does not name this notice' }];
  if (handled.has(delivery)) return [200, { ok: true, duplicate: true }];
  const order =
    notice.contract === berth.contractId ? byInvoice.get(String(notice.data?.invoice)) : undefined;
  if (order) {
    if (notice.type === 'invoice_paid' && order.status !== 'paid') {
      // Belt and braces: the notice is signed, and the ledger must agree.
      // Answering with an error makes the notifier try again later.
      const invoice = await berth.invoice(order.invoiceId);
      if (invoice?.status !== InvoiceStatus.Paid || invoice.amount !== order.amount) {
        return [409, { error: 'the ledger does not show this invoice as paid' }];
      }
      order.status = 'paid';
      order.paidAt = notice.at;
      order.paidBy = notice.id;
      order.txHash = notice.txHash;
      console.log(`order ${order.id}: paid, notice ${notice.id}`);
    } else if (notice.type === 'invoice_closed' && order.status === 'pending') {
      // The contract's status numbers: 2 expired, 3 cancelled.
      order.status = Number(notice.data.status) === 3 ? 'cancelled' : 'expired';
      console.log(`order ${order.id}: ${order.status}`);
    } else if (notice.type === 'invoice_returned') {
      order.returned = fromUnits(toUnits(order.returned ?? '0') + BigInt(notice.data.amount));
      console.log(`order ${order.id}: ${fromUnits(BigInt(notice.data.amount))} XLM went back to the payer`);
    }
  }
  if (handled.size > 100_000) handled.clear();
  handled.add(delivery);
  return [200, { ok: true }];
}

const FILES = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/embed/berth-button.js': ['embed/berth-button.js', 'text/javascript; charset=utf-8'],
};

/** The request body as text, refused when it is larger than anything sent here. */
async function read(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 65_536) throw new Error('the body is too large');
  }
  return body;
}

const server = http.createServer(async (request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  try {
    const path = new URL(request.url, 'http://shop').pathname;
    if (request.method === 'GET' && FILES[path]) {
      const [file, type] = FILES[path];
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
      return response.end(await readFile(new URL(file, import.meta.url)));
    }
    if (request.method === 'GET' && path === '/products') return send(200, PRODUCTS);
    if (request.method === 'POST' && path === '/orders') {
      let wanted;
      try {
        wanted = JSON.parse(await read(request)).product;
      } catch {
        return send(400, { error: 'send JSON: {"product": "<id>"}' });
      }
      const product = PRODUCTS.find((p) => p.id === wanted);
      if (!product) return send(400, { error: 'no such product' });
      const open = [...orders.values()].filter((o) => view(o).status === 'pending').length;
      if (open >= MAX_OPEN_ORDERS) return send(503, { error: 'too many unpaid orders, try again later' });
      return send(201, view(await createOrder(product)));
    }
    if (request.method === 'GET' && path.startsWith('/orders/')) {
      const order = orders.get(path.slice('/orders/'.length));
      return order ? send(200, view(order)) : send(404, { error: 'no such order' });
    }
    if (request.method === 'POST' && path === '/webhook') {
      const body = await read(request);
      let answer;
      try {
        answer = await webhook(request, body);
      } catch (error) {
        answer = [500, { error: String(error?.message ?? error) }];
      }
      return send(...answer);
    }
    send(404, { error: 'not found' });
  } catch (error) {
    send(500, { error: String(error?.message ?? error) });
  }
});

// The key must own the account that is paid, or no invoice can be created.
const account = await berth.account(MERCHANT);
if (account?.owner !== key.publicKey()) {
  console.error(`BERTH_SECRET does not own account ${MERCHANT} of ${berth.contractId}`);
  process.exit(1);
}

// Drop addresses work when the deployment has them turned on.
const DROPS = (await berth.dropCode()) !== undefined;

// The notifier reads the contract's events and posts each one, signed, to
// the webhook above until it is answered with a 2xx. In production it would
// run as its own process (`berth notify run`) and keep its place in a file.
const stop = new AbortController();
const notifier = new Notifier({
  rpcUrl: TESTNET.rpcUrl,
  contractId: berth.contractId,
  url: `http://127.0.0.1:${PORT}/webhook`,
  secret: WEBHOOK_SECRET,
  types: ['invoice_paid', 'invoice_closed', 'invoice_returned'],
  // Only what happens from now on: there are no orders from before.
  startLedger: await latestLedger(TESTNET),
  log: (line) => console.log(`notifier: ${line}`),
});

server.listen(PORT, () => {
  console.log(`shop on http://localhost:${PORT}, paid into account ${MERCHANT} of ${berth.contractId}`);
  notifier.run(4_000, stop.signal);
  if (DROPS) void collectLoop();
});
async function collectLoop() {
  while (!stop.signal.aborted) {
    await collectDrops().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 4_000));
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stop.abort();
    server.close();
    process.exit(0);
  });
}
