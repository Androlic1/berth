// A subscriber with no wallet, on the test network, end to end.
//
// A passkey is made here in software, as a phone would hold it. An account
// contract is deployed for it and opens an account on the reference Berth.
// Money reaches that account at its drop address, the way a withdrawal from
// an exchange would. The passkey then agrees to a subscription, the shop
// charges under it, a charge above the limit is refused, and the passkey
// cancels and takes the rest out. A stranger's passkey is refused on the way.
//
//   npm run build && node scripts/passkey.mjs
//
// OUT=<file> writes what happened, for `berth verify`. PASSKEY_WASM_HASH
// skips the upload when the account code is on the network already.
import { createHash, generateKeyPairSync, randomBytes, sign as ecdsaSign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  assetToken,
  callAsPasskey,
  deployPasskeyAccount,
  fromUnits,
  fundWithFriendbot,
  nativeToken,
  passkeyOf,
  passkeyPublicKeyFromSpki,
  passkeySignatureFromDer,
  payToAddress,
  toUnits,
  tokenBalance,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const contract =
  process.env.BERTH_CONTRACT ??
  /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(readFileSync(at('apps/web/src/reference.ts'), 'utf8'))?.[1];
if (!contract) throw new Error('no reference contract in apps/web/src/reference.ts');
const network = TESTNET;
// USDC=1 runs it in Circle's test USDC: PAYER_KEY_FILE owns account PAYER on the contract, which holds
// some, and sends it to the passkey account's drop address. Amounts are a tenth of the ones in XLM.
const inUsdc = process.env.USDC === '1';
const coin = inUsdc ? 'USDC' : 'XLM';
const token = inUsdc
  ? assetToken(network, 'USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
  : nativeToken(network);
const amount = (inXlm) => (inUsdc ? toUnits(String(inXlm)) / 10n : toUnits(String(inXlm)));
const said = (inXlm) => `${fromUnits(amount(inXlm))} ${coin}`;
const holder = inUsdc
  ? Keypair.fromSecret(readFileSync(process.env.PAYER_KEY_FILE, 'utf8').trim())
  : undefined;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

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

/** A passkey as an authenticator holds it: a P-256 key that signs what WebAuthn says it signs. */
function softwarePasskey(origin = 'https://berth.example') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = randomBytes(32);
  let counter = 0;
  return {
    id,
    publicKey: passkeyPublicKeyFromSpki(publicKey.export({ type: 'spki', format: 'der' })),
    // `flags` 0x05: a person was present and was verified; 0x01: present only, as with a bare touch.
    sign: async (challenge, flags = 0x05) => {
      counter += 1;
      const authenticatorData = Buffer.concat([
        sha256(new URL(origin).hostname),
        Buffer.from([flags]),
        Buffer.from([0, 0, 0, counter]),
      ]);
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: 'webauthn.get',
          challenge: Buffer.from(challenge).toString('base64url'),
          origin,
          crossOrigin: false,
        }),
      );
      const der = ecdsaSign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey);
      return { authenticatorData, clientDataJSON, signature: passkeySignatureFromDer(der) };
    },
  };
}

/** Puts the account code on the network and returns its hash. */
async function upload(payer) {
  const wasm = readFileSync(at('packages/cli/wasm/berth_passkey.wasm'));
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

// Three keys that are not the subscriber's: one pays fees, one is the shop, one plays the exchange.
const fees = Keypair.random();
const shopKey = Keypair.random();
const exchange = Keypair.random();
await Promise.all([fees, shopKey, exchange].map((key) => fundWithFriendbot(network, key.publicKey())));
/** Where the passkey sends what is left: the exchange's address, or the wallet the USDC came from. */
const home = holder?.publicKey() ?? exchange.publicKey();

const wasmHash = process.env.PASSKEY_WASM_HASH ?? (await upload(fees));
console.log(`account code ${wasmHash}`);

const passkey = softwarePasskey();
const made = await deployPasskeyAccount({
  network,
  payer: fees,
  wasmHash,
  publicKey: passkey.publicKey,
  site: sha256('berth.example'),
  verified: true,
  salt: sha256(passkey.id),
});
const account = made.account;
console.log(`passkey account ${account}  ${made.hash}`);
// A node can take a moment to show an account that was made a second ago.
let held = await passkeyOf(network, account);
for (let tries = 0; !held && tries < 5; tries += 1) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  held = await passkeyOf(network, account);
}
check(
  'The account contract holds the passkey’s public key',
  !!held && Buffer.from(held).equals(Buffer.from(passkey.publicKey)),
);
const again = await deployPasskeyAccount({
  network,
  payer: fees,
  wasmHash,
  publicKey: passkey.publicKey,
  site: sha256('berth.example'),
  salt: sha256(passkey.id),
});
check(
  'Asking for the same account again finds it and sends nothing',
  again.account === account && !again.hash,
);

const berth = new Berth({ contractId: contract, network });
const asShop = berth.as(shopKey);
const as = (call, sign = passkey.sign) =>
  callAsPasskey({ network, contractId: contract, payer: fees, account, sign, call });

const opened = await as({ call: 'open_account' });
const id = opened.value;
check('The passkey opens a Berth account', typeof id === 'bigint', `account ${id}  ${opened.hash}`);
check('Its owner is the passkey account, not a wallet', (await berth.account(id))?.owner === account);

