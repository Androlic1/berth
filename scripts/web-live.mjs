// Drives the landing page against the reference deployment on testnet: the
// live figures it reads when it opens, and a payment a visitor makes into
// that contract with no sandbox and no wallet. Then the visitor's account
// page and the public audit. Setup is in web-lib.mjs. About two minutes.
import { SorobanDataBuilder } from '@stellar/stellar-sdk';
import { openSite } from './web-lib.mjs';

const { url, browser, page, errors, watch, shot, check, text, finish } = await openSite();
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

  // A subscription on the live contract: agreed to once, charged by the shop, an overcharge refused, ended.
  const card = page.locator('[data-live-subscribe]');
  const subscribed = Date.now();
  await page.getByTestId('live-subscribe').click();
  check(
    await page.getByTestId('live-pay').isDisabled(),
    'no payment can be started while the subscription runs',
  );
  check(
    await seen(/1 XLM moved from your account to the shop’s/, 240_000),
    'the shop charged 1 XLM under the subscription, signed by the shop alone',
  );
  check(
    await seen(/refused by the contract \(LimitExceeded\): nothing was sent and nothing moved/, 120_000),
    'a second charge in the same day is refused by the contract',
  );
  check(
    await seen(/nothing more can be charged under it/, 120_000),
    `the visitor ended it, ${Math.round((Date.now() - subscribed) / 1000)} s after the click`,
  );
  check((await card.locator('.step-done').count()) === 5, 'five steps done');
  check(
    (await card.locator('.step a').count()) === 4,
    'four transactions linked: the shop’s account, the agreement, the charge, the end',
  );
  check(await balance('9 XLM', 30_000), 'the visitor’s account holds 9 XLM: exactly one charge was taken');
  await shot(page, 'live-subscribed');

  await page.getByTestId('live-subscribe').click();
  check(
    await balance('8 XLM', 300_000),
    'a second subscription is a new one and is charged once: 8 XLM left',
  );
  await card
    .locator('.step-done')
    .nth(4)
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  const links = await card.locator('.step a').count();
  check(links === 3, `the shop’s account was not opened a second time: ${links} transactions linked`);

  // The run on accounts that exist already: nothing is opened, so it costs the network's floor.
  await page.locator('[data-action="live-use-shared"]').click();
  const sharedCard = page.locator('[data-live-shared]');
  const sharedAt = Date.now();
  await page.getByTestId('live-shared').click();
  check(
    await page.getByTestId('live-pay').isDisabled(),
    'no payment can be started while the shared run goes',
  );
  await sharedCard
    .locator('.step-done')
    .nth(4)
    .waitFor({ timeout: 180_000 })
    .catch(() => {});
  const sharedText = await text(sharedCard);
  check(
    (await sharedCard.locator('.step-done').count()) === 5,
    `the run on the shared demo accounts finished in ${Math.round((Date.now() - sharedAt) / 1000)} s`,
  );
  check(
    /5 XLM credited to account \d+|collected it a moment ago/.test(sharedText),
    'the payment was credited to the shared account',
  );
  check(
    /1 XLM moved from account \d+ to the shop’s|charged by another visitor’s run/.test(sharedText),
    'the standing subscription was charged, or was already charged this minute',
  );
  check(
    /refused by the contract \(LimitExceeded\)|a new minute had begun/.test(sharedText),
    'a second charge in the same minute is refused',
  );
  const sharedFees = await page.evaluate(
    async (hrefs) => {
      const fees = [];
      for (const href of hrefs) {
        const hash = href.match(/[0-9a-f]{64}/)?.[0];
        const tx = await (await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`)).json();
        fees.push(Number(tx.fee_charged) / 1e7);
      }
      return fees;
    },
    await sharedCard.locator('.step a').evaluateAll((links) => links.map((link) => link.href)),
  );
  check(
    sharedFees.length >= 2 && sharedFees.every((fee) => fee < 1),
    `its ${sharedFees.length} transactions paid ${sharedFees.join(', ')} XLM in fees`,
  );
  await shot(page, 'live-shared');

  // A charge in Circle's test USDC under a standing limit: the visitor needs none and signs nothing.
  const usdcCard = page.locator('[data-live-usdc]');
  // The first button of the page starts it, so a visitor needs one press and no scrolling.
  await page.evaluate(() => window.scrollTo(0, 0));
  const first = page.locator('[data-action="hero-charge"]');
  check(await first.isVisible(), 'the first button of the page charges a live subscription');
  await first.click();
  await usdcCard
    .locator('.step-done')
    .nth(3)
    .waitFor({ timeout: 120_000 })
    .catch(() => {});
  const usdcText = await text(usdcCard);
  check((await usdcCard.locator('.step-done').count()) === 4, 'the charge in USDC finished');
  check(/holds [\d.,]+ USDC/.test(usdcText), 'the demo account’s USDC balance is read from the contract');
  check(
    /0\.01 USDC moved from account \d+/.test(usdcText) || /charged by another visitor/.test(usdcText),
    '0.01 USDC is charged under the limit',
  );
  check(/LimitExceeded/.test(usdcText), 'a charge above what the minute allows is refused by the contract');
  check(
    /USDC moved back to account \d+|holds nothing to send back/.test(usdcText),
    'the demo shop sends back what it took',
  );
  await shot(page, 'live-usdc');

  await page.reload();
  check(await balance('8 XLM', 30_000), 'after a reload the account and its balance are shown');
  const account = await page.getByRole('link', { name: 'Open its page' }).getAttribute('href');
  await page.goto(url + account);
  check(await seen(/8 XLM/, 60_000), 'the public page of that account shows 8 XLM');
  check(await seen(/ended/i, 30_000), 'and its two subscriptions as ended');

  await page.goto(url);
  const audit = await page.getByRole('link', { name: 'Audit it yourself' }).getAttribute('href');
  await page.goto(url + audit);
  check(
    await seen(/Nothing contradicts the ledger/, 120_000),
    'the public audit of the live contract passes',
  );
  check((await page.locator('.verdict-bad').count()) === 0, 'and shows no failed check');
  // Testnet's price for storage out of reach: every simulation is answered as costing 500 XLM,
  // more than a transaction can offer. The page must say so and offer the shared accounts.
  const dear = await browser.newContext();
  const visitor = watch(await dear.newPage());
  const inflate = async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    if (/"minResourceFee"/.test(body)) {
      // The price is in two places of the answer: the figure, and the data the transaction is built from.
      const answer = JSON.parse(body);
      answer.result.transactionData = new SorobanDataBuilder(answer.result.transactionData)
        .setResourceFee('5000000000')
        .build()
        .toXDR('base64');
      answer.result.minResourceFee = '5000000000';
      body = JSON.stringify(answer);
    }
    await route.fulfill({ response, body });
  };
  await visitor.route(/soroban-testnet\.stellar\.org/, inflate);
  await visitor.goto(url);
  await visitor.locator('[data-opening-cost]').waitFor({ timeout: 60_000 });
  const note = await text(visitor.locator('[data-opening-cost]'));
  check(
    /Testnet asks 500(\.\d+)? XLM to open an account right now/.test(note) &&
      /more than this page lets one step cost/.test(note),
    `priced out of reach, the page says what opening an account costs: ${note.slice(0, 90)}`,
  );
  check(
    await visitor.locator('[data-live-shared]').isVisible(),
    'and offers the shared demo accounts without being asked',
  );
  await visitor.getByTestId('live-pay').click();
  const refusal = visitor.locator('.live-try .error').first();
  await refusal.waitFor({ timeout: 120_000 });
  const said = await text(refusal);
  check(
    /the network asks 500(\.\d+)? XLM for this call, more than one transaction can pay at all/i.test(said) &&
      /Nothing was sent/.test(said) &&
      /testnet’s price for storage/.test(said),
    `a payment that cannot be afforded stops with a sentence: ${said.slice(0, 120)}`,
  );
  check(!/uint32|undefined|\[object/.test(said), 'in plain words, with no raw error');
  await visitor.unrouteAll({ behavior: 'ignoreErrors' });
  await visitor.getByTestId('live-shared').click();
  await visitor
    .locator('[data-live-shared] .step-done')
    .nth(4)
    .waitFor({ timeout: 180_000 })
    .catch(() => {});
  check(
    (await visitor.locator('[data-live-shared] .step-done').count()) === 5,
    'the run on the shared demo accounts still goes through for that visitor',
  );
  await shot(visitor, 'live-dear');
  await dear.close();
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  await finish();
} catch (error) {
  await finish(error);
}
