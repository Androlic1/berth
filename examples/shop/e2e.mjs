// Proves the shop end to end on testnet, with no manual step: `node e2e.mjs`.
// Takes about two minutes.
//
// It makes its own keys and funds them from the faucet, deploys a fresh
// Berth with two attesters that must agree and a 1% fee, starts server.mjs,
// buys something over HTTP, pays the invoice with a plain transfer that is
// 0.5 XLM too much, and runs the attesters. It fails unless the order is
// confirmed by the signed notice and by nothing else, the 0.5 XLM came back
// to the payer, and the contract's books pass the audit.
//
// Nothing is written to disk: the keys live in this process and hold test
// XLM only.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { Attester, audit, signNotice, toNotice } from '@berth/attester';
import {
  Berth,
  InvoiceStatus,
  TESTNET,
  deployBerth,
  enableDrops,
  fromUnits,
  fundWithFriendbot,
  latestLedger,
  nativeToken,
  parseDepositAddress,
  payToAddress,
  scanContractEvents,
  tokenBalance,
  toUnits,
  uploadWasm,
} from '@berth/sdk';

const network = TESTNET;
const xlm = nativeToken(network);
const started = Date.now();
const log = (...text) =>
  console.log(`[${String(Math.round((Date.now() - started) / 1000)).padStart(3)}s]`, ...text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checks = 0;
const failures = [];
function check(what, ok, detail = '') {
  checks += 1;
  if (!ok) failures.push(what);
  log(ok ? '  ok  ' : '  FAIL', what, detail);
}

/** The public RPC and the faucet refuse a request now and then. */
async function retry(what, fn, tries = 8) {
  for (let i = 0; ; i += 1) {
    try {
      return await fn();
    } catch (error) {
      if (i + 1 >= tries) throw new Error(`${what}: ${error.message}`);
      await sleep(2000 * (i + 1));
    }
  }
}

let shop;
async function main() {
  // ---- keys and a fresh contract ------------------------------------------
  const names = ['admin', 'attester-a', 'attester-b', 'merchant', 'payer'];
  const keys = Object.fromEntries(names.map((name) => [name, Keypair.random()]));
  await Promise.all(
    names.map((name) =>
      retry(`faucet for ${name}`, () => fundWithFriendbot(network, keys[name].publicKey())),
    ),
  );
  log(`funded ${names.length} new keys`);

  // Everything this run reads from the ledger starts here, which keeps the reads small.
  const startLedger = await retry('latest ledger', () => latestLedger(network));
  const wasm = readFileSync(new URL('../../packages/cli/wasm/berth.wasm', import.meta.url));
  const { wasmHash } = await retry('upload', () => uploadWasm({ network, deployer: keys.admin, wasm }));
  const deployed = await deployBerth({
    network,
    deployer: keys.admin,
    wasmHash,
    admin: keys.admin.publicKey(),
    attesters: [keys['attester-a'].publicKey(), keys['attester-b'].publicKey()],
    config: { threshold: 2, fee_bps: 100 },
  });
  const berth = new Berth({ contractId: deployed.contractId, network });
  log('contract', deployed.contractId);
  await retry('drops', () =>
    enableDrops({
      network,
      admin: keys.admin,
      contractId: deployed.contractId,
      wasm: readFileSync(new URL('../../packages/cli/wasm/berth_drop.wasm', import.meta.url)),
    }),
  );
  const merchant = (await berth.as(keys.merchant).openAccount()).value;
  log(`merchant account ${merchant}`);

  // ---- the shop -------------------------------------------------------------
  const port = await freePort();
  const secret = randomBytes(24).toString('hex');
  const base = `http://127.0.0.1:${port}`;
  shop = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
    env: {
      ...process.env,
      BERTH_CONTRACT: deployed.contractId,
      BERTH_SECRET: keys.merchant.secret(),
      MERCHANT_ACCOUNT: merchant.toString(),
      PAY_PAGE: 'http://localhost:5173/',
      PORT: String(port),
      WEBHOOK_SECRET: secret,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    shop.once('exit', (code) => reject(new Error(`server.mjs stopped with code ${code}`)));
    const print = (chunk) => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        log('  shop |', line);
        if (line.startsWith('shop on ')) resolve();
      }
    };
    shop.stdout.on('data', print);
    shop.stderr.on('data', print);
  });
  await ready;

  const get = async (path) => {
    const response = await fetch(base + path);
    return {
      status: response.status,
      type: response.headers.get('content-type'),
      text: await response.text(),
    };
  };
  const orderNow = async (id) => JSON.parse((await get(`/orders/${id}`)).text);
  /** Posts to the shop's webhook the way the notifier does. */
  const hook = async (body, headers) => {
    const response = await fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
    return { status: response.status, body: await response.json() };
  };

  log('the shop serves its page');
  const page = await get('/');
  check('GET / is the shop page', page.status === 200 && page.type.startsWith('text/html'));
  const script = await get('/embed/berth-button.js');
  check(
    'GET /embed/berth-button.js is the button script',
    script.status === 200 && /data-berth-pay/.test(script.text),
  );
  const products = JSON.parse((await get('/products')).text);
  check('GET /products lists 3 or 4 products', products.length >= 3 && products.length <= 4);

  // ---- two orders: one to pay, one that nobody pays ---------------------------
  log('creating orders over HTTP');
  const create = async (product) => {
    const response = await fetch(`${base}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product }),
    });
    return { status: response.status, order: await response.json() };
  };
  const product = products.find((p) => p.id === 'tee') ?? products[0];
  const price = toUnits(product.price);
  const made = await create(product.id);
  const order = made.order;
  const unpaid = (await create(products[0].id)).order;
  check('POST /orders answers 201 with a pending order', made.status === 201 && order.status === 'pending');
  check('an unknown product is refused', (await create('yacht')).status === 400);
  check(
    'the pay link is PAY_PAGE#/pay/<W address>',
    order.payUrl === `http://localhost:5173/#/pay/${order.address}` && /^W[A-Z2-7]{68}$/.test(order.address),
    order.payUrl,
  );
  const parsed = parseDepositAddress(order.address);
  const invoiceId = parsed.id;
  const invoice = await berth.invoice(invoiceId);
  const minutes = Number(invoice.expires_at) - Math.floor(Date.now() / 1000);
  check('the address belongs to the deployed contract', parsed.contractId === berth.contractId);
  check('the invoice asks for the price', invoice.amount === price && invoice.merchant === merchant);
  check('the invoice is exact (refund_excess)', invoice.refund_excess === true);
  check('the invoice memo is the order id', invoice.memo === order.id, invoice.memo);
  check('the invoice expires in 15 minutes', minutes > 13 * 60 && minutes <= 15 * 60, `${minutes} s left`);

  // ---- pay 0.5 XLM too much, with a plain transfer ------------------------------
  const extra = toUnits('0.5');
  const payHash = await retry('payment', () =>
    payToAddress({ network, signer: keys.payer, token: xlm, to: order.address, amount: price + extra }),
  );
  log(`payer sent ${fromUnits(price + extra)} XLM to the invoice address: ${payHash}`);
  const afterPaying = await tokenBalance(network, xlm, keys.payer.publicKey());

  // The money is in the contract, but no attester has reported it. The
  // notifier makes two rounds in this time and must find nothing to say.
  await sleep(10_000);
  check(
    'paid but not yet credited: the order is still pending',
    (await orderNow(order.id)).status === 'pending',
  );

  // ---- forged notices ---------------------------------------------------------------
  log('forged notices');
  const claim = (id, target) =>
    JSON.stringify({
      id,
      type: 'invoice_paid',
      contract: berth.contractId,
      ledger: 1,
      txHash: '00'.repeat(32),
      at: new Date().toISOString(),
      data: { invoice: parseDepositAddress(target.address).id.toString(), merchant: merchant.toString() },
    });
  const now = Math.floor(Date.now() / 1000);
  const forged = claim('forged-1', order);
  const unsigned = await hook(forged, { 'berth-delivery': 'forged-1' });
  check('a notice without a signature is refused', unsigned.status === 401);
  const wrongKey = await hook(forged, {
    'berth-delivery': 'forged-1',
    'berth-signature': await signNotice('not-the-secret', now, forged),
  });
  check('a notice signed with another secret is refused', wrongKey.status === 401);
  const altered = await hook(forged, {
    'berth-delivery': 'forged-1',
    'berth-signature': await signNotice(secret, now, claim('forged-1', unpaid)),
  });
  check('a signature for a different body is refused', altered.status === 401);
  const stale = await hook(forged, {
    'berth-delivery': 'forged-1',
    'berth-signature': await signNotice(secret, now - 3600, forged),
  });
  check('a signature from an hour ago is refused', stale.status === 401);
  check('after the forgeries the order is still pending', (await orderNow(order.id)).status === 'pending');
  // Even the right secret cannot confirm what the ledger does not show.
  const lie = claim('lie-1', unpaid);
  const lied = await hook(lie, {
    'berth-delivery': 'lie-1',
    'berth-signature': await signNotice(secret, now, lie),
  });
  check(
    'a signed notice the ledger contradicts confirms nothing',
    lied.status === 409,
    `HTTP ${lied.status}`,
  );
  check('the unpaid order is still pending', (await orderNow(unpaid.id)).status === 'pending');

  // ---- the attesters report the payment -----------------------------------------------
  log('attesters at work');
  const attesters = ['attester-a', 'attester-b'].map(
    (name) => new Attester({ berth: berth.as(keys[name]), tokens: [xlm], startLedger, log: () => {} }),
  );
  let onLedger;
  for (let round = 0; round < 12; round += 1) {
    for (const attester of attesters) await retry('attester round', () => attester.round());
    onLedger = await berth.invoice(invoiceId);
    if (onLedger.status === InvoiceStatus.Paid) break;
    await sleep(3000);
  }
  check('the contract settled the invoice', onLedger.status === InvoiceStatus.Paid);

  // ---- the order is confirmed by the notice ---------------------------------------------
  let paid;
  for (let waited = 0; waited < 60_000; waited += 2000) {
    paid = await orderNow(order.id);
    if (paid.status === 'paid' && paid.returned) break;
    await sleep(2000);
  }
  check('the order is paid', paid.status === 'paid');
  const events = (
    await retry('events', () =>
      scanContractEvents({ rpcUrl: network.rpcUrl, contractId: berth.contractId, startLedger }),
    )
  ).decoded;
  const paidEvent = events.find((e) => e.name === 'invoice_paid' && e.id === paid.paidBy);
  check(
    'it was confirmed by the notice of the invoice_paid event on the ledger',
    paidEvent !== undefined && paidEvent.txHash === paid.txHash && BigInt(paidEvent.topics[0]) === invoiceId,
    `notice ${paid.paidBy}`,
  );

  // ---- the overpayment came back -------------------------------------------------------------
  const returnedEvent = events.find(
    (e) => e.name === 'invoice_returned' && BigInt(e.topics[0]) === invoiceId,
  );
  const afterReturn = await tokenBalance(network, xlm, keys.payer.publicKey());
  check('the contract returned 0.5 XLM', BigInt(returnedEvent?.data?.amount ?? 0) === extra);
  check(
    'the payer has exactly 0.5 XLM more than right after paying',
    afterReturn - afterPaying === extra,
    `${fromUnits(afterPaying)} -> ${fromUnits(afterReturn)} XLM`,
  );
  check(
    'the shop tells the buyer about it',
    paid.returned === fromUnits(extra),
    `returned: ${paid.returned}`,
  );
  const fee = price / 100n;
  const income = await berth.balance(merchant, xlm);
  check(
    'the merchant account holds the price less the 1% fee',
    income === price - fee,
    `${fromUnits(income)} XLM`,
  );
  check(
    'the invoice holds nothing',
    onLedger.escrow === 0n && (await berth.invoice(invoiceId)).received === price,
  );

  // ---- the same delivery again ------------------------------------------------------------------
  log('replayed delivery');
  const before = JSON.stringify(paid);
  const again = JSON.stringify(toNotice(berth.contractId, paidEvent));
  const replay = await hook(again, {
    'berth-delivery': paid.paidBy,
    'berth-signature': await signNotice(secret, Math.floor(Date.now() / 1000), again),
  });
  check(
    'a replayed delivery is acknowledged as a duplicate',
    replay.status === 200 && replay.body.duplicate === true,
  );
  check('and changes nothing', JSON.stringify(await orderNow(order.id)) === before);
  check('the order nobody paid is still pending', (await orderNow(unpaid.id)).status === 'pending');
  check('an unknown order is 404', (await get('/orders/ord-nothing')).status === 404);

  // ---- an order paid with no attester at all -----------------------------------------------------
  // The attesters above have stopped. The second order is paid to its drop
  // address; the shop collects it itself and the same signed notice confirms it.
  log('drop address: paid with no attester');
  const dropInvoice = parseDepositAddress(unpaid.address).id;
  check(
    'the order has a drop address, the one the contract derives',
    typeof unpaid.dropAddress === 'string' &&
      unpaid.dropAddress === (await berth.dropAddressOnLedger(dropInvoice)),
    unpaid.dropAddress,
  );
  const unpaidPrice = toUnits(unpaid.price);
  await retry('drop payment', () =>
    payToAddress({ network, signer: keys.payer, token: xlm, to: unpaid.dropAddress, amount: unpaidPrice }),
  );
  let dropPaid;
  for (let waited = 0; waited < 90_000; waited += 2000) {
    dropPaid = await orderNow(unpaid.id);
    if (dropPaid.status === 'paid') break;
    await sleep(2000);
  }
  check('the order paid through its drop address is paid', dropPaid.status === 'paid');
  const dropState = await berth.invoice(dropInvoice);
  check(
    'the contract settled its invoice, with no attester involved',
    dropState.status === InvoiceStatus.Paid && dropState.received === unpaidPrice,
  );
  check('nothing is left at the drop address', (await berth.collectable(dropInvoice, xlm)) === 0n);
  check(
    'the merchant account holds both prices less the 1% fee',
    (await berth.balance(merchant, xlm)) === price - fee + unpaidPrice - unpaidPrice / 100n,
    `${fromUnits(await berth.balance(merchant, xlm))} XLM`,
  );

  // More money to the drop address of an order that is already paid. The
  // contract cannot send it back, it does not know the sender, so it holds
  // it with the invoice and the shop tells the buyer.
  const heldExtra = toUnits('0.3');
  await retry('late drop payment', () =>
    payToAddress({ network, signer: keys.payer, token: xlm, to: unpaid.dropAddress, amount: heldExtra }),
  );
  let late;
  for (let waited = 0; waited < 90_000; waited += 2000) {
    late = await orderNow(unpaid.id);
    if (late.held) break;
    await sleep(2000);
  }
  check(
    'money sent to the drop of a paid order is collected and shown as held',
    late.held === '0.3',
    late.held,
  );
  const lateState = await berth.invoice(dropInvoice);
  check(
    'the contract holds it with the invoice, apart from the merchant balance',
    lateState.escrow === heldExtra &&
      (await berth.balance(merchant, xlm)) === price - fee + unpaidPrice - unpaidPrice / 100n,
  );
  // Dust: the shop does not spend a transaction on it.
  await retry('dust', () =>
    payToAddress({ network, signer: keys.payer, token: xlm, to: unpaid.dropAddress, amount: 100n }),
  );
  await sleep(12_000);
  check('dust at a drop address is left there', (await berth.collectable(dropInvoice, xlm)) === 100n);

  // ---- the books -----------------------------------------------------------------------------------
  const report = await retry('audit', () => audit({ berth, tokens: [xlm], startLedger }));
  for (const problem of report.problems) log('  audit:', problem);
  check(
    'the audit of the contract passes',
    report.ok && report.deposits.length === 1 && report.deposits[0].verdict === 'credited',
    `${report.deposits.length} deposit, ${report.deposits[0]?.verdict}`,
  );
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

try {
  await main();
} catch (error) {
  failures.push(`stopped early: ${error?.message ?? error}`);
  log('ERROR', error?.stack ?? error);
}
shop?.removeAllListeners('exit');
shop?.kill('SIGTERM');
if (failures.length) {
  log(`FAILED: ${failures.length} of ${checks} checks`);
  for (const failure of failures) log('  -', failure);
} else {
  log(`PASSED: ${checks} checks`);
}
process.exit(failures.length ? 1 : 0);
