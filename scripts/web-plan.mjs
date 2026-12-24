// The visitor as the merchant of a plan, on the landing page: the test key
// of the browser makes a plan on the live contract, a subscriber is billed
// its price, the merchant's own key is refused three times, and the
// subscriber pauses and takes the charge back whole. Setup is in
// web-lib.mjs. About three minutes.
import { openSite } from './web-lib.mjs';

const { url, page, errors, shot, check, text, finish } = await openSite();

try {
  await page.goto(url);
  const card = page.locator('[data-live-plan]');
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
  check(errors.length === 0, `no errors on the page${errors.length ? `: ${errors[0]}` : ''}`);
  await finish();
} catch (error) {
  await finish(error);
}
