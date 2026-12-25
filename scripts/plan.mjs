// A plan the merchant cannot break, end to end on testnet.
//
// A plan contract (contracts/plan) is made for a merchant: it opens the
// merchant account in the deployed Berth contract for itself, with a price
// of 5 XLM every two minutes written in it. One subscriber with a wallet and one
// with only a passkey agree to at most 10 XLM every two minutes. A stranger's key
// bills them, the merchant's own key cannot charge, a charge is undone and
// returns whole, the same account gets no second trial and no second undo,
// a subscriber cancels in the middle of a period and gets the unused share
// back, a higher price waits out its notice, a paused subscription is not
// billed, and the merchant takes out only what has been earned. Periods
// here are two minutes so that the run takes a few minutes; a real plan
// would say a month.
//
//   node scripts/plan.mjs
//
// OUT=<file> writes what happened, for `berth verify`. PLAN_WASM_HASH and
// PASSKEY_WASM_HASH skip the uploads when the code is on the network already.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  allowOnlyCode,
  announceFixedPlanPrice,
  buildCall,
  fixedPlanBill,
  fixedPlanDue,
  fixedPlanFree,
  fixedPlanPayer,
  fixedPlanRecord,
  fixedPlanRefundNow,
  enterFixedPlan,
  submitSigned,
  billFixedPlan,
  callAsPasskey,
  deployFixedPlan,
  deployPasskeyAccount,
  fixedPlanHeld,
  fixedPlanTerms,
  fromUnits,
  fundWithFriendbot,
  nativeToken,
  pauseFixedPlan,
  payOutFixedPlan,
  payToAddress,
  releaseFixedPlanBill,
  toUnits,
  tokenBalance,
  undoFixedPlanBill,
} from '@berth/sdk';
import { softwarePasskey } from './software-passkey.mjs';

const at = (path) => new URL(`../${path}`, import.meta.url);
const contract =
  process.env.BERTH_CONTRACT ??
  /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(readFileSync(at('apps/web/src/reference.ts'), 'utf8'))?.[1];