// Money arrives the way a withdrawal from an exchange does: a plain payment to the account's own address.
const drop = berth.dropAddress(id);
const paid = inUsdc
  ? (await berth.as(holder).withdraw(BigInt(process.env.PAYER), token, drop, amount(30))).hash
  : await payToAddress({ network, signer: exchange, to: drop, token, amount: amount(30) });
const collected = await berth.as(fees).collect(id, token);
check(
  `${said(30)} sent to the account’s address is credited to it`,
  (await berth.balance(id, token)) === amount(30),
  paid,
);

const shop = await asShop.openAccount();
const agreed = await as({
  call: 'subscribe',
  payer: id,
  merchant: shop.value,
  token,
  limit: amount(10),
  periodSeconds: 3600,
});
check(
  `The passkey agrees to at most ${said(10)} an hour for the shop`,
  typeof agreed.value === 'number',
  `subscription ${id}/${agreed.value}  ${agreed.hash}`,
);

const charged = await asShop.charge(id, agreed.value, amount(4));
check(
  `The shop charges ${said(4)} with its own key alone`,
  (await berth.balance(id, token)) === amount(26),
  charged.hash,
);
await refused(
  'A charge above the limit is refused',
  () => asShop.charge(id, agreed.value, amount(7)),
  /LimitExceeded/,
);

// What the passkey must refuse.
const stranger = softwarePasskey();
await refused(
  'A stranger’s passkey cannot take the money out',
  () => as({ call: 'withdraw', id, token, to: home, amount: amount(1) }, stranger.sign),
  /Auth/,
);
await refused(
  'The owner’s own passkey, touched but with no fingerprint or PIN, is refused: this account asks for one',
  () =>
    as({ call: 'withdraw', id, token, to: home, amount: amount(1) }, (challenge) =>
      passkey.sign(challenge, 0x01),
    ),
  /Auth/,
);
await refused(
  'A signature for one call cannot be used for another',
  async () => {
    // Have the passkey sign a withdrawal of 1 XLM, and offer that signature for one of 20.
    let kept;
    try {
      await as({ call: 'withdraw', id, token, to: home, amount: amount(1) }, async (challenge) => {
        kept = await passkey.sign(challenge);
        throw new Error('kept');
      });
    } catch (error) {
      if (!kept) throw error;
    }
    await as({ call: 'withdraw', id, token, to: home, amount: amount(20) }, async () => kept);
  },
  /Auth/,
);
check('Nothing left the account in those attempts', (await berth.balance(id, token)) === amount(26));

const cancelled = await as({ call: 'cancel_subscription', payer: id, number: agreed.value });
await refused(
  'After the passkey cancels, the shop can charge nothing',
  () => asShop.charge(id, agreed.value, amount(1)),
  /SubscriptionEnded/,
);

const before = await tokenBalance(network, token, home);
const out = await as({ call: 'withdraw', id, token, to: home, amount: amount(26) });
const after = await tokenBalance(network, token, home);
check(
  `The passkey takes the remaining ${said(26)} out to an address it names`,
  after - before === amount(26) && (await berth.balance(id, token)) === 0n,
  out.hash,
);
console.log(`the shop holds ${fromUnits(await berth.balance(shop.value, token))} ${coin}`);

if (process.env.OUT && !failed) {
  const codeOf = (name) => sha256(readFileSync(at(`packages/cli/wasm/${name}`))).toString('hex');
  const call = (what, hash, fn) => ({ what, hash, does: { kind: 'call', fn } });
  writeFileSync(
    process.env.OUT,
    `${JSON.stringify(
      {
        network: 'testnet',
        contract,
        codeHash: codeOf('berth.wasm'),
        dropCodeHash: codeOf('berth_drop.wasm'),
        ...(inUsdc ? { token } : {}),
        transactions: [
          { what: 'An account contract is made for a passkey', hash: made.hash },
          call(
            'The passkey opens an account; a key that is not its own pays the fee',
            opened.hash,
            'open_account',
          ),
          inUsdc
            ? call(
                `${said(30)} leave an account that holds USDC for the passkey account\u2019s drop address`,
                paid,
                'withdraw',
              )
            : {
                what: `${said(30)} are sent to the account\u2019s drop address, as an exchange would send them`,
                hash: paid,
                does: { kind: 'pay', id: String(id), via: 'drop' },
              },
          call('They are collected', collected.hash, 'collect'),
          call(`The passkey agrees to at most ${said(10)} an hour`, agreed.hash, 'subscribe'),
          call(`The shop charges ${said(4)} under it`, charged.hash, 'charge'),
          call('The passkey cancels', cancelled.hash, 'cancel_subscription'),
          call(`The passkey takes the remaining ${said(26)} out`, out.hash, 'withdraw'),
        ],
        expect: [
          {
            check: 'passkey',
            account: String(id),
            owner: account,
            says: 'opened, subscribed, cancelled and emptied by a passkey; no wallet signed for it',
          },
          {
            check: 'subscription',
            payer: String(id),
            number: agreed.value,
            active: false,
            chargedTotal: String(amount(4)),
            says: 'charged once inside the limit, then cancelled by the passkey',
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
