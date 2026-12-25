// A subscription paid from the subscriber's own wallet, end to end on testnet.
//
// A purse contract (contracts/purse) is made for the deployed Berth
// contract. A subscriber opens an account and pays nothing into it, agrees
// to at most 10 XLM every two minutes, gives the purse an allowance on the
// token and enrolls. The merchant charges 5 XLM and the money leaves the
// wallet in that transaction; a charge above what the limit leaves is
// refused, a stranger cannot make anything move, a plan contract is billed
// by a stranger's key from the wallet once a period, the merchant's biller
// charges an account that holds nothing, and the subscriber's ways out are
// tried: an allowance of zero, and leaving.
//
//   node scripts/purse.mjs
//
// OUT=<file> writes what happened, for `berth verify`. PURSE_WASM_HASH and
// PLAN_WASM_HASH skip the uploads when the code is on the network already.
// The keys it makes are kept in .berth/keys, which git ignores.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  approvePurse,
  billFromWallet,
  buildPurseCall,
  chargeFromWallet,
  deployFixedPlan,
  deployPurse,
  enrollPurse,
  fixedPlanTerms,
  fromUnits,
  fundFromWallet,
  fundWithFriendbot,
  leavePurse,
  nativeToken,
  purseAllowance,
  purseAllowanceUntil,
  purseBerth,
  purseRoom,
  purseShortfall,
  purseWalletOf,
  submitSigned,
  toUnits,
  tokenBalance,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const contract =
  process.env.BERTH_CONTRACT ??
  /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(readFileSync(at('apps/web/src/reference.ts'), 'utf8'))?.[1];
if (!contract) throw new Error('no reference contract in apps/web/src/reference.ts');
const network = TESTNET;
const token = nativeToken(network);
const server = new rpc.Server(network.rpcUrl);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const xlm = (n) => toUnits(String(n));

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

/** What the network charged for a transaction, in stroops, as Horizon gives it. */
async function feeOf(hash) {
  for (let i = 0; i < 20; i += 1) {
    const answer = await fetch(`${network.horizonUrl}/transactions/${hash}`);
    if (answer.ok) return BigInt((await answer.json()).fee_charged);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`the fee of transaction ${hash} could not be read`);
}
const costs = [];
/** Notes a step's fee, to print with the rest at the end. */
const cost = async (step, hash) => {
  costs.push({ step, hash, fee: await feeOf(hash) });
  return hash;
};

