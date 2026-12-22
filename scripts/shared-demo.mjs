// Makes the shared demo accounts the landing page falls back on when testnet
// prices the opening of new entries out of reach (apps/web/src/shared-demo.ts
// says what they are for):
//
//   npm run build
//   node scripts/shared-demo.mjs [contract]
//
// With no argument it uses the reference deployment named in
// apps/web/src/reference.ts. It makes three keys funded by the faucet, opens
// a payer account and a shop account, has the payer agree to at most 1 XLM a
// minute, and runs one payment through the payer's drop address and one
// charge, so that every entry a visitor's run touches exists already. Then
// it writes apps/web/src/shared-demo.ts. Only the shop's key is kept, and it
// is public on purpose. Opening the entries costs whatever the network asks
// that day; the script prints it.
import { readFileSync, writeFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { Berth, TESTNET, fundWithFriendbot, nativeToken, payToAddress, toUnits } from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const contract =
  process.argv[2] ??
  /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(readFileSync(at('apps/web/src/reference.ts'), 'utf8'))?.[1];
if (!/^C[A-Z2-7]{55}$/.test(contract ?? ''))
  throw new Error('no contract: name one, or run scripts/reference.mjs first');

const xlm = nativeToken(TESTNET);
const paid = async (what, hash) => {
  // Horizon learns of a transaction a moment after the RPC does.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const answer = await fetch(`${TESTNET.horizonUrl}/transactions/${hash}`);
    if (answer.ok) {
      console.log(`${what}: ${Number((await answer.json()).fee_charged) / 1e7} XLM  ${hash}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  console.log(`${what}: ${hash}`);
};

const [payerKey, shopKey, visitorKey] = [Keypair.random(), Keypair.random(), Keypair.random()];
for (const key of [payerKey, shopKey, visitorKey]) await fundWithFriendbot(TESTNET, key.publicKey());
const berth = new Berth({ contractId: contract, network: TESTNET });
const asPayer = berth.as(payerKey);
const asShop = berth.as(shopKey);

const payer = await asPayer.openAccount();
await paid(`payer account ${payer.value}`, payer.hash);
const shop = await asShop.openAccount();
await paid(`shop account ${shop.value}`, shop.hash);
const agreed = await asPayer.subscribe({
  payer: payer.value,
  merchant: shop.value,
  token: xlm,
  limit: toUnits('1'),
  periodSeconds: 60,
});
await paid(`subscription ${payer.value}/${agreed.value}, at most 1 XLM a minute`, agreed.hash);
const sent = await payToAddress({
  network: TESTNET,
  signer: visitorKey,
  token: xlm,
  to: berth.dropAddress(payer.value),
  amount: toUnits('5'),
});
await paid('first transfer to the drop address', sent);
const collected = await berth.as(visitorKey).collect(payer.value, xlm);
await paid('first collection', collected.hash);
const charged = await asShop.charge(payer.value, agreed.value, toUnits('1'));
await paid('first charge', charged.hash);

writeFileSync(
  at('apps/web/src/shared-demo.ts'),
  `/**
 * Accounts on the reference deployment that every visitor of the landing
 * page may use, for when testnet prices the opening of new entries out of
 * reach: a payer account, a shop account, and a standing subscription from
 * the first to the second, at most 1 XLM a minute. Paying into an account
 * that exists and charging a subscription that exists create no entry, so
 * they cost the network's floor whatever storage costs.
 *
 * The shop's key is public on purpose. It is a testnet key that owns
 * nothing but that demo account. With it anyone can charge the demo
 * subscription inside its limit, which is what the page does; they can
 * also end it, and then this script makes a new pair. It is made
 * by scripts/shared-demo.mjs, which writes this file.
 */
export const SHARED_DEMO = {
  contract: '${contract}',
  payer: ${payer.value}n,
  shop: ${shop.value}n,
  subscription: ${agreed.value},
  shopSecret: '${shopKey.secret()}',
};
`,
);
console.log('wrote apps/web/src/shared-demo.ts');
