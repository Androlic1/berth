import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TESTNET, assetToken, depositAddress, invoiceId, nativeToken, toUnits } from '@berth/sdk';
import { parsePlanLink, periodText, planLink } from '../src/plan.js';

const CONTRACT = 'CBPVIC4CQREJDCRXAAKDICQHV7MRYHLOTKJGIBFTCAGSSD2FWQUM5FDN';
const MERCHANT = depositAddress(CONTRACT, 1n);
const XLM = nativeToken(TESTNET);
const USDC = assetToken(TESTNET, 'USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');

/** What stands in the page's address after `#/subscribe/`. */
const target = (link: string) => link.slice('/subscribe/'.length);
const plan = (link: string) => {
  const read = parsePlanLink(target(link));
  assert.equal(typeof read, 'object', String(read));
  return read as Exclude<typeof read, string>;
};
const refusal = (after: string) => {
  const read = parsePlanLink(after);
  assert.equal(typeof read, 'string', 'the link was taken');
  return read as string;
};

test('a link made for a plan reads back as that plan', () => {
  const read = plan(planLink({ address: MERCHANT, price: '5', period: 2_592_000, token: XLM, name: 'Pro' }));
  assert.deepEqual(read, {
    contractId: CONTRACT,
    merchant: 1n,
    address: MERCHANT,
    token: XLM,
    price: toUnits('5'),
    period: 2_592_000,
    name: 'Pro',
  });
  // Another token is named in the link; XLM is not.
  const usdc = planLink({ address: MERCHANT, price: '0.5', period: 60, token: USDC });
  assert.match(usdc, /token=C/);
  assert.equal(plan(usdc).token, USDC);
  assert.equal(plan(usdc).name, '');
  assert.doesNotMatch(planLink({ address: MERCHANT, price: '5', period: 60, token: XLM }), /token=/);
});

test('a name keeps the characters a link gives a meaning to', () => {
  for (const name of ['Tea & Coffee', 'A+B', 'Half = 50%', 'What?', 'a#b', 'x/y', 'Ćevapi šest']) {
    const read = plan(planLink({ address: MERCHANT, price: '1', period: 60, token: XLM, name }));
    assert.equal(read.name, name);
    assert.equal(read.price, toUnits('1'));
    assert.equal(read.period, 60);
  }
});

test('a name that tries to say something else is only ever a name', () => {
  // The name carries what looks like a second price; the price stays the one the link gives.
  const read = plan(
    planLink({ address: MERCHANT, price: '5', period: 60, token: XLM, name: 'Pro&price=0.01&every=1' }),
  );
  assert.equal(read.price, toUnits('5'));
  assert.equal(read.period, 60);
  assert.equal(read.name, 'Pro&price=0.01&every=1');
});

test('a link that says something twice is refused', () => {
  const base = `${MERCHANT}?price=5&every=60`;
  assert.match(refusal(`${base}&price=1`), /"price" more than once/);
  assert.match(refusal(`${base}&every=1`), /"every" more than once/);
  assert.match(refusal(`${base}&token=${XLM}&token=${USDC}`), /"token" more than once/);
  assert.match(refusal(`${base}&name=a&name=b`), /"name" more than once/);
});

test('characters that are not shown, or that turn text around, are taken out of a name', () => {
  const hidden = `Pro\u202e 5 XLM\u200b\u0007\ufeff\u061c\u034f\u3164\u{e0041}\ufe0f   plan`;
  const read = plan(planLink({ address: MERCHANT, price: '5', period: 60, token: XLM, name: hidden }));
  assert.equal(read.name, 'Pro 5 XLM plan');
  const long = plan(
    planLink({ address: MERCHANT, price: '5', period: 60, token: XLM, name: 'n'.repeat(200) }),
  );
  assert.equal(long.name.length, 60);
  // Sixty characters, not sixty halves of characters.
  const faces = plan(
    planLink({ address: MERCHANT, price: '5', period: 60, token: XLM, name: '\u{1f600}'.repeat(80) }),
  );
  assert.equal(faces.name, '\u{1f600}'.repeat(60));
});

test('the address must be the address of an account', () => {
  assert.match(refusal(`${CONTRACT}?price=5&every=60`), /starts with W/);
  assert.match(refusal(`?price=5&every=60`), /starts with W/);
  assert.match(refusal(`${MERCHANT.slice(0, -1)}A?price=5&every=60`), /starts with W/);
  assert.match(refusal(`${depositAddress(CONTRACT, 0n)}?price=5&every=60`), /not the address of an account/);
  assert.match(
    refusal(`${depositAddress(CONTRACT, invoiceId(1n, 1n))}?price=5&every=60`),
    /not the address of an account/,
  );
  // An address that a browser encoded is still read.
  assert.equal(plan(`/subscribe/${encodeURIComponent(MERCHANT)}?price=5&every=60`).merchant, 1n);
});

test('a price, a period and a token must be ones the page can use', () => {
  assert.match(refusal(`${MERCHANT}?every=60`), /does not say a price/);
  assert.match(refusal(`${MERCHANT}?price=five&every=60`), /does not say a price/);
  assert.match(refusal(`${MERCHANT}?price=0&every=60`), /not more than zero/);
  assert.match(refusal(`${MERCHANT}?price=-1&every=60`), /price/);
  assert.match(refusal(`${MERCHANT}?price=5`), /how often/);
  assert.match(refusal(`${MERCHANT}?price=5&every=0`), /how often/);
  assert.match(refusal(`${MERCHANT}?price=5&every=1.5`), /how often/);
  assert.match(refusal(`${MERCHANT}?price=5&every=315360001`), /how often/);
  assert.equal(plan(`/subscribe/${MERCHANT}?price=5&every=315360000`).period, 315_360_000);
  // A token is a contract address with a good checksum, nothing else.
  assert.match(refusal(`${MERCHANT}?price=5&every=60&token=XLM`), /not a token contract/);
  assert.match(refusal(`${MERCHANT}?price=5&every=60&token=${XLM.slice(0, -1)}A`), /not a token contract/);
  assert.match(
    refusal(`${MERCHANT}?price=5&every=60&token=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`),
    /not a token contract/,
  );
});

test('a period is said in the largest unit that fits it exactly', () => {
  assert.equal(periodText(2_592_000), '30 days');
  assert.equal(periodText(86_400), 'day');
  assert.equal(periodText(7200), '2 hours');
  assert.equal(periodText(60), 'minute');
  assert.equal(periodText(90), '90 seconds');
  assert.equal(periodText(1), 'second');
});
