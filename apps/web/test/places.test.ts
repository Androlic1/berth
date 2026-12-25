import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAINNET, TESTNET, type Network } from '@berth/sdk';
import { MAINNET_PLAN } from '../src/mainnet-plan.js';
import {
  LocalKeyRefused,
  MAINNET_PLACE,
  OFFERED_PLACE,
  REAL_MOST_FEE,
  TESTNET_PLACE,
  feeRefusal,
  isTestNetwork,
  localKeyMaySign,
  mainnetPlace,
  rehearsalPlace,
  signerMaySign,
} from '../src/places.js';

const recorded = {
  contract: 'CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P',
  plan: 'CBKGRCZEA6ZHZCD5FNELAOIG4DOZ4KK7TBKBJR4H7IG2QMJVBNQJRCB5',
  account: 3n,
  price: 1_000_000n,
  periodSeconds: 2_592_000,
};
const local = { name: 'the test wallet of this browser', local: true };
const wallet = { name: 'a wallet', local: false };
const src = join(import.meta.dirname, '..', 'src');
const sources = (dir = src): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );
const named = (path: string) => path.slice(src.length + 1);

test('a key made by the site may sign on the test network and nowhere else', () => {
  assert.doesNotThrow(() => localKeyMaySign(TESTNET));
  assert.throws(() => localKeyMaySign(MAINNET), LocalKeyRefused);
  // Not mainnet by name, and not the test network either: refused all the same.
  const other: Network = { ...TESTNET, name: 'testnet', networkPassphrase: 'Some Other Network ; 2027' };
  assert.throws(() => localKeyMaySign(other), LocalKeyRefused);
  // A network that calls itself testnet with mainnet's passphrase is mainnet: transactions are signed for the passphrase.
  assert.throws(
    () => localKeyMaySign({ ...MAINNET, name: 'testnet' }),
    /where money is real.*Nothing was signed/,
  );
  assert.equal(isTestNetwork(TESTNET), true);
  assert.equal(isTestNetwork(MAINNET), false);
});

test('on mainnet only a connected wallet may sign', () => {
  const place = mainnetPlace(recorded)!;
  assert.equal(place.real, true);
  assert.equal(place.network.networkPassphrase, MAINNET.networkPassphrase);
  assert.throws(() => signerMaySign(place, local), LocalKeyRefused);
  assert.doesNotThrow(() => signerMaySign(place, wallet));
  // A place that says it is not real but names mainnet's network is refused as well.
  assert.throws(() => signerMaySign({ network: MAINNET, real: false }, local), LocalKeyRefused);
  // And one that is real is refused whatever network it names.
  assert.throws(() => signerMaySign({ network: TESTNET, real: true }, local), LocalKeyRefused);
  assert.doesNotThrow(() => signerMaySign(TESTNET_PLACE, local));
  assert.doesNotThrow(() => signerMaySign(TESTNET_PLACE, wallet));
});

test('nothing is offered on mainnet until a plan is recorded there', () => {
  assert.equal(mainnetPlace(undefined), undefined);
  assert.deepEqual(MAINNET_PLACE, mainnetPlace(MAINNET_PLAN));
  // No rehearsal is set where the tests run, so what is offered is mainnet or nothing.
  assert.equal(OFFERED_PLACE, MAINNET_PLACE);
  if (MAINNET_PLACE) {
    assert.equal(MAINNET_PLACE.real, true);
    assert.equal(MAINNET_PLACE.network.networkPassphrase, MAINNET.networkPassphrase);
    assert.equal(MAINNET_PLACE.contract, 'CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P');
  }
});

test('a rehearsal is on the test network and says so', () => {
  assert.equal(rehearsalPlace(undefined), undefined);
  assert.equal(rehearsalPlace(''), undefined);
  const place = rehearsalPlace(
    JSON.stringify({ plan: recorded.plan, account: '522', price: '1000000', periodSeconds: 2_592_000 }),
  )!;
  assert.equal(place.rehearsal, true);
  assert.equal(place.real, false);
  assert.equal(place.network.networkPassphrase, TESTNET.networkPassphrase);
  assert.equal(place.plan?.account, 522n);
});

test('on mainnet a wallet is not asked for a call above 1 XLM', () => {
  assert.equal(feeRefusal(TESTNET, 400_000_000n), undefined);
  assert.equal(feeRefusal(TESTNET, undefined), undefined);
  assert.equal(feeRefusal(MAINNET, 1_163_374n), undefined);
  assert.equal(feeRefusal(MAINNET, REAL_MOST_FEE), undefined);
  assert.match(feeRefusal(MAINNET, REAL_MOST_FEE + 1n)!, /more than the 1 XLM/);
  // What it would cost to also extend a contract's code on the ledger.
  assert.match(feeRefusal(MAINNET, 187_935_200n)!, /up to 18\.79 XLM.*No wallet was asked/);
  assert.match(feeRefusal(MAINNET, undefined)!, /could not be read/);
});

test('the mainnet page and what it reads with hold no key', () => {
  for (const file of ['views/Real.tsx', 'subscriptions.ts', 'places.ts', 'mainnet-plan.ts']) {
    const text = readFileSync(join(src, file), 'utf8');
    for (const word of [
      'Keypair',
      'fromSecret',
      'loadVisitor',
      'fundedVisitor',
      'demoSigner',
      'sandboxSigner',
      'SHARED_DEMO',
      'SHARED_USDC',
      'fundWithFriendbot',
      "from './Live'",
      "from './Mine'",
      "from '../sandbox'",
      "from './sandbox'",
      'localStorage',
    ]) {
      assert.equal(text.includes(word), false, `${file} mentions ${word}`);
    }
  }
  // The page refuses a signer that is not a wallet before anything is built.
  const page = readFileSync(join(src, 'views/Real.tsx'), 'utf8');
  assert.match(
    page,
    /signerMaySign\(place, \{ name: signer\.name, local: !signer\.asks \}\);\s+hash = await signer\.send/,
  );
});

test('every file that holds a key is bound to the test network', () => {
  const holders = sources().filter((path) => /\bKeypair\b/.test(readFileSync(path, 'utf8')));
  assert.deepEqual(holders.map(named).sort(), ['sandbox.ts', 'views/Live.tsx', 'views/Mine.tsx']);
  // They sign for the one constant network of sandbox.ts, which refuses at load to be anything but testnet.
  const sandbox = readFileSync(join(src, 'sandbox.ts'), 'utf8');
  assert.match(sandbox, /export const NETWORK = TESTNET;/);
  assert.match(sandbox, /\nlocalKeyMaySign\(NETWORK\);/);
  for (const path of holders) {
    const text = readFileSync(path, 'utf8');
    assert.equal(/\bMAINNET\b|OFFERED_PLACE|MAINNET_PLACE|mainnetPlace/.test(text), false, named(path));
  }
  // Wherever a transaction is signed by hand with such a key, the guard is asked first.
  const signing = sources().filter((path) => /\btx\.sign\(/.test(readFileSync(path, 'utf8')));
  assert.deepEqual(signing.map(named).sort(), ['signer.tsx', 'views/Mine.tsx']);
  for (const path of signing) {
    assert.match(readFileSync(path, 'utf8'), /localKeyMaySign\(NETWORK\)/, named(path));
  }
  // Mainnet is named only by the modules that read it and the wallet's own network mapping.
  const naming = sources().filter((path) => /\bMAINNET\b/.test(readFileSync(path, 'utf8')));
  assert.deepEqual(naming.map(named).sort(), ['places.ts', 'tokens.ts']);
});
