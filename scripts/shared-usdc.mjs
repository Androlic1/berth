// Makes the shared USDC subscription the landing page charges: an account
// that holds Circle's test USDC in the contract, a shop with a public demo
// key, and the account's standing limit for that shop, at most 0.05 USDC a
// minute. A visitor's press charges 0.01 USDC under it with the shop's key
// and is refused above the limit, so nobody needs USDC of their own.
//
//   npm run build
//   PAYER_KEY_FILE=/path/outside/the/repo PAYER=<account id> node scripts/shared-usdc.mjs
//
// PAYER is an account on the reference deployment owned by the key in
// PAYER_KEY_FILE; whatever USDC that key holds is paid into it through its
// drop address. Only the shop's key is kept, and it is public on purpose.
// Writes apps/web/src/shared-usdc.ts.
import { readFileSync, writeFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  assetToken,
  fromUnits,
  fundWithFriendbot,
  payToAddress,
  tokenBalance,
  toUnits,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const contract = /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(
  readFileSync(at('apps/web/src/reference.ts'), 'utf8'),
)?.[1];
if (!contract) throw new Error('no reference contract in apps/web/src/reference.ts');
if (!process.env.PAYER_KEY_FILE || !/^\d+$/.test(process.env.PAYER ?? ''))
  throw new Error('set PAYER_KEY_FILE and PAYER');
const payerKey = Keypair.fromSecret(readFileSync(process.env.PAYER_KEY_FILE, 'utf8').trim());
const payer = BigInt(process.env.PAYER);
/** Circle's USDC on Stellar testnet. */
const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const usdc = assetToken(TESTNET, 'USDC', ISSUER);

const shopKey = Keypair.random();
await fundWithFriendbot(TESTNET, shopKey.publicKey());
const berth = new Berth({ contractId: contract, network: TESTNET });
const asPayer = berth.as(payerKey);
const asShop = berth.as(shopKey);

const shop = await asShop.openAccount();
console.log(`shop account ${shop.value}  ${shop.hash}`);
const agreed = await asPayer.subscribe({
  payer,
  merchant: shop.value,
  token: usdc,
  limit: toUnits('0.05'),
  periodSeconds: 60,
});
console.log(`subscription ${payer}/${agreed.value}, at most 0.05 USDC a minute  ${agreed.hash}`);
const inWallet = await tokenBalance(TESTNET, usdc, payerKey.publicKey());
if (inWallet > 0n) {
  const sent = await payToAddress({
    network: TESTNET,
    signer: payerKey,
    token: usdc,
    to: berth.dropAddress(payer),
    amount: inWallet,
  });
  const collected = await asPayer.collect(payer, usdc);
  console.log(`${fromUnits(inWallet)} USDC paid into account ${payer}  ${sent}  ${collected.hash}`);
}
const charged = await asShop.charge(payer, agreed.value, toUnits('0.01'));
console.log(`first charge of 0.01 USDC  ${charged.hash}`);

writeFileSync(
  at('apps/web/src/shared-usdc.ts'),
  `/**
 * A standing subscription in Circle's test USDC on the reference deployment
 * that every visitor of the landing page may charge: account ${payer} holds
 * USDC in the contract and has agreed that the demo shop takes at most
 * 0.05 USDC a minute. A press charges 0.01 USDC under it and is refused
 * above the limit, so a visitor needs no USDC.
 *
 * The shop's key is public on purpose. It is a testnet key that owns
 * nothing but the demo shop's account. With it anyone can charge inside the
 * limit, which is what the page does; they can also end the subscription,
 * and then scripts/shared-usdc.mjs makes a new one. That script writes this file.
 */
export const SHARED_USDC = {
  contract: '${contract}',
  token: '${usdc}',
  payer: ${payer}n,
  shop: ${shop.value}n,
  subscription: ${agreed.value},
  shopSecret: '${shopKey.secret()}',
};
`,
);
console.log('wrote apps/web/src/shared-usdc.ts');
