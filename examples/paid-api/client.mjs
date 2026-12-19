// The other side of server.mjs: a program with a budget. It subscribes
// once with a limit, then calls the API until the limit stops it.
//
//   BERTH_CONTRACT=C...  CLIENT_SECRET=S...  MERCHANT_ACCOUNT=1  node client.mjs
//
// CLIENT_SECRET needs test XLM. Optional: API (default http://localhost:8787),
// LIMIT (default 0.2 XLM per hour), CALLS (default 6).
import { Keypair } from '@stellar/stellar-sdk';
import { Berth, TESTNET, fromUnits, nativeToken, toUnits } from '@berth/sdk';

if (!process.env.BERTH_CONTRACT || !process.env.CLIENT_SECRET) {
  console.error('set BERTH_CONTRACT and CLIENT_SECRET, see README.md');
  process.exit(1);
}
const API = process.env.API ?? 'http://localhost:8787';
const LIMIT = toUnits(process.env.LIMIT ?? '0.2');
const key = Keypair.fromSecret(process.env.CLIENT_SECRET);
const berth = new Berth({ contractId: process.env.BERTH_CONTRACT, network: TESTNET }).as(key);
const token = nativeToken(TESTNET);

const first = await fetch(`${API}/fact`);
console.log(`without paying: HTTP ${first.status}`, (await first.json()).error);

const account = (await berth.openAccount()).value;
await berth.deposit(account, token, toUnits('1'));
const number = (
  await berth.subscribe({
    payer: account,
    merchant: BigInt(process.env.MERCHANT_ACCOUNT ?? '1'),
    token,
    limit: LIMIT,
    periodSeconds: 3600,
  })
).value;
const name = `${account}/${number}`;
console.log(`subscribed as ${name}: at most ${fromUnits(LIMIT)} XLM per hour`);

for (let call = 1; call <= Number(process.env.CALLS ?? 6); call += 1) {
  const time = Math.floor(Date.now() / 1000);
  const proof = Buffer.from(key.sign(Buffer.from(`berth-api:${name}:${time}`))).toString('hex');
  const response = await fetch(`${API}/fact`, {
    headers: { 'x-berth-subscription': name, 'x-berth-proof': `${time}.${proof}` },
  });
  const body = await response.json();
  console.log(`call ${call}: HTTP ${response.status}`, body.fact ?? body.error);
}
