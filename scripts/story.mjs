// Makes the standing plan the first card of the landing page subscribes to:
// 2 XLM every ten minutes, written in a plan contract on the reference
// deployment. A visitor's press subscribes, is billed, sees a second bill
// refused and cancels, and the plan returns the part of the ten minutes
// that was not used.
//
//   npm run build
//   node scripts/story.mjs
//
// The plan's merchant key is kept in .berth/keys, which git ignores, and is
// used for nothing after this run: nobody can change the price, close the
// plan or take its income out, so the card keeps working for every visitor.
// The merchant puts 20 XLM of its own into the plan's account, out of which
// the plan covers Berth's fee on what it gives back. PLAN_WASM_HASH skips
// the upload when the code is on the network already. Writes
// apps/web/src/story.ts.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  billFixedPlan,
  cancelFixedPlan,
  deployFixedPlan,
  fixedPlanRecord,
  fixedPlanTerms,
  fromUnits,
  fundWithFriendbot,
  nativeToken,
  toUnits,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const contract = /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(
  readFileSync(at('apps/web/src/reference.ts'), 'utf8'),
)?.[1];
if (!contract) throw new Error('no reference contract in apps/web/src/reference.ts');
const network = TESTNET;
const token = nativeToken(network);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

const merchant = Keypair.random();
const visitor = Keypair.random();
mkdirSync(at('.berth/keys'), { recursive: true });
writeFileSync(at('.berth/keys/story-merchant.secret'), `${merchant.secret()}\n`, { mode: 0o600 });
await Promise.all([merchant, visitor].map((key) => fundWithFriendbot(network, key.publicKey())));

let planCode = process.env.PLAN_WASM_HASH;
if (!planCode) {
  const wasm = readFileSync(at('packages/cli/wasm/berth_plan.wasm'));
  const server = new rpc.Server(network.rpcUrl);
  const tx = new TransactionBuilder(await server.getAccount(merchant.publicKey()), {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(120)
    .build();
  const ready = await server.prepareTransaction(tx);
  ready.sign(merchant);
  const sent = await server.sendTransaction(ready);
  for (let i = 0; ; i += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === 'SUCCESS') break;
    if (got.status === 'FAILED' || i > 60) throw new Error(`the upload failed: ${sent.hash}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  planCode = sha256(wasm).toString('hex');
}

const PRICE = toUnits('2');
const PERIOD = 600;
const made = await deployFixedPlan({
  network,
  payer: merchant,
  wasmHash: planCode,
  salt: sha256(Buffer.from(merchant.publicKey())),
  berth: contract,
  token,
  merchant: merchant.publicKey(),
  price: PRICE,
  periodSeconds: PERIOD,
  // A higher price could be charged only a week after it was announced, and nobody holds the key to announce one.
  noticeSeconds: 7 * 86_400,
  maxUndos: 0,
});
const plan = made.plan;
const terms = await fixedPlanTerms(network, plan);
console.log(`plan ${plan}, merchant account ${terms.account}  ${made.hash}`);
const berth = new Berth({ contractId: contract, network });
const float = await berth.as(merchant).deposit(terms.account, token, toUnits('20'));
console.log(`20 XLM of the merchant's own in the plan's account  ${float.hash}`);

// One run of what the card does, so that the plan's record does not start at nothing.
const asVisitor = berth.as(visitor);
const payer = (await asVisitor.openAccount()).value;
await asVisitor.deposit(payer, token, toUnits('5'));
const agreed = await asVisitor.subscribe({
  payer,
  merchant: terms.account,
  token,
  limit: PRICE,
  periodSeconds: PERIOD,
});
const billed = await billFixedPlan({
  network,
  plan,
  payer: visitor,
  subscriber: payer,
  number: agreed.value,
});
console.log(`billed ${fromUnits(billed.amount)} XLM  ${billed.hash}`);
const cancelled = await cancelFixedPlan({
  network,
  plan,
  payer: visitor,
  subscriber: payer,
  number: agreed.value,
  signer: visitor,
});
console.log(`cancelled, ${fromUnits(cancelled.refund)} XLM back  ${cancelled.hash}`);
const record = await fixedPlanRecord(network, plan);
if (record.charges !== 1 || record.cancelled !== 1 || cancelled.refund <= 0n || cancelled.refund >= PRICE)
  throw new Error('the first run did not go as the card expects');

writeFileSync(
  at('apps/web/src/story.ts'),
  `/**
 * The standing plan the first card of the landing page subscribes to, on
 * the reference deployment: 2 XLM every ten minutes, written in a plan
 * contract that owns its merchant account. A press subscribes with the test
 * key of this browser, is billed, and cancels; the plan returns the part of
 * the ten minutes that was not used.
 *
 * The key of the plan's merchant was used to make it and for nothing since,
 * and it is not published: nobody can change the price, close the plan or
 * take its income out. It is made by scripts/story.mjs, which writes this
 * file.
 */
export const STORY = {
  contract: '${contract}',
  plan: '${plan}',
  account: ${terms.account}n,
  price: ${PRICE}n,
  periodSeconds: ${PERIOD},
};
`,
);
console.log('wrote apps/web/src/story.ts');
