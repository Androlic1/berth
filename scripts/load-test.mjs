// A load test against testnet: `npm run load`. Takes about twelve minutes.
//
// It deploys a fresh contract with three attesters, two of which must
// agree, and then does at once what the demo does one step at a time:
// merchants open accounts and create invoices in the same ledgers, twelve
// wallets pay in the same ledgers, three attesters race to report, and
// merchants spend while that goes on. Every key is made on the spot and
// funded by the faucet. The run fails unless every deposit is credited
// exactly once, the audit passes and the books balance to the stroop.
//
// Set BATCH_WASM to the path of a contract with
// `pay(from, token, to: Vec<MuxedAddress>, amounts: Vec<i128>)` to also send
// several transfers inside one transaction.
import { readFileSync } from 'node:fs';
import {
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { Attester, audit } from '@berth/attester';
import {
  InvoiceStatus,
  TESTNET,
  Berth,
  deployBerth,
  enableDrops,
  fundWithFriendbot,
  nativeToken,
  payToAddress,
  scanContractEvents,
  scanDeposits,
  toUnits,
  uploadWasm,
} from '@berth/sdk';

const network = TESTNET;
const xlm = nativeToken(network);
const server = new rpc.Server(network.rpcUrl);
const BATCH_WASM = process.env.BATCH_WASM;
const started = Date.now();
const log = (...text) =>
  console.log(`[${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s]`, ...text);
const problems = [];
const problem = (text) => {
  problems.push(text);
  log('PROBLEM:', text);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A fixed seed, so two runs choose the same targets and amounts.
let seed = 0x1234abcd;
const rnd = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
};

async function retry(what, fn, tries = 5) {
  for (let i = 0; ; i += 1) {
    try {
      return await fn();
    } catch (error) {
      if (i + 1 >= tries) throw new Error(`${what}: ${error.message}`);
      await sleep(1500 * (i + 1));
    }
  }
}

/** Sends one operation and waits for the ledger to apply it. */
async function send(signer, operation) {
  const source = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(source, { fee: '10000000', networkPassphrase: network.networkPassphrase })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR')
    throw new Error(`rejected: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  const final = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (final.status !== 'SUCCESS') throw new Error(`${sent.hash} ended as ${final.status}`);
  return { hash: sent.hash, returnValue: final.returnValue };
}

// ---- keys ---------------------------------------------------------------
const merchants = ['m1', 'm2', 'm3', 'm4'];
// LOAD_PAYERS and LOAD_WAVES make the run heavier. Attesting is the slow
// part: each attester reports one deposit per ledger.
const PAYERS = Number(process.env.LOAD_PAYERS ?? 12);
const WAVES = Number(process.env.LOAD_WAVES ?? 4);
const payers = Array.from({ length: PAYERS }, (_, i) => `p${i + 1}`);
const names = ['admin', 'att1', 'att2', 'att3', ...merchants, ...payers];
const keys = Object.fromEntries(names.map((name) => [name, Keypair.random()]));
for (let i = 0; i < names.length; i += 5) {
  await Promise.all(
    names
      .slice(i, i + 5)
      .map((name) => retry(`faucet for ${name}`, () => fundWithFriendbot(network, keys[name].publicKey()))),
  );
}
log(`funded ${names.length} keys`);

// ---- deploy -------------------------------------------------------------
const wasm = readFileSync(new URL('../packages/cli/wasm/berth.wasm', import.meta.url));
const { wasmHash } = await uploadWasm({ network, deployer: keys.admin, wasm });
const deployed = await deployBerth({
  network,
  deployer: keys.admin,
  wasmHash,
  admin: keys.admin.publicKey(),
  attesters: [keys.att1, keys.att2, keys.att3].map((key) => key.publicKey()),
  config: { threshold: 2, fee_bps: 100 },
});
const berth = new Berth({ contractId: deployed.contractId, network });
log('contract', deployed.contractId);
await enableDrops({
  network,
  admin: keys.admin,
  contractId: deployed.contractId,
  wasm: readFileSync(new URL('../packages/cli/wasm/berth_drop.wasm', import.meta.url)),
});

let batchId;
if (BATCH_WASM) {
  const upload = await uploadWasm({ network, deployer: keys.admin, wasm: readFileSync(BATCH_WASM) });
  const created = await send(
    keys.admin,
    Operation.createCustomContract({
      address: new Address(keys.admin.publicKey()),
      wasmHash: Buffer.from(upload.wasmHash, 'hex'),
      salt: Buffer.from(Keypair.random().rawPublicKey()),
    }),
  );
  batchId = Address.fromScVal(created.returnValue).toString();
  log('batch contract', batchId);
}

// ---- accounts and invoices, all merchants at once -----------------------
const accounts = [];
const invoices = [];
await Promise.all(
  merchants.map(async (m) => {
    const w = berth.as(keys[m]);
    for (let i = 0; i < 2; i += 1) accounts.push({ id: (await w.openAccount()).value, owner: m });
  }),
);
const nowSec = BigInt(Math.floor(Date.now() / 1000));
await Promise.all(
  merchants.map(async (m) => {
    const w = berth.as(keys[m]);
    const mine = accounts.filter((a) => a.owner === m);
    const specs = [
      { amount: 1n },
      { amount: 3n },
      // Exact: whatever is paid beyond 10 XLM must come back to the payer.
      { amount: toUnits('10'), refundExcess: true },
      { amount: toUnits('5'), expiresAt: nowSec + 90n },
      { amount: 199n },
    ];
    for (const [i, spec] of specs.entries()) {
      const merchant = mine[i % mine.length].id;
      const made = (await w.createInvoice({ merchant, token: xlm, memo: `load ${m}-${i}`, ...spec })).value;
      invoices.push({ ...made, amount: spec.amount, merchant, owner: m });
    }
  }),
);
log(`${accounts.length} accounts, ${invoices.length} invoices`);

// ---- rules: one merchant shares its income, another sends it straight out --
const firstOf = (m) => accounts.find((a) => a.owner === m).id;
await Promise.all([
  berth.as(keys[merchants[0]]).setRule(firstOf(merchants[0]), {
    shares: [{ to: firstOf(merchants[1]), percent: 25 }],
  }),
  berth.as(keys[merchants[2]]).setRule(firstOf(merchants[2]), { forward: keys[merchants[2]].publicKey() }),
]);
log('rules set: one account shares 25%, one forwards everything to a wallet');
if (new Set(invoices.map((i) => i.id)).size !== invoices.length) problem('two invoices share an id');

// ---- payment waves ------------------------------------------------------
const amounts = [1n, 2n, 3n, 199n, toUnits('0.5'), toUnits('2'), toUnits('5'), toUnits('7'), toUnits('10')];
const target = () => {
  const pick = rnd(100);
  if (pick < 40) return berth.addressOf(accounts[rnd(accounts.length)].id);
  if (pick < 85) return invoices[rnd(invoices.length)].address;
  if (pick < 90) return berth.addressOf(9999n); // no such account
  if (pick < 94) return berth.addressOf(berth.invoiceId(1n, 777n)); // no such invoice
  if (pick < 97) return berth.addressOf(0n); // the house account by id
  return berth.contractId; // no id at all
};
let paidCount = 0;
let paidTotal = 0n;
async function wave(label) {
  const results = await Promise.allSettled(
    payers.map((p) => {
      const to = target();
      const amount = amounts[rnd(amounts.length)];
      return payToAddress({ network, signer: keys[p], token: xlm, to, amount }).then(() => amount);
    }),
  );
  const landed = results.filter((r) => r.status === 'fulfilled');
  paidCount += landed.length;
  for (const r of landed) paidTotal += r.value;
  for (const r of results) if (r.status === 'rejected') log(`${label}: payment failed: ${r.reason.message}`);
  log(`${label}: ${landed.length}/${results.length} payments landed`);
}
for (let i = 1; i <= WAVES; i += 1) await wave(`wave ${i}`);

// ---- several transfers in one transaction -------------------------------
let batchHash;
const batchSize = 6;
if (batchId) {
  const twin = berth.addressOf(accounts[0].id);
  // Three of the six are the same amount to the same address: only their
  // place in the transaction tells them apart.
  const to = [twin, twin, invoices[2].address, berth.addressOf(accounts[5].id), berth.contractId, twin];
  const each = [toUnits('1'), toUnits('1'), toUnits('4'), toUnits('2'), toUnits('3'), toUnits('1')];
  const sent = await send(
    keys.p1,
    new Contract(batchId).call(
      'pay',
      new Address(keys.p1.publicKey()).toScVal(),
      new Address(xlm).toScVal(),
      xdr.ScVal.scvVec(to.map((address) => new Address(address).toScVal())),
      xdr.ScVal.scvVec(each.map((amount) => nativeToScVal(amount, { type: 'i128' }))),
    ),
  );
  batchHash = sent.hash;
  paidCount += batchSize;
  for (const amount of each) paidTotal += amount;
  log(`${batchSize} transfers in one transaction: ${batchHash}`);
}

// ---- three attesters race while payments and spending continue ----------
const attesters = ['att1', 'att2', 'att3'].map(
  (name) => new Attester({ berth: berth.as(keys[name]), log: () => {} }),
);
const totals = attesters.map(() => ({
  credited: 0,
  recorded: 0,
  known: 0,
  refused: 0,
  errors: 0,
  rounds: 0,
}));
async function raceRound() {
  const outcomes = await Promise.allSettled(attesters.map((a) => a.round()));
  let busy = 0;
  outcomes.forEach((outcome, i) => {
    totals[i].rounds += 1;
    if (outcome.status === 'rejected') {
      totals[i].errors += 1;
      log(`attester ${i + 1} round threw: ${outcome.reason.message}`);
      busy += 1;
      return;
    }
    const v = outcome.value;
    totals[i].credited += v.credited;
    totals[i].recorded += v.recorded;
    totals[i].known += v.known;
    totals[i].refused += v.refused.length;
    for (const x of v.refused) {
      log(`attester ${i + 1} refused: ${x.reason} (id ${x.deposit.id}, ${x.deposit.amount})`);
    }
    busy += v.credited + v.recorded + v.retrying + v.pending;
  });
  return busy;
}
let backgroundDone = false;
const background = (async () => {
  await wave('wave 5, while attesters work');
  const moved = await Promise.allSettled(
    merchants.map(async (m) => {
      const w = berth.as(keys[m]);
      const mine = accounts.filter((a) => a.owner === m);
      const balance = await berth.balance(mine[0].id, xlm);
      if (balance > 4n) {
        await w.transfer(mine[0].id, mine[1].id, xlm, balance / 2n);
        await w.withdraw(mine[0].id, xlm, keys[m].publicKey(), balance / 4n);
      }
    }),
  );
  for (const r of moved)
    if (r.status === 'rejected') problem(`a merchant could not spend: ${r.reason.message}`);
  await wave('wave 6, while attesters work');
  backgroundDone = true;
})();
let quiet = 0;
for (let i = 0; i < 200 && quiet < 3; i += 1) {
  const busy = await raceRound();
  quiet = busy === 0 && backgroundDone ? quiet + 1 : 0;
  if (busy === 0) await sleep(3000);
}
await background;
log('attesters:', JSON.stringify(totals));
if (quiet < 3) problem('the attesters did not settle');
if (totals.some((t) => t.errors > 0)) problem('an attester round threw');
if (totals.some((t) => t.refused > 0)) problem('an attester gave up on a real deposit');

// ---- drop addresses: paid with no attester, collected by racing strangers --
let dropTotal = 0n;
{
  // Two fresh invoices of 3 XLM and four accounts, two of them with a rule.
  const fresh = [];
  for (const m of merchants.slice(0, 2)) {
    const made = (
      await berth.as(keys[m]).createInvoice({ merchant: firstOf(m), token: xlm, amount: toUnits('3') })
    ).value;
    invoices.push({ ...made, amount: toUnits('3'), merchant: firstOf(m), owner: m });
    fresh.push(made.id);
  }
  const targets = [...fresh, ...merchants.map(firstOf)];
  for (const id of targets) {
    if (berth.dropAddress(id) !== (await berth.dropAddressOnLedger(id)))
      problem(`the drop address of ${id} is derived differently off the ledger`);
  }
  // Every payer sends to a drop in the same ledgers. Each invoice is sure
  // to get two payments of 1.5 XLM; the rest goes wherever the dice say.
  const sent = new Map(targets.map((id) => [id, 0n]));
  const paid = await Promise.allSettled(
    payers.map((p, i) => {
      const id = i < 4 ? fresh[i % 2] : targets[rnd(targets.length)];
      const amount = i < 4 ? toUnits('1.5') : amounts[rnd(amounts.length)];
      return payToAddress({ network, signer: keys[p], token: xlm, to: berth.dropAddress(id), amount }).then(
        () => sent.set(id, sent.get(id) + amount),
      );
    }),
  );
  for (const r of paid) if (r.status === 'rejected') log(`drop payment failed: ${r.reason.message}`);
  for (const [id, amount] of sent) {
    const waiting = await berth.collectable(id, xlm);
    if (waiting !== amount) problem(`drop of ${id} holds ${waiting}, but ${amount} was sent to it`);
  }
  // Three keys that have nothing to do with the money collect every drop
  // at once. Whoever wins, each drop must be credited once and in full.
  const collectors = ['att3', 'p2', 'm4'];
  const got = new Map(targets.map((id) => [id, 0n]));
  let lost = 0;
  await Promise.all(
    collectors.map(async (name) => {
      for (const id of targets) {
        try {
          const collected = await berth.as(keys[name]).collect(id, xlm);
          got.set(id, got.get(id) + collected.value);
        } catch (error) {
          if (error.errorName !== 'NothingToCollect') problem(`collect of ${id} failed: ${error.message}`);
          lost += 1;
        }
      }
    }),
  );
  for (const [id, amount] of sent) {
    if (got.get(id) !== amount) problem(`drop of ${id}: ${amount} sent, ${got.get(id)} credited`);
    if ((await berth.collectable(id, xlm)) !== 0n) problem(`drop of ${id} was not emptied`);
    dropTotal += amount;
  }
  for (const id of fresh) {
    const state = await berth.invoice(id);
    if (state.status !== InvoiceStatus.Paid)
      problem(`invoice ${id} was paid through its drop but is not Paid`);
  }
  log(
    `drops: ${paid.filter((r) => r.status === 'fulfilled').length} payments to ${targets.length} drop addresses, ` +
      `${dropTotal} stroops credited with no attester, ${lost} late collects refused`,
  );
}

// ---- subscriptions: four merchants charge one payer at the same time -----
{
  const payer = berth.as(keys.p1);
  const account = (await payer.openAccount()).value;
  accounts.push({ id: account, owner: 'p1' });
  await payer.deposit(account, xlm, toUnits('5'));
  const numbers = [];
  for (const m of merchants) {
    numbers.push(
      (
        await payer.subscribe({
          payer: account,
          merchant: firstOf(m),
          token: xlm,
          limit: toUnits('1'),
          periodSeconds: 3600,
        })
      ).value,
    );
  }
  // Each merchant tries to take 0.4 three times. The limit is 1, so the
  // third must be refused, whatever the others are doing to the same balance.
  let refused = 0;
  const charged = await Promise.allSettled(
    merchants.map(async (m, i) => {
      for (let n = 0; n < 3; n += 1) {
        try {
          await berth.as(keys[m]).charge(account, numbers[i], toUnits('0.4'));
        } catch (error) {
          if (error.errorName !== 'LimitExceeded') throw error;
          refused += 1;
        }
      }
    }),
  );
  for (const r of charged) if (r.status === 'rejected') problem(`a charge failed: ${r.reason.message}`);
  let taken = 0n;
  for (const number of numbers) taken += (await berth.subscription(account, number)).charged_total;
  const left = await berth.balance(account, xlm);
  log(
    `subscriptions: ${taken} taken by 4 merchants, ${refused} charges refused, ${left} left with the payer`,
  );
  if (refused !== merchants.length) problem(`${refused} charges were refused, expected ${merchants.length}`);
  if (taken !== toUnits('3.2')) problem('subscriptions took something other than 8 x 0.4');
  if (left !== toUnits('5') - taken) problem('the payer lost something other than what was charged');
}

// ---- an attester restarted with no memory has nothing left to do --------
const fresh = new Attester({ berth: berth.as(keys.att1), log: () => {} });
const again = await fresh.round();
log(
  `restarted attester: ${again.seen} seen, ${again.known} already reported, ${again.credited + again.recorded} sent`,
);
if (again.credited + again.recorded > 0) problem('a restarted attester found unreported deposits');

// ---- scanning in tiny pages gives the same answer -----------------------
const since = await berth.since();
const whole = await scanDeposits({
  rpcUrl: network.rpcUrl,
  contractId: berth.contractId,
  startLedger: since,
});
const paged = await scanDeposits({
  rpcUrl: network.rpcUrl,
  contractId: berth.contractId,
  startLedger: since,
  pageSize: 3,
});
const ref = (d) => `${d.event.txHash}:${d.event.opIndex}:${d.event.eventIndex}`;
const line = (d) => `${ref(d)}:${d.id}:${d.amount}`;
log(`scan: ${whole.deposits.length} deposits by default, ${paged.deposits.length} in pages of 3`);
if (whole.deposits.map(line).sort().join() !== paged.deposits.map(line).sort().join()) {
  problem('a paged scan differs from the default scan');
}
if (whole.deposits.length !== paidCount)
  problem(`paid ${paidCount} times but the scan saw ${whole.deposits.length}`);
if (new Set(whole.deposits.map(ref)).size !== whole.deposits.length)
  problem('two deposits share one event reference');
if (batchHash) {
  const inBatch = whole.deposits.filter((d) => d.event.txHash === batchHash);
  log(
    `batch transaction: ${inBatch.length} deposits, event indexes ${inBatch.map((d) => d.event.eventIndex)}`,
  );
  if (inBatch.length !== batchSize) problem('not every transfer of the batch transaction was seen');
}

// ---- the books ----------------------------------------------------------
const report = await audit({ berth, tokens: [xlm] });
const verdicts = {};
for (const d of report.deposits) verdicts[d.verdict] = (verdicts[d.verdict] ?? 0) + 1;
log('audit:', JSON.stringify(verdicts), report.ok ? 'ok' : 'FAILED');
for (const p of report.problems) problem(`audit: ${p}`);
if (verdicts.credited !== paidCount) problem('not every deposit is credited exactly as paid');

let balances = await berth.balance(0n, xlm);
for (const account of accounts) balances += await berth.balance(account.id, xlm);
const statuses = {};
let escrow = 0n;
for (const invoice of invoices) {
  const state = await berth.invoice(invoice.id);
  const name = InvoiceStatus[state.status];
  statuses[name] = (statuses[name] ?? 0) + 1;
  escrow += state.escrow;
  if (state.status === InvoiceStatus.Paid && state.received < state.amount)
    problem(`invoice ${invoice.id} paid short`);
  if (state.status === InvoiceStatus.Open && state.escrow >= state.amount) {
    problem(`invoice ${invoice.id} is covered but still open`);
  }
}
const returned = (
  await scanContractEvents({ rpcUrl: network.rpcUrl, contractId: berth.contractId, startLedger: since })
).decoded;
const count = (name) => returned.filter((e) => e.name === name).length;
log(
  `rules and returns: ${count('invoice_returned')} overpayments returned, ${count('forwarded')} amounts forwarded, ` +
    `${count('forward_failed')} forwards failed, ${returned.filter((e) => e.name === 'credited' && Number(e.data.source) === 5).length} shares credited`,
);
if (count('forward_failed') > 0) problem('a forward to an ordinary wallet failed');
const owed = await berth.liabilities(xlm);
const book = report.books[0];
log(`invoices: ${JSON.stringify(statuses)}`);
log(`balances ${balances} + escrow ${escrow} = ${balances + escrow}; owed ${owed}; held ${book.held}`);
if (balances + escrow !== owed) problem('balances plus escrow differ from what the contract owes');
if (book.held < owed) problem('the contract holds less than it owes');
log(`${paidCount} transfers, ${paidTotal} stroops paid in; ${dropTotal} more through drop addresses`);

log(problems.length ? `FAILED with ${problems.length} problem(s)` : 'ALL CHECKS PASSED');
process.exit(problems.length ? 1 : 0);
