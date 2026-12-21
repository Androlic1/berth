// Drives the landing page against the reference deployment on testnet: the
// live figures it reads when it opens, and a payment a visitor makes into
// that contract with no sandbox and no wallet. Then the visitor's account
// page and the public audit. Setup is in web-lib.mjs. About two minutes.
import { openSite } from './web-lib.mjs';

const { url, page, errors, shot, check, text, finish } = await openSite();
const seen = (what, timeout = 120_000) =>
  page
    .getByText(what)
    .first()
    .waitFor({ timeout })
    .then(
      () => true,
      () => false,
    );
const balance = (amount, timeout) =>
  page
    .getByTestId('live-balance')
    .filter({ hasText: amount })
    .waitFor({ timeout })
    .then(
      () => true,
      () => false,
    );
const held = async () => Number((await text(page.locator('.live-facts'))).match(/holds\s*([\d.,]+)/i)?.[1]);

try {
  const opened = Date.now();
  await page.goto(url);
  check(
    await seen(/It holds everything it owes/, 20_000),
    `live figures shown ${Date.now() - opened} ms after opening`,
  );
  const facts = await text(page.locator('.live-facts'));
  check(/accounts\s*\d+/i.test(facts) && /XLM/.test(facts) && /\d of \d/.test(facts), `figures: ${facts}`);
  check(await seen(/post-quantum guardian key \([0-9a-f]{16}…\)/, 5_000), 'the guardian key is named');
  await shot(page, 'live-landing');

  const before = await held();
  const clicked = Date.now();
  await page.getByTestId('live-pay').click();
  check(await page.getByTestId('live-pay').isDisabled(), 'the button is off while a payment runs');
  check(
    await seen(/no attester, no trust: 5 XLM credited/),
    `paid and collected ${Math.round((Date.now() - clicked) / 1000)} s after the click`,
  );
  check((await page.locator('.live-try .step-done').count()) === 4, 'four steps done');
  check((await page.locator('.live-try .step a').count()) === 3, 'three transactions linked');
  check((await text(page.getByTestId('live-balance'))) === '5 XLM', 'the visitor’s account holds 5 XLM');
  await page.waitForTimeout(11_000);
  const after = await held();
  // Other visitors may be paying at the same moment, so at least five more.
  check(after >= before + 5, `the contract held ${before} XLM and now holds ${after}`);

  const again = Date.now();
  await page.getByTestId('live-pay').click();
  check(
    await balance('10 XLM', 90_000),
    `a second payment went into the same account in ${Math.round((Date.now() - again) / 1000)} s`,
  );
  await shot(page, 'live-paid');

  await page.reload();
  check(await balance('10 XLM', 30_000), 'after a reload the account and its balance are shown');
  const account = await page.getByRole('link', { name: 'Open its page' }).getAttribute('href');
  await page.goto(url + account);
  check(await seen(/10 XLM/, 60_000), 'the public page of that account shows 10 XLM');

  await page.goto(url);
  const audit = await page.getByRole('link', { name: 'Audit it yourself' }).getAttribute('href');
  await page.goto(url + audit);
  check(
    await seen(/Nothing contradicts the ledger/, 120_000),
    'the public audit of the live contract passes',
  );
  check((await page.locator('.verdict-bad').count()) === 0, 'and shows no failed check');
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  await finish();
} catch (error) {
  await finish(error);
}
