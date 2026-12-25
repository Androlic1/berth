// The visitor as the merchant of a plan, on the landing page: the test key
// of the browser makes a plan on the live contract, a subscriber is billed
// its price, the merchant's own key is refused three times, and the
// subscriber pauses and takes the charge back whole. Setup is in
// web-lib.mjs. About three minutes.
import { readFileSync } from 'node:fs';
import { depositAddress } from '@berth/sdk';
import { openSite, openTry } from './web-lib.mjs';

const { url, page, errors, shot, check, text, finish } = await openSite();

try {
  await page.goto(url);
  const card = page.locator('[data-live-plan]');
  await page.locator('[data-try-toggle="plan"]').waitFor({ timeout: 60_000 });
  check(!(await card.isVisible()), 'the merchant card is closed until it is asked for');
  await openTry(page, 'plan');
  await card.waitFor({ timeout: 60_000 });
  check(/You are the merchant/.test(await text(card)), 'the card says who the visitor is');
  await page.getByTestId('live-plan').click();
  await page
    .getByTestId('live-plan-end')
    .waitFor({ timeout: Number(process.env.WAIT ?? 360_000) })
    .catch(() => {});
  let said = await text(card);
  if (process.env.SAY) console.log(said);
  check((await card.locator('.step-done').count()) === 6, 'the six steps as the merchant finished');
  check(/its owner is the plan, not your key/.test(said), 'the merchant account is owned by the plan');
  check(/signed subscription \d+\/1 for the plan’s account/.test(said), 'a subscriber agreed to a limit');
  check(/1 XLM moved from account \d+ to the plan’s account/.test(said), 'the plan billed its price');
  check(
    /(refused before it was sent|sent, and refused by the ledger): the subscriber’s limit would allow 2 XLM more/.test(
      said,
    ),
    'the merchant’s own charge is refused',
  );
  check(/refused by the plan \(NotDue\)/.test(said), 'a second bill in the same period is refused');
  check(
    /refused by the plan \(HeldBack\)/.test(said),
    'the charge cannot be taken out while it can be undone',
  );
  check((await card.locator('.steps a').count()) >= 3, 'the steps link to their transactions');
  await shot(page, 'plan-merchant');

  await page.getByTestId('live-plan-end').click();
  await page
    .getByRole('button', { name: 'Be the merchant once more' })
    .waitFor({ timeout: 240_000 })
    .catch(() => {});
  said = await text(card);
  check((await card.locator('.step-done').count()) === 3, 'the three steps as the subscriber finished');
  check(/the plan will bill nothing before/.test(said), 'the subscriber paused');
  check(/1 XLM came back: account \d+ holds 5 XLM again/.test(said), 'the charge came back whole');
  check(
    /subscription \d+\/1 is ended; 0\.09 XLM of your own/.test(said),
    'the merchant took out what was its own',
  );
  await shot(page, 'plan-undone');
  // The plan outside the demo card: the pages a real subscriber uses read it from the ledger.
  // The record of the run on testnet names a merchant account owned by a plan and a subscriber billed by it.
  const record = JSON.parse(readFileSync(new URL('../packages/cli/plan.json', import.meta.url), 'utf8'));
  const planned = record.expect.find((one) => one.check === 'plan');
  const subscriber = record.expect.find((one) => one.check === 'subscription' && one.active);
  await page.goto(
    `${url}#/subscribe/${depositAddress(record.contract, BigInt(planned.account))}?price=10&every=120`,
  );
  const bound = page.locator('[data-bound-by-plan]');
  await bound.waitFor({ timeout: 60_000 }).catch(() => {});
  said = (await bound.count()) ? await text(bound) : '';
  check(/bound itself by a plan/.test(said), 'the subscribe page of a merchant bound by a plan says so');
  check(
    /It bills 8 XLM every 2 minutes and nothing else/.test(said),
    'with the price the plan holds on the ledger',
  );
  check(
    /take the latest charge back in full within/.test(said) && /pause billing for up to/.test(said),
    'and what it lets a subscriber do: undo and pause',
  );
  await page.goto(`${url}#/account/${depositAddress(record.contract, BigInt(subscriber.payer))}`);
  const onAccount = page.locator('[data-plan]').first();
  await onAccount.waitFor({ timeout: 60_000 }).catch(() => {});
  said = (await onAccount.count()) ? await text(onAccount) : '';
  check(
    /bound by a plan/.test(said) && /bills 8 XLM every 2 minutes/.test(said),
    'the subscriber’s account page shows the plan beside the subscription',
  );
  check(/The last charge was 8 XLM/.test(said), 'and the last charge the plan made');
  check(
    (await onAccount.getAttribute('data-plan')) === planned.plan,
    'the plan it names is the one in the record',
  );
  await shot(page, 'plan-account');
  check(errors.length === 0, `no errors on the page${errors.length ? `: ${errors[0]}` : ''}`);
  await finish();
} catch (error) {
  await finish(error);
}