/** Puts a contract's code on the network and returns its hash. */
async function upload(payer, file, step) {
  const wasm = readFileSync(at(`packages/cli/wasm/${file}`));
  const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(120)
    .build();
  let ready;
  for (let tries = 0; ; tries += 1) {
    try {
      ready = await server.prepareTransaction(tx);
      break;
    } catch (error) {
      // A public node under load refuses a simulation it would run a moment later.
      if (tries >= 5 || !/queue full|retry later/i.test(JSON.stringify(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  ready.sign(payer);
  const sent = await server.sendTransaction(ready);
  for (let i = 0; i < 60; i += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === 'SUCCESS') {
      await cost(step, sent.hash);
      return sha256(wasm).toString('hex');
    }
    if (got.status === 'FAILED') throw new Error(`the upload failed: ${sent.hash}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('the upload was not seen on the ledger');
}

// The merchant, a subscriber's wallet, a stranger who only sends transactions, and a key that pays for the setup.
const keys = {
  merchant: Keypair.random(),
  wallet: Keypair.random(),
  stranger: Keypair.random(),
  fees: Keypair.random(),
};
const { merchant, wallet, stranger, fees } = keys;
mkdirSync(at('.berth/keys'), { recursive: true });
for (const [name, key] of Object.entries(keys)) {
  writeFileSync(at(`.berth/keys/purse-${name}.secret`), `${key.secret()}\n`, { mode: 0o600 });
}
await Promise.all(Object.values(keys).map((key) => fundWithFriendbot(network, key.publicKey())));

const purseCode =
  process.env.PURSE_WASM_HASH ??
  (await upload(fees, 'berth_purse.wasm', 'putting the purse code on the network, once for all purses'));
console.log(`purse code ${purseCode}`);
const made = await deployPurse({
  network,
  payer: fees,
  wasmHash: purseCode,
  salt: sha256(Buffer.from(fees.publicKey())),
  berth: contract,
});
const purse = made.purse;
await cost('making the purse, once for a Berth contract', made.hash);
console.log(`purse ${purse}  ${made.hash}`);
check(
  'The purse pays into the deployed Berth contract and nowhere else',
  (await purseBerth(network, purse)) === contract,
);

const berth = new Berth({ contractId: contract, network });
const asMerchant = berth.as(merchant);
const asWallet = berth.as(wallet);
const shop = (await asMerchant.openAccount()).value;
const inWallet = () => tokenBalance(network, token, wallet.publicKey());
const inPurse = () => tokenBalance(network, token, purse);
/** What reaches the merchant account from a charge: Berth keeps its fee. */
const feeBps = BigInt((await berth.config()).fee_bps);
const net = (amount) => amount - (amount * feeBps) / 10_000n;

// The subscriber: an account with nothing in it, and a ceiling of 10 XLM every two minutes.
const PERIOD = 120;
const a = (await asWallet.openAccount()).value;
const agreed = await asWallet.subscribe({
  payer: a,
  merchant: shop,
  token,
  limit: xlm(10),
  periodSeconds: PERIOD,
});
await cost('the subscriber agrees to a limit (Berth, as without a purse)', agreed.hash);
check(
  'A subscriber agrees to at most 10 XLM every two minutes and pays nothing in',
  agreed.value > 0 && (await berth.balance(a, token)) === 0n,
  agreed.hash,
);
await refused(
  'Without the purse the merchant cannot charge: the account holds nothing',
  () => asMerchant.charge(a, agreed.value, xlm(5)),
  /InsufficientBalance/,
);
await refused(
  'Before the wallet enrolled, the purse moves nothing for it',
  () => chargeFromWallet({ network, purse, merchant, subscriber: a, number: agreed.value, amount: xlm(5) }),
  /NotEnrolled/,
);

// The two things the subscriber signs, the way a wallet does it: the page builds the call, the wallet signs it.
const byWallet = async (call) => {
  const built = await buildPurseCall({ network, from: wallet.publicKey() }, call);
  const tx = TransactionBuilder.fromXDR(built, network.networkPassphrase);
  tx.sign(wallet);
  return submitSigned(network, tx.toXDR());
};
await refused(
  'A stranger cannot enroll its own wallet for the subscriber’s account',
  () => enrollPurse({ network, purse, payer: stranger, account: a, wallet: stranger }),
  /NotOwner/,
);
const enrolled = await byWallet({ call: 'purse_enroll', purse, account: a });
await cost('the subscriber enrolls the account, once', enrolled);
check(
  'The subscriber’s wallet enrolls the account it owns',
  (await purseWalletOf(network, purse, a)) === wallet.publicKey(),
  enrolled,
);
await refused(
  'Enrolled but with no allowance, nothing moves',
  () => chargeFromWallet({ network, purse, merchant, subscriber: a, number: agreed.value, amount: xlm(5) }),
  /AllowanceTooLow/,
);
const until = await purseAllowanceUntil(network);
const approved = await byWallet({ call: 'purse_approve', purse, token, amount: xlm(40), until });
await cost('the subscriber allows the purse 40 XLM for 90 days', approved);
check(
  'The wallet allows the purse up to 40 XLM for 90 days; the money stays in the wallet',
  (await purseAllowance(network, { token, wallet: wallet.publicKey(), purse })) === xlm(40) &&
    (await berth.balance(a, token)) === 0n,
  approved,
);
check(
  'The purse says what a charge of 5 XLM would take from the wallet, and what the limit leaves',
  (await purseShortfall(network, purse, a, agreed.value, xlm(5))) === xlm(5) &&
    (await purseRoom(network, purse, a, agreed.value)) === xlm(10),
);

// A stranger signs the same call the merchant would. The purse asks the owner of the merchant account.
let before = await inWallet();
await refused(
  'A stranger cannot make the purse move the subscriber’s money',
  () =>
    chargeFromWallet({
      network,
      purse,
      merchant: stranger,
      subscriber: a,
      number: agreed.value,
      amount: xlm(5),
    }),
  /sign|Auth|must be signed/i,
);
await refused(
  'Nor pay it into the account without a charge',
  () =>
    fundFromWallet({
      network,
      purse,
      merchant: stranger,
      subscriber: a,
      number: agreed.value,
      amount: xlm(5),
    }),
  /sign|Auth|must be signed/i,
);
check('Nothing left the wallet', (await inWallet()) === before);

// The charge. The wallet signs nothing and pays no fee: the merchant sends it.
const shopBefore = await berth.balance(shop, token);
const charged = await chargeFromWallet({
  network,
  purse,
  merchant,
  subscriber: a,
  number: agreed.value,
  amount: xlm(5),
});
await cost('a charge that takes the money from the wallet (paid by the merchant)', charged.hash);
check(
  'The merchant charges 5 XLM: they leave the wallet in that transaction and reach the merchant account',
  charged.moved === xlm(5) &&
    before - (await inWallet()) === xlm(5) &&
    (await berth.balance(shop, token)) - shopBefore === net(xlm(5)) &&
    (await berth.balance(a, token)) === 0n,
  charged.hash,
);
check('The purse holds nothing after it', (await inPurse()) === 0n);
before = await inWallet();
await refused(
  'A second charge above what the limit leaves in this period is refused, though the allowance would cover it',
  () => chargeFromWallet({ network, purse, merchant, subscriber: a, number: agreed.value, amount: xlm(6) }),
  /AboveLimit/,
);
check('Nothing left the wallet', (await inWallet()) === before);

// A plan the merchant cannot break, billed from the wallet by a key that is nobody's.
const planCode =
  process.env.PLAN_WASM_HASH ??
  (await upload(fees, 'berth_plan.wasm', 'putting the plan code on the network'));
const plan = (
  await deployFixedPlan({
    network,
    payer: merchant,
    wasmHash: planCode,
    salt: sha256(Buffer.from(merchant.publicKey())),
    berth: contract,
    token,
    merchant: merchant.publicKey(),
    price: xlm(3),
    periodSeconds: PERIOD,
  })
).plan;
const terms = await fixedPlanTerms(network, plan);
const planned = await asWallet.subscribe({
  payer: a,
  merchant: terms.account,
  token,
  limit: xlm(6),
  periodSeconds: PERIOD,
});
before = await inWallet();
const billed = await billFromWallet({
  network,
  purse,
  plan,
  payer: stranger,
  subscriber: a,
  number: planned.value,
});
await cost('a plan billed from the wallet (paid by whoever sends it)', billed.hash);
check(
  'A stranger’s key bills the plan’s 3 XLM from the wallet; nobody’s signature is asked',
  billed.moved === xlm(3) &&
    before - (await inWallet()) === xlm(3) &&
    (await berth.balance(terms.account, token)) === net(xlm(3)),
  billed.hash,
);
before = await inWallet();
await refused(
  'Billed again in the same period, the plan refuses and nothing leaves the wallet',
  () => billFromWallet({ network, purse, plan, payer: stranger, subscriber: a, number: planned.value }),
  /NotDue/,
);
check(
  'Nothing left the wallet, and the purse holds nothing',
  (await inWallet()) === before && (await inPurse()) === 0n,
);

// The merchant's biller. It finds the account short, and with the purse it charges the wallet instead.
const basic = await asWallet.subscribe({
  payer: a,
  merchant: shop,
  token,
  limit: xlm(4),
  periodSeconds: PERIOD,
});
before = await inWallet();
const plain = await asMerchant.bill(a, basic.value, xlm(4));
check(
  'The biller without the purse finds the account short and charges nothing',
  plain.before.state === 'short' && plain.charged === 0n,
);
const byBiller = await asMerchant.withPurse(purse).bill(a, basic.value, xlm(4));
if (byBiller.hash) await cost('the biller charging from the wallet', byBiller.hash);
check(
  'The same biller with the purse charges the 4 XLM from the wallet',
  byBiller.charged === xlm(4) && before - (await inWallet()) === xlm(4),
  byBiller.hash,
);
const again = await asMerchant.withPurse(purse).bill(a, basic.value, xlm(4));
check('Asked again in the same period it charges nothing: the period is paid', again.charged === 0n);

// The subscriber's ways out. The first asks nothing of the purse: the allowance is the token's.
before = await inWallet();
const zeroed = await approvePurse({ network, payer: fees, wallet, purse, token, amount: 0n });
await refused(
  'With the allowance set to zero, the rest of the limit cannot be taken',
  () => chargeFromWallet({ network, purse, merchant, subscriber: a, number: agreed.value, amount: xlm(5) }),
  /AllowanceTooLow/,
);
await approvePurse({ network, payer: fees, wallet, purse, token, amount: xlm(40) });
const left = await leavePurse({ network, purse, payer: fees, account: a, wallet });
await cost('the subscriber leaves', left.hash);
await refused(
  'After leaving nothing moves, though the allowance is there again',
  () => chargeFromWallet({ network, purse, merchant, subscriber: a, number: agreed.value, amount: xlm(5) }),
  /NotEnrolled/,
);
check('Through all of that nothing left the wallet', (await inWallet()) === before);
const back = await enrollPurse({ network, purse, payer: fees, account: a, wallet });
check(
  'Enrolling again turns it back on',
  (await purseShortfall(network, purse, a, agreed.value, xlm(5))) === xlm(5),
  back.hash,
);

// What it costs once nothing new is stored, beside the way without a purse: a period later, the same charge
// again from the wallet, and a charge from money the subscriber paid in ahead of time.
const next = Number((await berth.subscription(a, basic.value)).period_start) + PERIOD + 6;
const wait = next - Math.floor(Date.now() / 1000);
if (wait > 0) {
  console.log(`     waiting ${wait} s for the next period`);
  await new Promise((resolve) => setTimeout(resolve, wait * 1000));
}
before = await inWallet();
const later = await chargeFromWallet({
  network,
  purse,
  merchant,
  subscriber: a,
  number: agreed.value,
  amount: xlm(5),
});
await cost('a later charge from the wallet, with nothing new to store (paid by the merchant)', later.hash);
check(
  'A period later the merchant charges 5 XLM from the wallet again',
  later.moved === xlm(5) && before - (await inWallet()) === xlm(5),
  later.hash,
);
const paidIn = await asWallet.deposit(a, token, xlm(4));
await cost('for comparison, without a purse: the subscriber pays 4 XLM in ahead of time', paidIn.hash);
const direct = await asMerchant.charge(a, basic.value, xlm(4));
await cost('for comparison, without a purse: a charge from money that was paid in', direct.hash);
check(
  'An account that was paid into is charged as ever, and the wallet is left alone',
  (await berth.balance(a, token)) === 0n,
  direct.hash,
);
check('The purse holds nothing at the end', (await inPurse()) === 0n);

console.log('\nWhat each step cost on the network:');
for (const one of costs) console.log(`  ${fromUnits(one.fee).padStart(10)} XLM  ${one.step}  ${one.hash}`);

if (process.env.OUT && !failed) {
  const codeOf = (name) => sha256(readFileSync(at(`packages/cli/wasm/${name}`))).toString('hex');
  const call = (what, hash, fn, of) => ({ what, hash, does: { kind: 'call', fn, ...(of ? { of } : {}) } });
  const total = (number) => berth.subscription(a, number).then((found) => String(found.charged_total));
  writeFileSync(
    process.env.OUT,
    `${JSON.stringify(
      {
        network: 'testnet',
        contract,
        codeHash: codeOf('berth.wasm'),
        dropCodeHash: codeOf('berth_drop.wasm'),
        transactions: [
          { what: 'A purse is made for this contract', hash: made.hash, does: { kind: 'deploy', of: purse } },
          call(
            'A subscriber agrees to at most 10 XLM every two minutes and pays nothing in',
            agreed.hash,
            'subscribe',
          ),
          call('The subscriber’s wallet enrolls the account with the purse', enrolled, 'enroll', purse),
          call('The wallet allows the purse up to 40 XLM for 90 days', approved, 'approve', token),
          call(
            'The merchant charges 5 XLM and they leave the wallet in this transaction',
            charged.hash,
            'fund_and_charge',
            purse,
          ),
          call('A stranger’s key bills a plan’s 3 XLM from the wallet', billed.hash, 'fund_and_bill', purse),
          call(
            'The merchant’s biller charges 4 XLM from the wallet of an account that holds nothing',
            byBiller.hash,
            'fund_and_charge',
            purse,
          ),
          call('The subscriber sets the allowance to zero', zeroed.hash, 'approve', token),
          call('The subscriber leaves the purse', left.hash, 'leave', purse),
          call('The subscriber enrolls again', back.hash, 'enroll', purse),
          call(
            'A period later the merchant charges 5 XLM from the wallet again',
            later.hash,
            'fund_and_charge',
            purse,
          ),
        ],
        expect: [
          {
            check: 'purse',
            purse,
            account: String(a),
            wallet: wallet.publicKey(),
            says: 'the subscriber never paid into the account; every charge took the money from the wallet at that moment',
          },
          {
            check: 'subscription',
            payer: String(a),
            number: agreed.value,
            active: true,
            chargedTotal: await total(agreed.value),
            says: 'charged 5 XLM from the wallet in each of two periods; a second charge of 6 XLM in the first was refused',
          },
          {
            check: 'subscription',
            payer: String(a),
            number: planned.value,
            active: true,
            chargedTotal: await total(planned.value),
            says: 'a plan, billed once from the wallet by a stranger’s key; the second bill in the period was refused',
          },
          {
            check: 'subscription',
            payer: String(a),
            number: basic.value,
            active: true,
            chargedTotal: await total(basic.value),
            says: 'charged by the merchant’s biller, which found the account short and took the price from the wallet; a period later charged from money paid in by hand',
          },
          {
            check: 'plan',
            account: String(terms.account),
            plan,
            price: String(xlm(3)),
            says: 'the plan that was billed from the wallet',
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
