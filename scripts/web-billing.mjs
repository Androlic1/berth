// Drives automatic billing in the sandbox on testnet: a plan, a subscriber,
// a biller that is run by hand and then left running in the page across a
// period and a reload. Every period must be charged once.
// Setup is in web-lib.mjs. About five minutes, two of them waiting for the
// next period.
import { openSite, openTry } from './web-lib.mjs';

const { url, page, errors, shot, check, finish } = await openSite();
const button = (name) => page.getByRole('button', { name });
const row = () => page.locator('.billing-rows li').first();
const total = async () => (await page.locator('.sub .facts').first().innerText()).replace(/\s+/g, ' ');
try {
  await page.goto(url);
  // The sandbox is one of the things under “Try more” on the first page.
  await openTry(page, 'sandbox');
  await button('Start the sandbox').click();
  await button('Create invoice').waitFor({ timeout: 180_000 });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Subscriptions/ })
    .click();
  await button(/^Put 20 XLM in account/).click();
  await page.getByText('Deposited and credited at once').first().waitFor({ timeout: 60_000 });
  await page.locator('[data-action="match-plan"]').click();
  check((await page.getByLabel(/^At most/).inputValue()) === '3', 'the form takes the terms of the plan');
  await button('Subscribe to the merchant').click();
  await page.getByText('Subscribed').first().waitFor({ timeout: 60_000 });
  await row().waitFor({ timeout: 30_000 });
  check(
    /due: the next run charges it/.test(await row().innerText()),
    `before any run: ${await row().innerText()}`,
  );
  await button('Run the biller once').click();
  await page
    .getByText(/paid until/)
    .first()
    .waitFor({ timeout: 60_000 });
  check(true, `after one run: ${(await row().innerText()).replace(/\s+/g, ' ')}`);
  check(/charged in all 3 XLM/i.test(await total()), `the card: ${await total()}`);
  await shot(page, 'billing-web');
  // Three more runs inside the period charge nothing.
  for (let again = 0; again < 3; again += 1) {
    await button('Run the biller once').click();
    await page.getByText('The biller ran').first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(7000);
  }
  await page.waitForTimeout(6000);
  check(
    /charged in all 3 XLM/i.test(await total()),
    `after three more runs in the same period: ${await total()}`,
  );
  await button('Keep it running by itself').click();
  check(await page.getByText('running', { exact: true }).isVisible(), 'the biller is switched on');
  console.log('     waiting for the next period (two minutes)');
  for (let waited = 0; waited < 200 && !/charged in all 6 XLM/i.test(await total()); waited += 3)
    await page.waitForTimeout(3000);
  check(/charged in all 6 XLM/i.test(await total()), 'the second period is charged');
  check(true, `the next period was charged by itself: ${await total()}`);
  await page.waitForTimeout(20_000);
  check(/charged in all 6 XLM/i.test(await total()), 'and only once, with the biller still running');
  // Reload: the switch is remembered and nothing is charged again.
  await page.reload();
  await page.getByText('running', { exact: true }).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(15_000);
  check(
    /charged in all 6 XLM/i.test(await total()),
    'after a reload the biller is still on and the period still paid once',
  );
  // The customer takes the money out: the next period is short.
  check(errors.length === 0, `page errors: ${errors.length} ${errors.slice(0, 2).join(' | ')}`);
  await finish();
} catch (error) {
  await finish(error);
}