if (!contract) throw new Error('no reference contract in apps/web/src/reference.ts');
const network = TESTNET;
const token = nativeToken(network);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const xlm = (n) => toUnits(String(n));
const now = () => Math.floor(Date.now() / 1000);
const until = async (time, why) => {
  const wait = time - now() + 6; // the ledger's clock runs a few seconds behind
  if (wait > 0) {
    console.log(`     waiting ${wait} s ${why}`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
};

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
};
const refused = async (name, run, wanted) => {
  try {
    await run();
    check(name, false, 'it went through');
  } catch (error) {
    const text = String(error?.message ?? error);
    check(name, wanted.test(text), text.slice(0, 140));
  }
};

/** Puts a contract's code on the network and returns its hash. */
async function upload(payer, file) {
  const wasm = readFileSync(at(`packages/cli/wasm/${file}`));
  const server = new rpc.Server(network.rpcUrl);
  const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(120)
    .build();
  const ready = await server.prepareTransaction(tx);
  ready.sign(payer);
  const sent = await server.sendTransaction(ready);
  for (let i = 0; i < 60; i += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === 'SUCCESS') return sha256(wasm).toString('hex');
    if (got.status === 'FAILED') throw new Error(`the upload failed: ${sent.hash}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('the upload was not seen on the ledger');
}

// The merchant, a subscriber with a wallet, a stranger who only sends transactions, and a key that pays fees.
const merchant = Keypair.random();
const wallet = Keypair.random();
const stranger = Keypair.random();
const fees = Keypair.random();
await Promise.all(
  [merchant, wallet, stranger, fees].map((key) => fundWithFriendbot(network, key.publicKey())),
);

const PERIOD = 120;
const UNDO = 30;
const NOTICE = 45;
const TRIAL = 20;
const planCode = process.env.PLAN_WASM_HASH ?? (await upload(fees, 'berth_plan.wasm'));
console.log(`plan code ${planCode}`);
const made = await deployFixedPlan({
  network,
  payer: merchant,
  wasmHash: planCode,
  salt: sha256(Buffer.from(merchant.publicKey())),
  berth: contract,
  token,
  merchant: merchant.publicKey(),
  price: xlm(5),
  periodSeconds: PERIOD,
  trialSeconds: TRIAL,
  undoSeconds: UNDO,
  noticeSeconds: NOTICE,
  maxPauseSeconds: 300,
  maxUndos: 1,
});
const plan = made.plan;
console.log(`plan ${plan}  ${made.hash}`);
const terms = await fixedPlanTerms(network, plan);
const berth = new Berth({ contractId: contract, network });
check(
  'The plan opened the merchant account for itself: its owner is the plan, not a key',
  (await berth.account(terms.account))?.owner === plan,
  `account ${terms.account}`,
);
check(
  'The price, the period, the trial, the time to undo and one undo for each account are written in it',
  terms.price === xlm(5) &&
    terms.periodSeconds === PERIOD &&
    terms.trialSeconds === TRIAL &&
    terms.undoSeconds === UNDO &&
    terms.maxUndos === 1,
);
const born = await fixedPlanRecord(network, plan);
check(
  'Its record starts empty, with the time it was made',
  born.charges === 0 && born.undone === 0 && born.priceRises === 0 && born.since > now() - 120,
);

// A subscriber with a wallet: an account, 30 XLM, and a ceiling of 10 XLM every two minutes for this plan.
const asWallet = berth.as(wallet);
const a = (await asWallet.openAccount()).value;
await asWallet.deposit(a, token, xlm(30));
const agreedA = await asWallet.subscribe({
  payer: a,
  merchant: terms.account,
  token,
  limit: xlm(10),
  periodSeconds: PERIOD,
});
check('A subscriber agrees to at most 10 XLM every two minutes', agreedA.value > 0, agreedA.hash);
// The merchant notes the new subscriber before serving it: the account's one trial has begun.
const entered = await enterFixedPlan({
  network,
  plan,
  payer: merchant,
  subscriber: a,
  number: agreedA.value,
});
await refused(
  'Nothing is billed during the trial',
  () => billFixedPlan({ network, plan, payer: stranger, subscriber: a, number: agreedA.value }),
  /NotDue/,
);

await until(await fixedPlanDue(network, plan, a, agreedA.value), 'for the trial to end');
// Berth keeps a fee from each charge, so the merchant account receives a little less than the price.
// The plan charges only if the account could still give the whole price back.
const feeBps = (await berth.config()).fee_bps;
if (feeBps > 0) {
  await refused(
    'With nothing of its own in the account the merchant could not give a charge back whole: no charge',
    () => billFixedPlan({ network, plan, payer: stranger, subscriber: a, number: agreedA.value }),
    /FloatTooLow/,
  );
}
const float = await berth.as(merchant).deposit(terms.account, token, xlm(1));
await refused(
  'The merchant’s own key cannot charge: the account’s owner is the plan',
  () => berth.as(merchant).charge(a, agreedA.value, xlm(1)),
  /FAILED|sign|Auth|owner/i,
);
await refused(
  'The merchant cannot move money out of the account directly either',
  () => berth.as(merchant).withdraw(terms.account, token, merchant.publicKey(), xlm(1)),
  /FAILED|sign|Auth|owner/i,
);
const billedA = await billFixedPlan({ network, plan, payer: stranger, subscriber: a, number: agreedA.value });
check(
  'A stranger’s key bills the subscriber exactly the price; nobody’s signature is asked',
  billedA.amount === xlm(5) && (await berth.balance(a, token)) === xlm(25),
  billedA.hash,
);
await refused(
  'A second bill in the same period is refused, though the subscriber’s own limit would allow it',
  () => billFixedPlan({ network, plan, payer: stranger, subscriber: a, number: agreedA.value }),
  /NotDue/,
);
await refused(
  'The merchant cannot take the charge out through the plan while the subscriber can still undo',
  () =>
    payOutFixedPlan({ network, plan, payer: merchant, merchant, to: merchant.publicKey(), amount: xlm(5) }),
  /HeldBack/,
);
// The way a wallet does it on the account page: the page builds the call, the wallet signs the transaction.
const byWallet = async (call) => {
  const built = await buildCall({ network, contractId: contract, from: wallet.publicKey() }, call);
  const tx = TransactionBuilder.fromXDR(built, network.networkPassphrase);
  tx.sign(wallet);
  return submitSigned(network, tx.toXDR());
};
await refused(
  'A wallet that does not own the paying account cannot be asked to undo: nothing is built for it to sign',
  () =>
    buildCall(
      { network, contractId: contract, from: stranger.publicKey() },
      { call: 'plan_undo', plan, payer: a, number: agreedA.value },
    ),
  /must be signed by/,
);
// What the page lets a wallet sign is held to the code it knows; the plan's code must be among it.
{
  const built = await buildCall(
    { network, contractId: contract, from: wallet.publicKey() },
    { call: 'plan_undo', plan, payer: a, number: agreedA.value },
  );
  const codeOf = (name) => sha256(readFileSync(at(`packages/cli/wasm/${name}`))).toString('hex');
  const known = [codeOf('berth.wasm'), codeOf('berth_drop.wasm')];
  let alone = 'allowed';
  try {
    allowOnlyCode(built, known);
  } catch {
    alone = 'refused';
  }
  let withPlan = 'allowed';
  try {
    allowOnlyCode(built, [...known, codeOf('berth_plan.wasm')]);
  } catch {
    withPlan = 'refused';
  }
  check(
    'The call a wallet is asked to sign runs Berth and the plan in this repository, and nothing else',
    alone === 'refused' && withPlan === 'allowed',
  );
}
const pausedByWallet = await byWallet({
  call: 'plan_pause',
  plan,
  payer: a,
  number: agreedA.value,
  until: now() + 200,
});
check(
  'The subscriber’s wallet pauses, signing a transaction the page built',
  (await fixedPlanBill(network, plan, a, agreedA.value)).pausedUntil > now(),
  pausedByWallet,
);
const undoneHash = await byWallet({ call: 'plan_undo', plan, payer: a, number: agreedA.value });
const undone = { hash: undoneHash, amount: xlm(5) };
check(
  'The subscriber undoes the charge: all 5 XLM are back and the subscription is over',
  undone.amount === xlm(5) &&
    (await berth.balance(a, token)) === xlm(30) &&
    (await berth.subscription(a, agreedA.value))?.active === false,
  undone.hash,
);
await refused(
  'It cannot be undone twice',
  () =>
    undoFixedPlanBill({ network, plan, payer: fees, subscriber: a, number: agreedA.value, signer: wallet }),
  /NothingToUndo/,
);

// The same account subscribes again. The plan remembers it: no second trial, and no second undo.
const agreedAgain = await asWallet.subscribe({
  payer: a,
  merchant: terms.account,
  token,
  limit: xlm(10),
  periodSeconds: PERIOD,
});
const known = await fixedPlanPayer(network, plan, a);
check(
  'The plan remembers the account: its trial began with the first subscription, and it has undone once',
  known?.undos === 1 && known.trialFrom > 0 && known.trialFrom <= now(),
);
const billedAgainA = await billFixedPlan({
  network,
  plan,
  payer: stranger,
  subscriber: a,
  number: agreedAgain.value,
});
check(
  'Subscribed again, the account is billed at once: there is no second trial',
  billedAgainA.amount === xlm(5) && (await berth.balance(a, token)) === xlm(25),
  billedAgainA.hash,
);
await refused(
  'It cannot undo a second charge: the plan allows one undo for each account',
  () =>
    undoFixedPlanBill({
      network,
      plan,
      payer: fees,
      subscriber: a,
      number: agreedAgain.value,
      signer: wallet,
    }),
  /UndoUsed/,
);
// It can still cancel at any moment, and what it has not used of the two minutes comes back.
await new Promise((resolve) => setTimeout(resolve, 30_000));
const offered = await fixedPlanRefundNow(network, plan, a, agreedAgain.value);
const cancelledHash = await byWallet({ call: 'plan_cancel', plan, payer: a, number: agreedAgain.value });
const backA = (await berth.balance(a, token)) - xlm(25);
check(
  `The subscriber cancels in the middle of the period and gets ${fromUnits(backA)} of the 5 XLM back, without asking the merchant`,
  backA > 0n &&
    backA < xlm(5) &&
    backA <= offered &&
    (await berth.subscription(a, agreedAgain.value))?.active === false,
  cancelledHash,
);
const keptA = xlm(5) - backA;
check(
  `What the merchant earned of that charge, ${fromUnits(keptA)} XLM, is free to take out, and nothing of it is set aside`,
  (await fixedPlanHeld(network, plan)) === 0n && (await fixedPlanFree(network, plan)) >= keptA,
);
{
  const record = await fixedPlanRecord(network, plan);
  check(
    'The plan’s record counts it: two charges, one undone, one cancelled with a refund',
    record.charges === 2 &&
      record.undone === 1 &&
      record.cancelled === 1 &&
      record.refunded === xlm(5) + backA &&
      record.charged === xlm(10),
  );
}

// A subscriber with no wallet: a passkey owns the account, through its own small contract.
const passkeyCode = process.env.PASSKEY_WASM_HASH ?? (await upload(fees, 'berth_passkey.wasm'));
const passkey = softwarePasskey();
const owner = (
  await deployPasskeyAccount({
    network,
    payer: fees,
    wasmHash: passkeyCode,
    publicKey: passkey.publicKey,
    site: sha256('berth.example'),
    verified: true,
    salt: sha256(passkey.id),
  })
).account;
const as = (call) =>
  callAsPasskey({ network, contractId: contract, payer: fees, account: owner, sign: passkey.sign, call });
const signer = { account: owner, sign: passkey.sign };
const b = (await as({ call: 'open_account' })).value;
await payToAddress({ network, signer: stranger, to: berth.dropAddress(b), token, amount: xlm(30) });
await berth.as(fees).collect(b, token);
const agreedB = await as({
  call: 'subscribe',
  payer: b,
  merchant: terms.account,
  token,
  limit: xlm(10),
  periodSeconds: PERIOD,
});
check(
  'A subscriber with only a passkey agrees to at most 10 XLM every two minutes',
  agreedB.value > 0,
  agreedB.hash,
);

// The merchant raises the price. It is only announced: the old price stands until the notice has passed.
const raised = await announceFixedPlanPrice({ network, plan, payer: merchant, merchant, price: xlm(8) });
check(
  'The merchant announces 8 XLM; it can be charged only 45 seconds from now',
  raised.from >= now() + NOTICE - 20,
  raised.hash,
);
await until(await fixedPlanDue(network, plan, b, agreedB.value), 'for the trial to end');
const billedB = await billFixedPlan({ network, plan, payer: stranger, subscriber: b, number: agreedB.value });
check(
  'Billed right after the announcement, the subscriber still pays the old price',
  billedB.amount === xlm(5) && (await berth.balance(b, token)) === xlm(25),
  billedB.hash,
);
const firstBillAt = now();

// The subscriber pauses with a passkey: nothing is billed until the time they named.
const pausedUntil = firstBillAt + PERIOD + 30;
const paused = await pauseFixedPlan({
  network,
  plan,
  payer: fees,
  subscriber: b,
  number: agreedB.value,
  until: pausedUntil,
  signer,
});
await refused(
  'A pause longer than the plan allows is refused',
  () =>
    pauseFixedPlan({
      network,
      plan,
      payer: fees,
      subscriber: b,
      number: agreedB.value,
      until: now() + 900,
      signer,
    }),
  /PauseTooLong/,
);
await until(firstBillAt + PERIOD, 'for the next period');
await refused(
  'A period later the subscription is due, and is not billed: it is paused',
  () => billFixedPlan({ network, plan, payer: stranger, subscriber: b, number: agreedB.value }),
  /Paused/,
);
await until(pausedUntil, 'for the pause to end');
await refused(
  'Pausing again, a short pause counted from now, cannot put the charge off past the plan’s longest pause',
  () =>
    pauseFixedPlan({
      network,
      plan,
      payer: fees,
      subscriber: b,
      number: agreedB.value,
      until: now() + 290,
      signer,
    }),
  /PauseTooLong/,
);
const billedAgain = await billFixedPlan({
  network,
  plan,
  payer: stranger,
  subscriber: b,
  number: agreedB.value,
});
check(
  'After the pause and the notice it is billed the new price, which is inside what the subscriber signed',
  billedAgain.amount === xlm(8) && (await berth.balance(b, token)) === xlm(17),
  billedAgain.hash,
);

// The first charge of this subscriber paid for a period that is over and is the merchant's; the second can still be undone.
check(
  'One charge is set aside, the newer one, whole: it can still be undone',
  (await fixedPlanHeld(network, plan)) === xlm(8),
);
const free = await fixedPlanFree(network, plan);
check(
  'What is free is what the account holds beyond that',
  free === (await berth.balance(terms.account, token)) - xlm(8),
);
await refused(
  'The merchant cannot take out more than what is free',
  () =>
    payOutFixedPlan({
      network,
      plan,
      payer: merchant,
      merchant,
      to: merchant.publicKey(),
      amount: free + 1n,
    }),
  /HeldBack/,
);
const before = await tokenBalance(network, token, stranger.publicKey());
const paidOut = await payOutFixedPlan({
  network,
  plan,
  payer: merchant,
  merchant,
  to: stranger.publicKey(),
  amount: free,
});
check(
  `The merchant takes out the ${fromUnits(free)} XLM that are free, to an address it names`,
  (await tokenBalance(network, token, stranger.publicKey())) - before === free,
  paidOut.hash,
);
await refused(
  'Inside the time to undo, nothing of the newer charge can be freed',
  () => releaseFixedPlanBill({ network, plan, payer: stranger, subscriber: b, number: agreedB.value }),
  /TooEarly/,
);
await until(now() + UNDO, 'for the time to undo to pass');
const released = await releaseFixedPlanBill({
  network,
  plan,
  payer: stranger,
  subscriber: b,
  number: agreedB.value,
});
const stillHeld = await fixedPlanHeld(network, plan);
check(
  `Once the time to undo has passed, anyone frees what the charge has earned so far: ${fromUnits(xlm(8) - stillHeld)} of 8 XLM, and the rest stays set aside until its time has passed`,
  stillHeld > 0n && stillHeld < xlm(8) && (await fixedPlanFree(network, plan)) === xlm(8) - stillHeld,
  released.hash,
);
await refused(
  'The subscriber can no longer undo it',
  () => undoFixedPlanBill({ network, plan, payer: fees, subscriber: b, number: agreedB.value, signer }),
  /NothingToUndo|TooLate/,
);
const record = await fixedPlanRecord(network, plan);
check(
  'The record at the end: four charges, one undone, one cancelled with a refund, one price rise',
  record.charges === 4 &&
    record.undone === 1 &&
    record.cancelled === 1 &&
    record.priceRises === 1 &&
    record.priceCuts === 0 &&
    record.charged === xlm(23),
);

if (process.env.OUT && !failed) {
  const codeOf = (name) => sha256(readFileSync(at(`packages/cli/wasm/${name}`))).toString('hex');
  const call = (what, hash, fn, of) => ({ what, hash, does: { kind: 'call', fn, ...(of ? { of } : {}) } });
  writeFileSync(
    process.env.OUT,
    `${JSON.stringify(
      {
        network: 'testnet',
        contract,
        codeHash: codeOf('berth.wasm'),
        dropCodeHash: codeOf('berth_drop.wasm'),
        transactions: [
          {
            what: 'A plan is made: 5 XLM every two minutes, 20 seconds of trial, 30 seconds to undo, one undo for each account, 45 seconds of notice',
            hash: made.hash,
          },
          call(
            'A subscriber with a wallet agrees to at most 10 XLM every two minutes',
            agreedA.hash,
            'subscribe',
          ),
          call('The merchant puts 1 XLM of its own into the account', float.hash, 'deposit'),
          call('A stranger’s key bills the subscriber 5 XLM', billedA.hash, 'bill', plan),
          call('The merchant notes the new subscriber: its one trial has begun', entered.hash, 'enter', plan),
          call('The subscriber undoes the charge and gets 5 XLM back', undone.hash, 'undo', plan),
          call('The same account subscribes again', agreedAgain.hash, 'subscribe'),
          call('It is billed at once: no second trial', billedAgainA.hash, 'bill', plan),
          call(
            `It cancels in the middle of the period: ${fromUnits(backA)} of 5 XLM come back, ${fromUnits(keptA)} are the merchant’s`,
            cancelledHash,
            'cancel',
            plan,
          ),
          call(
            'A subscriber with only a passkey agrees to at most 10 XLM every two minutes',
            agreedB.hash,
            'subscribe',
          ),
          call('The merchant announces a price of 8 XLM', raised.hash, 'announce_price', plan),
          call('Billed at once, the subscriber pays the old price', billedB.hash, 'bill', plan),
          call('The subscriber pauses with a passkey', paused.hash, 'pause', plan),
          call('After the pause and the notice, 8 XLM are billed', billedAgain.hash, 'bill', plan),
          call('The merchant takes out what was earned', paidOut.hash, 'pay_out', plan),
          call(
            'What the last charge has earned so far is freed once its time to undo has passed',
            released.hash,
            'release',
            plan,
          ),
        ],
        expect: [
          {
            check: 'plan',
            account: String(terms.account),
            plan,
            price: String(xlm(8)),
            undone: 1,
            cancelled: 1,
            refunded: String(record.refunded),
            priceRises: 1,
            says: 'the merchant account belongs to the plan from its first moment; its own record counts one charge undone, one cancellation with a refund and one price rise, after notice',
          },
          {
            check: 'subscription',
            payer: String(a),
            number: agreedAgain.value,
            active: false,
            chargedTotal: String(xlm(5)),
            says: `the same account again: billed 5 XLM with no second trial, cancelled in the middle of the period, ${fromUnits(backA)} XLM returned by the plan`,
          },
          {
            check: 'subscription',
            payer: String(a),
            number: agreedA.value,
            active: false,
            chargedTotal: String(xlm(5)),
            says: 'billed once by a stranger’s key, then undone by the subscriber: the 5 XLM went back',
          },
          {
            check: 'subscription',
            payer: String(b),
            number: agreedB.value,
            active: true,
            chargedTotal: String(xlm(13)),
            says: 'a passkey’s subscription, billed 5 XLM and, after a pause and a price rise with notice, 8 XLM',
          },
          {
            check: 'passkey',
            account: String(b),
            owner,
            says: 'the second subscriber has no wallet; its pause was signed by a passkey',
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
}
console.log(failed ? `${failed} FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);
