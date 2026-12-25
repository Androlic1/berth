// A plan in the pages a subscriber really uses, with the sandbox's customer
// key in place of a wallet. A plan is made for the sandbox's contract, the
// customer subscribes through the merchant's subscribe link, the plan bills,
// and on the account page the customer pauses, ends the pause and takes the
// charge back. Setup is in web-lib.mjs. About five minutes.
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  billFixedPlan,
  deployFixedPlan,
  depositAddress,
  fixedPlanTerms,
  fundWithFriendbot,
  nativeToken,
  toUnits,
} from '@berth/sdk';
import { readFileSync } from 'node:fs';
import { STORE, openSite, openTry } from './web-lib.mjs';

const { url, context, page, errors, watch, shot, check, text, finish } = await openSite();
const network = TESTNET;
const token = nativeToken(network);
const planCode = /PLAN_CODE = '([0-9a-f]{64})'/.exec(
  readFileSync(new URL('../apps/web/src/plan-code.ts', import.meta.url), 'utf8'),
)[1];
try {
  await page.goto(url);
  // The sandbox is one of the things under “Try more” on the first page.
  await openTry(page, 'sandbox');
  await page.getByRole('button', { name: 'Start the sandbox' }).click();
  await page.getByRole('button', { name: 'Create invoice' }).waitFor({ timeout: 180_000 });
  const contractId = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).contractId, STORE);

  // A merchant that binds itself: a plan of 3 XLM every two minutes on the sandbox's contract.
  const merchant = Keypair.random();
  await fundWithFriendbot(network, merchant.publicKey());
  const { plan } = await deployFixedPlan({
    network,
    payer: merchant,
    wasmHash: planCode,
    salt: crypto.getRandomValues(new Uint8Array(32)),
    berth: contractId,
    token,
    merchant: merchant.publicKey(),
    price: toUnits('3'),
    periodSeconds: 120,
    undoSeconds: 110,
    noticeSeconds: 60,
    maxPauseSeconds: 300,
  });
  const account = (await fixedPlanTerms(network, plan)).account;
  const berth = new Berth({ contractId, network });
  await berth.as(merchant).deposit(account, token, toUnits('1'));

  const sub = watch(await context.newPage());
  await sub.goto(`${url}#/subscribe/${depositAddress(contractId, account)}?price=3&every=120`);
  const bound = sub.locator('[data-bound-by-plan]');
  await bound.waitFor({ timeout: 60_000 }).catch(() => {});
  let said = (await bound.count()) ? await text(bound) : '';
  check(
    /It bills 3 XLM every 2 minutes and nothing else/.test(said),
    'the subscribe link of the plan’s merchant shows the plan before anything is signed',
  );
  await sub.locator('[data-action="use-sandbox"]').click();
  await sub.locator('.sub-steps').waitFor({ timeout: 60_000 });
  await sub.getByLabel(/Amount to put in/).fill('7');
  await sub.locator('[data-action="sub-deposit"]').click();
  await sub.getByText('7 XLM is in your account.').waitFor({ timeout: 90_000 });
  await sub.locator('[data-action="sub-agree"]').click();
  await sub.locator('[data-subscribed]').waitFor({ timeout: 90_000 });
  const [, payer, number] = /Subscription (\d+)\/(\d+) is on the ledger/.exec(
    await text(sub.locator('.sub-done')),
  );
  check(Boolean(payer), `the customer subscribed to the plan’s account: ${payer}/${number}`);

  // Anyone bills; here the merchant's key pays the fee.
  const billed = await billFixedPlan({
    network,
    plan,
    payer: merchant,
    subscriber: BigInt(payer),
    number: Number(number),
  });
  check(billed.amount === toUnits('3'), 'the plan bills its 3 XLM');

  await sub.goto(`${url}#/account/${depositAddress(contractId, BigInt(payer))}`);
  await sub.locator('[data-action="use-sandbox"]').click();
  const panel = sub.locator('[data-plan]').first();
  await panel.waitFor({ timeout: 60_000 });
  await sub.locator(`[data-action="undo-${number}"]`).waitFor({ timeout: 60_000 });
  said = await text(panel);
  check(
    /The last charge was 3 XLM/.test(said) && /take it back in full until/.test(said),
    'the account page shows the charge and that it can be taken back',
  );
  await shot(sub, 'plan-wallet-account');

  await sub.locator(`[data-action="pause-${number}"]`).click();
  await sub.getByText(/Nothing is billed under subscription \d+\/\d+ until/).waitFor({ timeout: 90_000 });
  check(/Billing is paused until/.test(await text(panel)), 'the customer pauses from the account page');
  await sub.locator(`[data-action="resume-${number}"]`).click();
  await sub.getByText(/The pause of subscription \d+\/\d+ is over/).waitFor({ timeout: 90_000 });
  check(!/Billing is paused until/.test(await text(panel)), 'and ends the pause');

  await sub.locator(`[data-action="undo-${number}"]`).click();
  await sub.getByText(/The last charge of 3 XLM is back in this account/).waitFor({ timeout: 90_000 });
  check(
    (await berth.balance(BigInt(payer), token)) === toUnits('7'),
    'the charge is back in full: 7 XLM again',
  );
  check(
    (await berth.subscription(BigInt(payer), Number(number)))?.active === false,
    'and the subscription is ended on the ledger',
  );
  check((await sub.locator('[data-plan]').count()) === 0, 'the page no longer offers anything for it');
  check(errors.length === 0, `no errors on the page${errors.length ? `: ${errors[0]}` : ''}`);
  await finish();
} catch (error) {
  await finish(error);
}
