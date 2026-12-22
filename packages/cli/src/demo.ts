import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { Attester, Biller, audit } from '@berth/attester';
import {
  InvoiceStatus,
  Berth,
  deployBerth,
  enableDrops,
  fundWithFriendbot,
  payToAddress,
  toClaim,
  tokenBalance,
  toUnits,
  uploadWasm,
  scanDeposits,
  BerthError,
  GuardianAction,
  WrongSignerError,
  guardianKey,
  guardianKeyHash,
  latestLedger,
  recoverPayload,
  guardianProof,
  upgradePayload,
} from '@berth/sdk';
import { UsageError, type Context } from './context.js';
import type { DemoRecord, Does } from './verify.js';

/**
 * Runs the whole product on a test network with keys made on the spot:
 * deploy, open an account, get paid at a deposit address, settle an
 * invoice, refund an overpayment, split income with a partner, return an
 * overpayment by itself, run a subscription inside the limit its payer
 * set, bill a plan once per period, withdraw, and audit the books. Two attesters must agree, and one of
 * them tries to cheat.
 */
export async function demo(c: Context): Promise<void> {
  const network = c.network;
  if (!network.friendbotUrl) throw new UsageError('the demo needs a test network with a faucet');
  const xlm = c.token('XLM');
  const say = (line = '') => c.out(line);
  const step = (title: string) => say(`\n== ${title}`);
  const xlmOf = (units: bigint) => c.show(units, xlm);
  // What "berth verify" later checks against the network: the transactions
  // named here and facts about the state this run ends in.
  const record: Pick<DemoRecord, 'transactions' | 'expect'> = { transactions: [], expect: [] };
  /** Prints a transaction and keeps it for the record. */
  const shown = (what: string, hash: string, does: Does) => {
    record.transactions.push({ what, hash, does });
    say(c.tx(hash));
  };

  step('Keys');
  const names = [
    'admin',
    'attester-a',
    'attester-b',
    'merchant',
    'customer',
    'partner',
    'new-admin',
  ] as const;
  const keys = {} as Record<(typeof names)[number], Keypair>;
  for (const name of names) {
    keys[name] = c.hasKey(`demo-${name}`) ? c.loadKey(`demo-${name}`) : c.newKey(`demo-${name}`);
  }
  await Promise.all(names.map((name) => fundWithFriendbot(network, keys[name].publicKey())));
  for (const name of names) say(`${name.padEnd(11)} ${keys[name].publicKey()}`);

  step('Deploy: two attesters, both must agree, 1% fee on invoices');
  const wasm = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth.wasm'));
  const { wasmHash } = await uploadWasm({ network, deployer: keys.admin, wasm });
  const deployed = await deployBerth({
    network,
    deployer: keys.admin,
    wasmHash,
    admin: keys.admin.publicKey(),
    attesters: [keys['attester-a'].publicKey(), keys['attester-b'].publicKey()],
    config: { threshold: 2, fee_bps: 100 },
  });
  c.saveConfig(deployed.contractId);
  const berth = new Berth({ contractId: deployed.contractId, network });
  say(`contract ${deployed.contractId}`);
  shown('Deployment', deployed.hash, { kind: 'deploy' });
  await enableDrops({
    network,
    admin: keys.admin,
    contractId: deployed.contractId,
    wasm: readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth_drop.wasm')),
  });

  const attesterA = new Attester({ berth: berth.as(keys['attester-a']) });
  const attesterB = new Attester({ berth: berth.as(keys['attester-b']) });
  /** Lets both attesters report until `count` new deposits are settled. */
  const attestAll = async (count: number) => {
    let credited = 0;
    for (let tries = 0; tries < 20 && credited < count; tries += 1) {
      const a = await attesterA.round();
      const b = await attesterB.round();
      credited += a.credited + b.credited;
      if (a.recorded > 0) say(`attester A reported ${a.recorded}: one of two, nothing credited yet`);
      if (b.credited > 0) say(`attester B agreed on ${b.credited}: credited`);
      if (credited < count) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (credited < count) throw new Error('the deposit did not show up in the ledger events in time');
  };

  step('The merchant opens an account');
  const merchant = berth.as(keys.merchant);
  const opened = await merchant.openAccount();
  const account = opened.value;
  shown('An account is opened', opened.hash, { kind: 'call', fn: 'open_account' });
  const address = berth.addressOf(account);
  say(`account ${account}, deposit address:`);
  say(address);

  step('A customer pays 25 XLM to that address with an ordinary transfer');
  const paid = await payToAddress({
    network,
    signer: keys.customer,
    token: xlm,
    to: address,
    amount: toUnits('25'),
  });
  shown('Payment to a W address', paid, { kind: 'pay', id: account.toString(), via: 'w' });
  say(`balance before any attester has looked: ${xlmOf(await berth.balance(account, xlm))}`);
  await attestAll(1);
  say(`balance now: ${xlmOf(await berth.balance(account, xlm))}`);

  step('An invoice for 10 XLM, paid in two parts');
  const invoiced = await merchant.createInvoice({
    merchant: account,
    token: xlm,
    amount: toUnits('10'),
    memo: 'order 1001',
  });
  const invoice = invoiced.value;
  shown('An invoice is created', invoiced.hash, { kind: 'call', fn: 'create_invoice' });
  say(`invoice address:`);
  say(invoice.address);
  const part = await payToAddress({
    network,
    signer: keys.customer,
    token: xlm,
    to: invoice.address,
    amount: toUnits('4'),
  });
  shown('Part of the invoice is paid', part, { kind: 'pay', id: invoice.id.toString(), via: 'w' });
  await attestAll(1);
  let state = (await berth.invoice(invoice.id))!;
  say(`after 4 XLM: ${InvoiceStatus[state.status]}, received ${xlmOf(state.received)}`);
  await payToAddress({
    network,
    signer: keys.customer,
    token: xlm,
    to: invoice.address,
    amount: toUnits('6'),
  });
  await attestAll(1);
  state = (await berth.invoice(invoice.id))!;
  say(`after 6 more: ${InvoiceStatus[state.status]}`);
  say(
    `merchant balance ${xlmOf(await berth.balance(account, xlm))}, fee account ${xlmOf(await berth.balance(0n, xlm))}`,
  );

  step('The customer pays the settled invoice again by mistake; the merchant refunds it');
  await payToAddress({
    network,
    signer: keys.customer,
    token: xlm,
    to: invoice.address,
    amount: toUnits('3'),
  });
  await attestAll(1);
  say(`held for the invoice: ${xlmOf((await berth.invoice(invoice.id))!.escrow)}`);
  const refund = await merchant.refundInvoice(invoice.id, keys.customer.publicKey(), toUnits('3'));
  say(`refunded to the customer`);
  shown('Refund from an invoice', refund.hash, { kind: 'call', fn: 'refund_invoice' });

  step('The merchant shares income: 20% of everything that comes in goes to a partner');
  const partnered = await berth.as(keys.partner).openAccount();
  const partnerAccount = partnered.value;
  shown('The partner opens an account', partnered.hash, { kind: 'call', fn: 'open_account' });
  const ruled = await merchant.setRule(account, { shares: [{ to: partnerAccount, percent: 20 }] });
  shown('Income rule set', ruled.hash, { kind: 'call', fn: 'set_rule' });

  step('An exact invoice for 5 XLM: the customer sends 8, the extra 3 come back by themselves');
  const exacted = await merchant.createInvoice({
    merchant: account,
    token: xlm,
    amount: toUnits('5'),
    memo: 'order 1002',
    refundExcess: true,
  });
  const exact = exacted.value;
  shown('An exact invoice is created', exacted.hash, { kind: 'call', fn: 'create_invoice' });
  const merchantBefore = await berth.balance(account, xlm);
  const customerBefore = await tokenBalance(network, xlm, keys.customer.publicKey());
  await payToAddress({ network, signer: keys.customer, token: xlm, to: exact.address, amount: toUnits('8') });
  await attestAll(1);
  const spent = customerBefore - (await tokenBalance(network, xlm, keys.customer.publicKey()));
  say(
    `invoice ${InvoiceStatus[(await berth.invoice(exact.id))!.status]}, nothing left in escrow: ${(await berth.invoice(exact.id))!.escrow === 0n}`,
  );
  say(`the customer is out ${xlmOf(spent)} (5 plus the network fee), not 8`);
  say(
    `of the 4.95 XLM after the 1% fee, the merchant kept ${xlmOf((await berth.balance(account, xlm)) - merchantBefore)} ` +
      `and the partner got ${xlmOf(await berth.balance(partnerAccount, xlm))}`,
  );

  step('A subscription: the customer allows at most 2 XLM a day, 5 XLM in all');
  const customer = berth.as(keys.customer);
  const customerAccount = (await customer.openAccount()).value;
  await customer.deposit(customerAccount, xlm, toUnits('10'));
  const subscribed = await customer.subscribe({
    payer: customerAccount,
    merchant: account,
    token: xlm,
    limit: toUnits('2'),
    periodSeconds: 86_400,
    maxTotal: toUnits('5'),
  });
  const number = subscribed.value;
  shown('The customer signs a limit', subscribed.hash, { kind: 'call', fn: 'subscribe' });
  say(`subscription ${customerAccount}/${number}`);
  const charged = await merchant.charge(customerAccount, number, toUnits('1.5'));
  say(`the merchant charges 1.5 XLM with no signature from the customer`);
  shown('Subscription charge', charged.hash, { kind: 'call', fn: 'charge' });
  try {
    await merchant.charge(customerAccount, number, toUnits('1'));
    throw new Error('a charge above the limit went through');
  } catch (error) {
    if (!(error instanceof BerthError)) throw error;
    say(`one more XLM today would pass the limit and is refused: ${error.errorName}`);
  }
  say(`still chargeable today: ${xlmOf(await berth.chargeable(customerAccount, number))}`);
  await customer.cancelSubscription(customerAccount, number);
  try {
    await merchant.charge(customerAccount, number, toUnits('0.1'));
    throw new Error('a charge after cancelling went through');
  } catch (error) {
    if (!(error instanceof BerthError)) throw error;
    say(`the customer cancels, and the next charge is refused: ${error.errorName}`);
  }

  step('Billing: a plan of 1 XLM every 15 seconds, charged by a biller that is run four times');
  const price = toUnits('1');
  const signedUp = await customer.subscribe({
    payer: customerAccount,
    merchant: account,
    token: xlm,
    limit: price,
    periodSeconds: 15,
  });
  const planned = signedUp.value;
  shown('The customer signs up for a plan', signedUp.hash, { kind: 'call', fn: 'subscribe' });
  say(`subscription ${customerAccount}/${planned}: the customer allows 1 XLM every 15 seconds`);
  const hashes: string[] = [];
  const biller = new Biller({
    berth: merchant,
    rpcUrl: network.rpcUrl,
    merchant: account,
    plans: [{ name: 'demo', token: xlm, price, periodSeconds: 15 }],
    startLedger: await berth.since(),
    log: (line) => {
      const hash = /^charged .* ([0-9a-f]{64})$/.exec(line)?.[1];
      if (hash) hashes.push(hash);
    },
  });
  const run = async (expected: number) => {
    const round = await biller.round();
    if (round.charged !== expected) {
      throw new Error(`the biller charged ${round.charged} subscriptions where ${expected} was due`);
    }
  };
  await run(1);
  say(`first run: the period is unpaid, so 1 XLM is charged`);
  shown('Billing, first period', hashes[0]!, { kind: 'call', fn: 'charge' });
  await run(0);
  say(`second run, a moment later: nothing is charged. The biller keeps no record of its own;`);
  say(`the ledger says the period is paid, so stopping it, restarting it or running two cannot charge twice`);
  for (let waited = 0; (await berth.billing(customerAccount, planned, price))?.state !== 'due'; waited += 1) {
    if (waited > 30) throw new Error('the next period did not begin in time');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  await run(1);
  say(`third run, once the next period has begun: 1 XLM is charged again`);
  shown('Billing, next period', hashes[1]!, { kind: 'call', fn: 'charge' });
  await customer.cancelSubscription(customerAccount, planned);
  await run(0);
  say(`the customer cancels; a fourth run finds the subscription ended and leaves it alone`);

  step('A payment nobody has to vouch for: 7 XLM to an invoice through its drop address');
  const proven = (await merchant.createInvoice({ merchant: account, token: xlm, amount: toUnits('7') }))
    .value;
  const drop = berth.dropAddress(proven.id);
  say(`drop address, worked out without asking anyone:\n${drop}`);
  if ((await berth.dropAddressOnLedger(proven.id)) !== drop) {
    throw new Error('the contract derives a different drop address');
  }
  const dropPaid = await payToAddress({
    network,
    signer: keys.customer,
    token: xlm,
    to: drop,
    amount: toUnits('7'),
  });
  shown('Payment to a drop address', dropPaid, { kind: 'pay', id: proven.id.toString(), via: 'drop' });
  say(`waiting at the drop: ${xlmOf(await berth.collectable(proven.id, xlm))}, no attester has been asked`);
  // Anyone may collect. Here the partner does, who has nothing to do with the invoice.
  const collected = await berth.as(keys.partner).collect(proven.id, xlm);
  say(`collected by a bystander: ${xlmOf(collected.value)}`);
  shown('Its collection by a bystander', collected.hash, { kind: 'call', fn: 'collect' });
  say(
    `invoice ${InvoiceStatus[(await berth.invoice(proven.id))!.status]}, and the bystander got nothing for it`,
  );

  // The same again to the merchant's own drop address, twice: the first payment to an address and
  // its first collection set the address up on the ledger; the ones after it do not.
  const own = berth.dropAddress(account);
  const pays = () =>
    payToAddress({ network, signer: keys.customer, token: xlm, to: own, amount: toUnits('1') });
  shown("First payment to an account's drop address", await pays(), {
    kind: 'pay',
    id: account.toString(),
    via: 'drop',
  });
  shown('Its first collection', (await berth.as(keys.partner).collect(account, xlm)).hash, {
    kind: 'call',
    fn: 'collect',
  });
  shown('A later payment to the same drop address', await pays(), {
    kind: 'pay',
    id: account.toString(),
    via: 'drop',
  });
  shown('A later collection from it', (await berth.as(keys.partner).collect(account, xlm)).hash, {
    kind: 'call',
    fn: 'collect',
  });
  say(`the merchant's own drop address was paid and collected twice more, 1 XLM each time`);

  step('One attester lies: it reports 1,000 XLM that never arrived');
  const scan = await scanDeposits({
    rpcUrl: network.rpcUrl,
    contractId: berth.contractId,
    startLedger: await berth.since(),
  });
  const real = scan.deposits[0]!;
  const lie = {
    ...toClaim(real),
    event: { ...toClaim(real).event, event_index: 99 },
    amount: toUnits('1000'),
  };
  const before = await berth.balance(account, xlm);
  const lied = await berth.as(keys['attester-a']).attest(lie);
  shown('A false report by one attester', lied.hash, { kind: 'call', fn: 'attest' });
  say(`approvals for the false claim: ${(await berth.approvals(lie)).length} of 2`);
  say(`merchant balance unchanged: ${(await berth.balance(account, xlm)) === before}`);
  try {
    await berth.as(keys.customer).attest(lie);
  } catch (error) {
    if (!(error instanceof BerthError)) throw error;
    say(`and a key that is not an attester is refused: ${error.errorName}`);
  }

  step('The merchant withdraws 30 XLM to its own wallet');
  const withdrawn = await merchant.withdraw(account, xlm, keys.merchant.publicKey(), toUnits('30'));
  shown('Withdrawal', withdrawn.hash, { kind: 'call', fn: 'withdraw' });
  say(`left in the account: ${xlmOf(await berth.balance(account, xlm))}`);

  const hashOf = (name: string) =>
    createHash('sha256')
      .update(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', name)))
      .digest('hex');

  step('A guardian key: the admin key is stolen, and the code still cannot be replaced');
  // A second key of a kind no quantum computer is known to break (ML-DSA-65).
  // It needs no account: it signs a short message, and anyone can send it.
  const guardian = existsSync(c.guardianFile('demo-guardian'))
    ? c.loadGuardian('demo-guardian')
    : c.newGuardian('demo-guardian');
  // Two ledgers so that the demo does not wait; a real one would wait a day or more.
  const delay = 2;
  const guarded = await berth.as(keys.admin).setGuardian(guardian.publicKey, delay);
  shown('The guardian key is set', guarded.hash, { kind: 'call', fn: 'set_guardian' });
  say(`guardian key ${guardianKeyHash(guardian.publicKey)}`);
  // The thief has the admin key and wants its own code in.
  const thief = berth.as(keys.admin);
  const otherCode = hashOf('berth_drop.wasm');
  try {
    await thief.upgrade(otherCode);
  } catch (error) {
    if (!(error instanceof BerthError)) throw error;
    say(`the admin key alone tries to replace the code: refused, ${error.errorName}`);
  }
  try {
    const forged = guardianProof(
      guardianKey().seed,
      await berth.guardianMessage(GuardianAction.Upgrade, upgradePayload(otherCode)),
    );
    await thief.upgrade(otherCode, forged);
  } catch (error) {
    if (!(error instanceof BerthError)) throw error;
    say(`with a signature by a key of its own: refused, ${error.errorName}`);
  }
  // The owner takes the contract back: the guardian signs for a new admin,
  // and a bystander sends it. The stolen key cannot stop it.
  const newAdmin = keys['new-admin'].publicKey();
  const bystander = berth.as(keys.partner);
  const started = await bystander.startRecovery(
    newAdmin,
    guardianProof(
      guardian.seed,
      await berth.guardianMessage(GuardianAction.Recover, recoverPayload(newAdmin)),
    ),
  );
  shown('The guardian starts a recovery', started.hash, { kind: 'call', fn: 'start_recovery' });
  say(`the guardian names a new admin; it can take over from ledger ${started.value}`);
  for (let tries = 0; (await latestLedger(network)) < started.value; tries += 1) {
    if (tries > 60) throw new Error('the network stopped closing ledgers');
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  const finished = await bystander.finishRecovery();
  shown('The recovery is finished', finished.hash, { kind: 'call', fn: 'finish_recovery' });
  say(`admin is now ${await berth.admin()}`);
  try {
    await thief.setPaused(true);
  } catch (error) {
    if (!(error instanceof WrongSignerError)) throw error;
    say('the stolen key is refused from here on');
  }

  step('Audit: the books against the ledger, using no key');
  const report = await audit({ berth, tokens: [xlm] });
  const book = report.books[0]!;
  say(
    `${report.deposits.length} deposits on the ledger, ${report.deposits.filter((d) => d.verdict === 'credited').length} credited exactly as paid`,
  );
  say(`contract holds ${xlmOf(book.held)}, owes ${xlmOf(book.owed)}`);
  for (const problem of report.problems) say(`PROBLEM: ${problem}`);
  say(report.ok ? 'OK: nothing contradicts the ledger' : 'FAILED');
  if (!report.ok) process.exitCode = 2;

  record.expect.push(
    {
      check: 'invoice',
      id: invoice.id.toString(),
      label: `${account}-1`,
      status: 'Paid',
      says: 'paid in two parts to its W address, credited by two attesters',
    },
    {
      check: 'invoice',
      id: exact.id.toString(),
      label: `${account}-2`,
      status: 'Paid',
      says: 'an exact invoice; the 3 XLM sent too much went back by themselves',
    },
    {
      check: 'invoice',
      id: proven.id.toString(),
      label: `${account}-3`,
      status: 'Paid',
      says: 'paid through its drop address with no attester',
    },
    {
      check: 'drop',
      id: proven.id.toString(),
      address: drop,
      says: 'anyone can work it out from the contract id and the invoice id',
    },
    {
      check: 'rule',
      account: account.toString(),
      to: partnerAccount.toString(),
      percent: 20,
      says: 'income is shared in the transaction that credits it',
    },
    {
      check: 'subscription',
      payer: customerAccount.toString(),
      number,
      active: false,
      chargedTotal: toUnits('1.5').toString(),
      says: 'one charge inside the limit went through, one above it and one after cancelling were refused',
    },
    {
      check: 'subscription',
      payer: customerAccount.toString(),
      number: planned,
      active: false,
      chargedTotal: (price * 2n).toString(),
      says: 'the biller ran four times over two periods and charged each period once',
    },
    {
      check: 'guardian',
      keyHash: guardianKeyHash(guardian.publicKey),
      delayLedgers: delay,
      admin: newAdmin,
      says: 'the guardian moved the admin role to a new key after the first one was treated as stolen',
    },
  );
  const written: DemoRecord = {
    network: network.name,
    contract: deployed.contractId,
    codeHash: hashOf('berth.wasm'),
    dropCodeHash: hashOf('berth_drop.wasm'),
    ...record,
  };
  writeFileSync(join(c.dir, 'record.json'), JSON.stringify(written, null, 2) + '\n');

  say(`\nThe deployment is saved in ${c.dir}/config.json and what this run did in ${c.dir}/record.json.`);
  say(
    `To check that record against the network, with no key: npm run berth -- verify ${join(c.dir, 'record.json')}`,
  );
  say(`Try:`);
  say(`  npm run berth -- info`);
  say(`  npm run berth -- deposits`);
  say(`  npm run berth -- account show ${account}`);
  say(`  npm run berth -- rule show ${account}`);
  say(`  npm run berth -- subscription show ${customerAccount} ${number}`);
  say(`  npm run berth -- guardian show`);
}
