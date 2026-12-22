import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TESTNET, nativeToken } from '@berth/sdk';
import { buttonDemoLink, buttonTag } from '../src/button';
import { parsePlanLink } from '../src/plan';

const address = 'WB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPOAAAAAAAAAAAAH4VE';
const xlm = nativeToken(TESTNET);
const usdc = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

test('the tag names the plan and nothing else', () => {
  const tag = buttonTag('https://shop.example/berth/', {
    address,
    price: '5',
    period: 2_592_000,
    token: xlm,
  });
  assert.equal(
    tag,
    [
      '<script src="https://shop.example/berth/button.js"',
      `        data-to="${address}"`,
      '        data-price="5"',
      '        data-every="2592000"></script>',
    ].join('\n'),
  );
});

test('another token and a name are carried, and a name cannot close the tag', () => {
  const tag = buttonTag('https://shop.example/', {
    address,
    price: '0.5',
    period: 60,
    token: usdc,
    name: 'Tea "&" <b>more</b>',
  });
  assert.ok(tag.includes(`data-token="${usdc}"`));
  assert.ok(tag.includes('data-name="Tea &quot;&amp;&quot; &lt;b&gt;more&lt;/b&gt;"'));
  assert.equal(tag.match(/<script/g)?.length, 1);
  assert.equal(tag.match(/>/g)?.length, 2, 'only the two that end the tag');
});

test('the sample page link carries the same plan', () => {
  const link = buttonDemoLink('https://shop.example/', {
    address,
    price: '3',
    period: 86_400,
    token: xlm,
    name: 'A & B',
  });
  const url = new URL(link);
  assert.equal(url.pathname, '/button-demo.html');
  assert.equal(url.searchParams.get('to'), address);
  assert.equal(url.searchParams.get('name'), 'A & B');
  assert.equal(url.searchParams.get('token'), null);
});

test('the link the button script builds is one the subscribe page reads', () => {
  // The same construction as in public/button.js.
  const query = new URLSearchParams({ price: '5', every: '2592000' });
  query.set('name', 'Tea & Coffee + more');
  const plan = parsePlanLink(`${address}?${query.toString()}`);
  assert.ok(typeof plan !== 'string', String(plan));
  assert.equal(plan.price, 50_000_000n);
  assert.equal(plan.period, 2_592_000);
  assert.equal(plan.name, 'Tea & Coffee + more');
});
