// Drives the landing page against the reference deployment on testnet: the
// live figures it reads when it opens, and a payment a visitor makes into
// that contract with no sandbox and no wallet. Then the visitor's account
// page and the public audit. The first page shows one card, the story of
// one subscription; everything else is under "Try more", closed until asked
// for. Setup is in web-lib.mjs. About eight minutes.
import { SorobanDataBuilder } from '@stellar/stellar-sdk';
import { openSite, openTry } from './web-lib.mjs';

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

  // A first visit shows one thing to do: the story. Everything else is closed under "Try more".
  const cards = {
    usdc: '[data-live-usdc]',
    plan: '[data-live-plan]',
    purse: '[data-live-purse]',
    passkey: '[data-live-passkey]',
    own: '[data-live-pay]',
    shared: '[data-live-shared]',
    sandbox: '[data-live-sandbox]',
    shop: 'a[href="#/shop"]',
  };
  const tops = await page.evaluate(() => {
    const top = (selector) => document.querySelector(selector).getBoundingClientRect().top + scrollY;
    return {
      headline: top('.landing h1'),
      story: top('[data-live-story]'),
      button: top('[data-testid="live-story"]'),
      more: top('[data-try-more]'),
      facts: top('.live-facts-card'),
    };
  });
  check(
    tops.headline < tops.story && tops.story < tops.more && tops.more < tops.facts && tops.button < 900,
    `the headline, then the story with its button on the first screen (at ${Math.round(tops.button)} px), then “Try more”, then the contract’s figures`,
  );
  const shownAtFirst = [];
  for (const [id, selector] of Object.entries(cards)) {
    if (await page.locator(selector).first().isVisible()) shownAtFirst.push(id);
  }
  check(
    (await page.locator('[data-live-story]').isVisible()) &&
      (await page.getByTestId('live-story').isVisible()) &&
      (await page.locator('[data-try-toggle][aria-expanded="true"]').count()) === 0 &&
      shownAtFirst.length === 0,
    `on a first visit only the story card is open: ${shownAtFirst.join(', ') || 'no other card shown'}`,
  );
  check(
    (await page.locator('.landing .btn-primary:visible').count()) === 1,
    'and its button is the only main button on the page',
  );
  const rows = await page.locator('[data-try-toggle]').evaluateAll((heads) =>
    heads.map((head) => ({
      id: head.dataset.tryToggle,
      title: head.querySelector('strong')?.textContent ?? '',
      text: head.querySelector('.try-words span')?.textContent ?? '',
      time: head.querySelector('.try-time')?.textContent ?? '',
    })),
  );
  // Mainnet is no card of this page: it says how many signatures, or that it is not there yet. The last row,
  // "More demos", holds the five that are not about a subscription's story and says how many they are.
  const onTestnet = rows.filter((row) => row.id !== 'mainnet' && row.id !== 'rest');
  const mainnet = rows.find((row) => row.id === 'mainnet');
  const rest = rows.find((row) => row.id === 'rest');
  const visibleRows = [];
  for (const row of rows) {
    if (await page.locator(`[data-try-toggle="${row.id}"]`).isVisible()) visibleRows.push(row.id);
  }
  check(
    onTestnet.length === Object.keys(cards).length &&
      rows.every((row) => row.title.length > 8 && /\.$/.test(row.text)) &&
      onTestnet.every((row) => /second|minute/.test(row.time)) &&
      /^(five signatures|not available yet)$/.test(mainnet?.time ?? '') &&
      rest?.time === '5 more',
    `“Try more” lists ${rows.length - 1} things, each with a title, one sentence and how long it takes`,
  );
  check(
    visibleRows.join(' ') === 'plan purse passkey mainnet rest',
    `on a first visit it shows the three about subscriptions, mainnet and one row for the other five: ${visibleRows.join(', ')}`,
  );
  for (const [id, selector] of Object.entries(cards)) {
    await openTry(page, id);
    const opened = await page.locator(selector).first().isVisible();
    await page.locator(`[data-try-toggle="${id}"]`).click();
    const closed = !(await page.locator(selector).first().isVisible());
    check(opened && closed, `“${rows.find((row) => row.id === id)?.title}” opens its card and closes again`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  check(
    await page.evaluate(() => {
      const top = (selector) => document.querySelector(selector).getBoundingClientRect().top;
      return (
        document.documentElement.scrollWidth <= window.innerWidth &&
        top('[data-live-story]') < top('[data-try-more]') &&
        top('[data-try-more]') < top('.live-facts-card')
      );
    }),
    'at 390 px the first page keeps that order and does not scroll sideways',
  );
  for (const id of Object.keys(cards)) await openTry(page, id);
  check(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'with every card open at 390 px it still does not scroll sideways',
  );
  await shot(page, 'live-landing-phone-open');
  for (const id of Object.keys(cards)) await page.locator(`[data-try-toggle="${id}"]`).click();
  await page.setViewportSize({ width: 1440, height: 900 });

  await openTry(page, 'own');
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

  // Paid from the wallet: the account stays empty, and the money leaves the wallet in the charge itself.
  const purseCard = page.locator('[data-live-purse]');
  await openTry(page, 'purse');
  check(
    /the money stays in the wallet until the moment of the charge/i.test(await text(purseCard)),
    'the card says where the money waits',
  );
  const pursed = Date.now();
  await page.getByTestId('live-purse').click();
  check(
    await page.getByTestId('live-pay').isDisabled(),
    'no payment can be started while the charge from the wallet runs',
  );
  await purseCard
    .locator('.step-done')
    .nth(5)
    .waitFor({ timeout: 300_000 })
    .catch(() => {});
  let purseText = await text(purseCard);
  if (process.env.SAY) console.log(purseText);
  check(
    (await purseCard.locator('.step-done').count()) === 6,
    `the six steps of a charge from the wallet finished in ${Math.round((Date.now() - pursed) / 1000)} s`,
  );
  check(
    /account \d+ holds 0 XLM in the contract; the wallet G\w+…\w+ holds [\d.,]+ XLM/.test(purseText),
    'an account was opened and nothing was paid into it',
  );
  check(
    /subscription \d+\/1 to the shop, account \d+/.test(purseText) &&
      /now pays account \d+ from this wallet and no other/.test(purseText) &&
      /2 XLM until ledger \d+/.test(purseText),
    'the wallet signed a limit, enrolled with the purse and gave it an allowance',
  );
  const moved = purseText.match(
    /The wallet held ([\d.,]+) XLM and holds ([\d.,]+) XLM: 2 XLM left it\. Account \d+ holds 0 XLM in the contract, as before/,
  );
  const figure = (words) => Math.round(Number(words.replace(/,/g, '')) * 1e7);
  check(
    moved !== null && figure(moved[1]) - figure(moved[2]) === 20_000_000,
    `the charge took exactly 2 XLM from the wallet and the account in the contract stayed at 0: ${moved?.[1]} then ${moved?.[2]}`,
  );
  const still = purseText.match(
    /refused by the purse \(AboveLimit\): nothing was sent, and the wallet still holds ([\d.,]+) XLM/,
  );
  check(
    still !== null && moved !== null && still[1] === moved[2],
    'a charge above the limit is refused by the purse and the wallet does not change',
  );
  check(
    (await purseCard.locator('.step a').count()) === 5,
    'five transactions linked: the account, the limit, the enrolment, the allowance, the charge',
  );
  const purseFees = await page.evaluate(
    async (hrefs) => {
      const fees = [];
      for (const href of hrefs) {
        const hash = href.match(/[0-9a-f]{64}/)?.[0];
        const tx = await (await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`)).json();
        fees.push(tx.successful === true ? Number(tx.fee_charged) / 1e7 : NaN);
      }
      return fees;
    },
    await purseCard.locator('.step a').evaluateAll((links) => links.map((link) => link.href)),
  );
  check(
    purseFees.length === 5 && purseFees.every((fee) => fee >= 0),
    `each of them is on the ledger; they paid ${purseFees.join(', ')} XLM in fees`,
  );
  await shot(page, 'live-purse');
  // On a phone the card and its steps stay inside the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  const widths = await page.evaluate(() => {
    const card = document.querySelector('[data-live-purse]').getBoundingClientRect();
    return { page: document.scrollingElement.scrollWidth, left: card.left, right: card.right };
  });
  check(
    widths.page <= 390 && widths.left >= 0 && widths.right <= 390,
    `at 390 px nothing overflows: the page is ${widths.page} px wide, the card from ${Math.round(widths.left)} to ${Math.round(widths.right)}`,
  );
  await shot(page, 'live-purse-phone');
  await page.setViewportSize({ width: 1440, height: 900 });
  const repeated = Date.now();
  await page.getByTestId('live-purse').click();
  await page
    .getByRole('button', { name: 'Be charged from the wallet once more' })
    .and(page.locator(':not([disabled])'))
    .waitFor({ timeout: 240_000 })
    .catch(() => {});
  purseText = await text(purseCard);
  check(
    (await purseCard.locator('.step-done').count()) === 6 &&
      /already names this wallet/.test(purseText) &&
      /subscription \d+\/2 to the shop/.test(purseText),
    `a second press opens no second account and enrolls nothing twice, and is charged under a new limit, in ${Math.round((Date.now() - repeated) / 1000)} s`,
  );
  check(
    (await purseCard.locator('.step a').count()) === 3,
    'three transactions this time: the limit, the allowance, the charge',
  );

  // The run on accounts that exist already: nothing is opened, so it costs the network's floor.
  await openTry(page, 'shared');
  const sharedCard = page.locator('[data-live-shared]');
  const sharedAt = Date.now();
  await page.getByTestId('live-shared').click();
  check(
    await page.getByTestId('live-pay').isDisabled(),
    'no payment can be started while the shared run goes',
  );
  await sharedCard
    .locator('.step-done, .step-skipped')
    .nth(4)
    .waitFor({ timeout: 180_000 })
    .catch(() => {});
  const sharedText = await text(sharedCard);
  check(
    (await sharedCard.locator('.step-done, .step-skipped').count()) === 5,
    `the run on the shared demo accounts finished in ${Math.round((Date.now() - sharedAt) / 1000)} s`,
  );
  check(
    /5 XLM credited to account \d+|collected it a moment ago/.test(sharedText),
    'the payment was credited to the shared account',
  );
  check(
    /0\.2 XLM moved from account \d+ to the shop’s|not charged: visitors have already taken/.test(sharedText),
    'the standing subscription was charged by this press, or the page says the minute’s limit is used up',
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
  await openTry(page, 'usdc');
  await page.getByTestId('live-usdc').click();
  await usdcCard
    .locator('.step-done, .step-skipped')
    .nth(3)
    .waitFor({ timeout: 120_000 })
    .catch(() => {});
  const usdcText = await text(usdcCard);
  check((await usdcCard.locator('.step-done, .step-skipped').count()) === 4, 'the charge in USDC finished');
  check(/holds [\d.,]+ USDC/.test(usdcText), 'the demo account’s USDC balance is read from the contract');
  check(
    /0\.01 USDC moved from account \d+/.test(usdcText) ||
      /not charged: visitors have already taken/.test(usdcText),
    '0.01 USDC is charged under the limit by this press, or the page says the minute’s limit is used up',
  );
  check(/LimitExceeded/.test(usdcText), 'a charge above what the minute allows is refused by the contract');
  check(
    /USDC moved back to account \d+|holds nothing to send back/.test(usdcText),
    'the demo shop sends back what reached it',
  );
  await shot(page, 'live-usdc');
  // Pressed again in the same minute: a charge of its own with its own transaction, not a tick for someone else's.
  const usdcFirst = await usdcCard.locator('.step a').first().getAttribute('href');
  await page.getByTestId('live-usdc').click();
  await page.waitForTimeout(1500);
  await usdcCard
    .locator('.step-done, .step-skipped')
    .nth(3)
    .waitFor({ timeout: 120_000 })
    .catch(() => {});
  const usdcAgain = await text(usdcCard);
  const usdcSecond = await usdcCard.locator('.step a').first().getAttribute('href');
  check(
    (/0\.01 USDC moved from account \d+/.test(usdcAgain) && usdcSecond !== usdcFirst) ||
      (/not charged: visitors have already taken/.test(usdcAgain) &&
        (await usdcCard.locator('.step-skipped').count()) === 1),
    'a second press in the same minute makes a charge and a transaction of its own, or is marked as not charged',
  );

  await page.reload();
  await page.locator('[data-try-toggle="plan"]').waitFor({ timeout: 60_000 });
  check(
    (await page.locator('[data-try-toggle][aria-expanded="true"]').count()) === 0,
    'after a reload everything under “Try more” is closed again',
  );
  await openTry(page, 'own');
  check(await balance('8 XLM', 30_000), 'after a reload the account and its balance are shown');
  const account = await page.getByRole('link', { name: 'Open its page' }).getAttribute('href');
  await page.goto(url + account);
  check(await seen(/8 XLM/, 60_000), 'the public page of that account shows 8 XLM');
  check(await seen(/ended/i, 30_000), 'and its two subscriptions as ended');

  // The first button of the page: one subscription from start to refund, on a plan that stands on the ledger.
  await page.goto(url);
  const first = page.locator('[data-action="hero-charge"]');
  check(
    (await first.isVisible()) &&
      (await first.getAttribute('data-testid')) === 'live-story' &&
      /Subscribe, be charged, cancel, get the rest back/.test(await text(first)),
    'the first button of the page tells the story of one subscription',
  );
  const storyCard = page.locator('[data-live-story]');
  check(
    await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.live-now > .live-card')];
      return cards[0]?.hasAttribute('data-live-story') === true;
    }),
    'the story is the first card',
  );
  const storyAt = Date.now();
  await first.click();
  await storyCard
    .locator('[data-story-result]')
    .waitFor({ timeout: 180_000 })
    .catch(() => {});
  await storyCard
    .locator('[data-plan-record]')
    .waitFor({ timeout: 30_000 })
    .catch(() => {});
  const storyText = await text(storyCard);
  check(
    (await storyCard.locator('.step-done').count()) === 5,
    `subscribed, billed, refused and refunded in ${Math.round((Date.now() - storyAt) / 1000)} s`,
  );
  check(/2 XLM moved from your account to the plan’s/.test(storyText), 'the plan billed its price, 2 XLM');
  check(/refused by the plan \(NotDue\)/.test(storyText), 'a second charge in the same period is refused');
  const storyBack = Number(storyText.match(/([\d.]+) XLM came back to your account/)?.[1]);
  check(
    storyBack > 1.8 && storyBack < 2,
    `cancelling returned ${storyBack} XLM of the 2 XLM: the share of the period not used`,
  );
  // What the merchant kept and the seconds the page names agree with each other and with the plan's rule:
  // the price is earned evenly over the period, counted from the moment of subscribing.
  const keptSaid = storyText.match(
    /and (\d+) of its 600 seconds had passed on the ledger: the merchant keeps ([\d.]+) XLM for them/,
  );
  const [secondsSaid, keptXlm] = keptSaid ? [Number(keptSaid[1]), Number(keptSaid[2])] : [NaN, NaN];
  check(
    Math.abs(keptXlm + storyBack - 2) < 1e-7 && Math.abs((2 * secondsSaid) / 600 - keptXlm) < 1e-6,
    `the refund sentence adds up: ${secondsSaid} of 600 seconds, ${keptXlm} XLM kept, ${storyBack} XLM back`,
  );
  check(
    /charged \d+ times, none undone, \d+ cancelled with a refund, price never raised/.test(storyText),
    'the plan’s own record is shown after the run',
  );
  check(
    (await storyCard.locator('.step a').count()) >= 3,
    'the subscription, the charge and the refund are linked',
  );
  await shot(page, 'live-story');
  // On a phone the finished story, with its steps and links, stays inside the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  check(
    await page.evaluate(() => {
      const card = document.querySelector('[data-live-story]').getBoundingClientRect();
      return card.left >= 0 && card.right <= 390 && document.documentElement.scrollWidth <= window.innerWidth;
    }),
    'at 390 px the finished story fits the screen',
  );
  await shot(page, 'live-story-phone');
  await page.setViewportSize({ width: 1440, height: 900 });

  // In a browser that has never been here the first step takes the longest: it says what it is waiting for.
  const firstVisit = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const arrival = watch(await firstVisit.newPage());
  await arrival.goto(url);
  await arrival.locator('[data-action="hero-charge"]').click();
  const doing = arrival.locator('[data-live-story] .step-doing').first();
  await doing.waitFor({ timeout: 60_000 }).catch(() => {});
  const doingText = (await doing.count()) ? await text(doing) : '';
  check(
    /getting test coins from the testnet faucet|opening your account in the contract|paying 5 XLM of test money into account/.test(
      doingText,
    ),
    `while the first step of the story runs it says what it is doing: “${doingText}”`,
  );
  await firstVisit.close();

  // My subscriptions for someone who has nothing: one button first, the wallet chooser only when asked for.
  const fresh = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const newcomer = watch(await fresh.newPage());
  await newcomer.goto(`${url}#/mine`);
  const startBlock = newcomer.locator('[data-mine-start]');
  await startBlock.waitFor({ timeout: 30_000 });
  const tryButton = newcomer.locator('[data-action="mine-make"]');
  check(
    (await text(tryButton)) === 'Try it with a test wallet' &&
      (await newcomer.locator('.mine .btn:visible').count()) === 1 &&
      (await newcomer.locator('.wallet-pick').count()) === 0 &&
      (await newcomer.locator('[data-mine-summary], [data-mine-purse], [data-mine-sub]').count()) === 0,
    'with no wallet, my subscriptions offers one button, “Try it with a test wallet”, and nothing else to decide',
  );
  const connect = newcomer.locator('[data-action="mine-connect"]');
  check(
    (await text(connect)) === 'Connect your own wallet' &&
      (await newcomer.evaluate(() => {
        const top = (selector) => document.querySelector(selector).getBoundingClientRect().top;
        return top('[data-action="mine-make"]') < top('[data-action="mine-connect"]');
      })),
    'connecting a wallet of one’s own is the smaller choice beneath it',
  );
  await connect.click();
  check(
    (await newcomer.locator('.wallet-pick').isVisible()) && !(await tryButton.isVisible()),
    'which opens the wallet chooser',
  );
  await newcomer.getByRole('button', { name: 'Back to the test wallet' }).click();
  check(
    (await tryButton.isVisible()) &&
      (await newcomer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)),
    'and can be left again; at 390 px the page fits the screen',
  );
  await shot(newcomer, 'mine-start-phone');
  const madeAt = Date.now();
  await tryButton.click();
  const making = newcomer.locator('.mine [role="status"]').filter({ hasText: /Step \d of 5/ });
  await making
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  check((await making.count()) === 1, 'while it runs the page says which of its five steps it is on');
  await newcomer
    .locator('[data-mine-note]')
    .filter({ hasText: 'was billed 2 XLM' })
    .waitFor({ timeout: 240_000 })
    .catch(() => {});
  check(
    (await newcomer.locator('[data-mine-sub]').count()) === 1 &&
      /was billed 2 XLM, taken from the wallet/.test(await text(newcomer.locator('[data-mine-note]'))),
    `one press makes the test wallet and its one subscription, in ${Math.round((Date.now() - madeAt) / 1000)} s`,
  );
  const only = await text(newcomer.locator('[data-mine-sub]'));
  check(
    /paid from your wallet/.test(only) &&
      /taken from your wallet at that moment/.test(only) &&
      (await newcomer.locator('[data-mine-uncovered]').count()) === 0,
    'that subscription is paid from the wallet, with nothing kept in the contract, so the budget and Stop all cover it',
  );
  check(
    await newcomer.evaluate(() => {
      const top = (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? NaN;
      return (
        top('[data-mine-sub]') < top('[data-mine-budgets]') &&
        top('[data-mine-budgets]') < top('[data-mine-switch]') &&
        top('[data-mine-refund]') < top('[data-mine-budgets]') &&
        document.querySelector('[data-mine-start]') === null &&
        document.documentElement.scrollWidth <= window.innerWidth
      );
    }),
    'the rest appears after it, top to bottom: the subscription and what cancelling returns, the budget, stop all',
  );
  check(
    (await newcomer.locator('.mine details.how').count()) === 1 &&
      (await newcomer.locator('.mine details.how[open]').count()) === 0 &&
      /signing with the test wallet of this browser/i.test(await text(newcomer.locator('.mine'))),
    'the long explanation is closed under “How this works”, and the page says which wallet signs',
  );
  await shot(newcomer, 'mine-made-phone');
  // The headline and the row agree: after Stop all, the one subscription says its next charge is refused.
  await newcomer.locator('[data-action="mine-stop"]').click();
  await newcomer
    .locator('[data-mine-stopped]')
    .waitFor({ timeout: 90_000 })
    .catch(() => {});
  const stoppedRow = await text(newcomer.locator('[data-mine-sub]'));
  check(
    (await newcomer.locator('[data-mine-stopped]').count()) === 1 &&
      /You have stopped charges from your wallet, so it will be refused/.test(stoppedRow) &&
      !/account \d+ holds/.test(stoppedRow) &&
      (await newcomer.locator('[data-mine-still]').count()) === 0,
    'after Stop all the page says everything is stopped and the subscription says its next charge will be refused',
  );
  await shot(newcomer, 'mine-stopped-phone');
  check(
    await newcomer.evaluate(() => {
      const top = document.querySelector('.pub-top').getBoundingClientRect();
      const brand = document.querySelector('.pub-top .brand').getBoundingClientRect();
      const audit = document.querySelector('.pub-top .pub-audit').getBoundingClientRect();
      // One row: the link to the audit sits beside the name, not under it, and nothing wraps.
      return (
        top.height <= 76 &&
        audit.top < brand.bottom &&
        audit.bottom > brand.top &&
        audit.height <= 28 &&
        document.documentElement.scrollWidth <= window.innerWidth
      );
    }),
    'on a phone the header of the page is one compact row',
  );
  await fresh.close();

  // My subscriptions: what this wallet has across merchants, what cancelling returns, one budget, one switch.
  await page.goto(`${url}#/mine`);
  const mine = page.locator('[data-mine]');
  await mine
    .locator('[data-mine-summary]')
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  check(
    /signing with the test wallet of this browser/i.test(await text(mine)),
    'the page of my subscriptions opens with the test wallet of this browser, no wallet installed',
  );
  check(
    /the test wallet it offers is a key kept in this browser/.test(
      await text(page.locator('.pub-foot').last()),
    ),
    'and its footer says that the test wallet is a key kept in this browser',
  );
  const fromWallet = mine.locator('[data-mine-sub]').filter({ hasText: 'paid from your wallet' });
  check((await fromWallet.count()) >= 1, 'it lists the subscription that is paid from the wallet');
  // The subscription the story cancelled is there too, with what came back, read from the plan's own event.
  const ended = mine.locator('[data-mine-ended]').first();
  await ended.waitFor({ timeout: 60_000 }).catch(() => {});
  const endedText = (await ended.count()) ? await text(ended) : '';
  check(
    /2 XLM every 10 minutes/.test(endedText) &&
      /Cancelled .*1\.9\d+ XLM came back in the same transaction and the merchant kept 0\.0\d+ XLM/.test(
        endedText,
      ) &&
      (await ended.locator('a[href*="/tx/"]').count()) === 1,
    `the subscription the story cancelled is listed as ended, with the refund and its transaction: ${endedText.slice(0, 120)}…`,
  );
  check(
    /ended earlier, shown below/.test(await text(mine.locator('[data-mine-summary]'))) &&
      (await mine.locator('[data-mine-holds]').count()) >= 1,
    'the summary points to it, and the account that got the refund is shown with what it holds',
  );
  await page.locator('[data-action="mine-make"]').first().click();
  await mine
    .locator('[data-mine-note]')
    .filter({ hasText: 'was billed 2 XLM' })
    .waitFor({ timeout: 180_000 })
    .catch(() => {});
  const planned = mine.locator('[data-mine-sub]').filter({ has: page.locator('.chip-ok') });
  check(
    (await planned.count()) === 1,
    `one press subscribes the test wallet to the demo plan, billed once: ${await planned.count()} in the list`,
  );
  await shot(page, 'mine-made');
  const plannedText = await text(planned.first());
  check(
    /2 XLM every 10 minutes/.test(plannedText) && /Next charge 2 XLM from/.test(plannedText),
    'the plan’s price and the time of the next charge are shown',
  );
  check(
    /paid from your wallet/.test(plannedText) && /taken from your wallet at that moment/.test(plannedText),
    'it is paid from the wallet at the moment of the charge, not from a balance',
  );
  check(
    /Track record .*charged \d+ times, none undone, \d+ cancelled with a refund, price never raised/.test(
      plannedText,
    ),
    'with the plan’s own record',
  );
  const refundShown = async () =>
    Number((await text(planned.first().locator('[data-mine-refund]'))).match(/([\d.]+) XLM comes back/)?.[1]);
  const refundThen = await refundShown();
  await page.waitForTimeout(4000);
  const refundNow = await refundShown();
  check(
    refundThen > 1.8 && refundNow < refundThen,
    `what cancelling would return is counted down: ${refundThen} XLM, then ${refundNow} XLM`,
  );
  // One budget for everything paid from the wallet, then the switch.
  await mine.locator('[data-mine-limit]').fill('3');
  await page.locator('[data-action="mine-budget"]').click();
  await mine
    .locator('[data-mine-budget="XLM"]')
    .waitFor({ timeout: 90_000 })
    .catch(() => {});
  check(
    /0 XLM of 3 XLM used in this day, by all subscriptions together/.test(await text(mine)),
    'a budget of 3 XLM a day is set for all subscriptions paid from the wallet',
  );
  await page.locator('[data-action="mine-stop"]').click();
  await mine
    .locator('[data-mine-stopped]')
    .waitFor({ timeout: 90_000 })
    .catch(() => {});
  check(
    (await mine.locator('[data-mine-stopped]').count()) === 1,
    'one press stops everything paid from the wallet',
  );
  check(
    /You have stopped charges from your wallet/.test(await text(fromWallet.first())),
    'and the subscription paid from the wallet says its next charge will be refused',
  );
  check(
    /You have stopped charges from your wallet/.test(await text(planned.first())) &&
      (await mine.locator('[data-mine-uncovered], [data-mine-still]').count()) === 0,
    'so does the demo plan’s subscription: no row is left that Stop all does not cover',
  );
  // The charge is then refused on the ledger, not only on this page.
  await page.goto(url);
  await openTry(page, 'purse');
  await page.getByTestId('live-purse').click();
  const stoppedCard = page.locator('[data-live-purse]');
  await stoppedCard
    .locator('.error')
    .waitFor({ timeout: 120_000 })
    .catch(() => {});
  check(
    /Stopped/.test(await text(stoppedCard)),
    'a charge from the wallet is refused by the purse while it is stopped',
  );
  await page.goto(`${url}#/mine`);
  await page
    .locator('[data-action="mine-resume"]')
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  await page.locator('[data-action="mine-resume"]').click();
  await page
    .locator('[data-action="mine-stop"]')
    .waitFor({ timeout: 90_000 })
    .catch(() => {});
  check((await mine.locator('[data-mine-stopped]').count()) === 0, 'one press resumes');
  await page.locator('[data-action="mine-budget-clear"]').click();
  await mine
    .locator('[data-mine-budget="XLM"]')
    .waitFor({ state: 'detached', timeout: 90_000 })
    .catch(() => {});
  check((await mine.locator('[data-mine-budget]').count()) === 0, 'the budget is removed again');
  // Cancel the plan subscription and get the unused share back.
  const cancelLabel = await text(planned.first().locator('[data-action^="mine-cancel-"]'));
  check(
    /Cancel and get [\d.]+ XLM back/.test(cancelLabel),
    `the button says what comes back: ${cancelLabel}`,
  );
  await planned.first().locator('[data-action^="mine-cancel-"]').click();
  await mine
    .locator('[data-mine-note]')
    .waitFor({ timeout: 90_000 })
    .catch(() => {});
  check(
    /The plan returned the unused share of the last charge, about [\d.]+ XLM, to your wallet/.test(
      await text(mine.locator('[data-mine-note]')),
    ),
    'cancelling there returns the unused share in the same transaction',
  );
  check((await planned.count()) === 0, 'and the subscription is gone from the list');
  await shot(page, 'mine');
  await page.setViewportSize({ width: 390, height: 844 });
  check(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'at 390 px the page of my subscriptions fits the screen',
  );
  await page.setViewportSize({ width: 1440, height: 900 });

  // An address the site has no page for says so.
  await page.goto(`${url}#/no-such-page`);
  check(
    (await page.locator('[data-not-found]').count()) === 1 && (await page.locator('.live-now').count()) === 0,
    'an unknown address shows a not-found message and not the first page',
  );

  await page.goto(url);
  const audit = await page.getByRole('link', { name: 'Audit it yourself' }).getAttribute('href');
  await page.goto(url + audit);
  check(
    await seen(/Nothing contradicts the ledger/, 300_000),
    'the public audit of the live contract passes',
  );
  check((await page.locator('.verdict-bad').count()) === 0, 'and shows no failed check');
  await page.setViewportSize({ width: 390, height: 844 });
  check(
    await page.evaluate(() => {
      const wrap = document.querySelector('.audit-deposits')?.closest('.table-wrap');
      return (
        wrap !== null &&
        wrap !== undefined &&
        wrap.scrollWidth <= wrap.clientWidth &&
        document.documentElement.scrollWidth <= window.innerWidth
      );
    }),
    'at 390 px the audit’s list of deposits does not scroll sideways',
  );
  await page.setViewportSize({ width: 1440, height: 900 });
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
    (await visitor.locator('[data-live-shared]').isVisible()) &&
      (await visitor.getByTestId('live-shared').isVisible()),
    'and opens the shared demo accounts under “Try more” without being asked',
  );
  await visitor.getByTestId('live-story').click();
  const storyRefusal = visitor.locator('[data-live-story] .error');
  await storyRefusal.waitFor({ timeout: 120_000 });
  const storySaid = await text(storyRefusal);
  check(
    /the network asks 500(\.\d+)? XLM for this call/i.test(storySaid) &&
      /Nothing was sent/.test(storySaid) &&
      !/uint32|undefined|\[object/.test(storySaid),
    `the first button stops with a sentence when the account cannot be afforded: ${storySaid.slice(0, 100)}`,
  );
  await openTry(visitor, 'own');
  await visitor.getByTestId('live-pay').click();
  const refusal = visitor.locator('[data-live-pay] .error').first();
  await refusal.waitFor({ timeout: 120_000 });
  const said = await text(refusal);
  check(
    /the network asks 500(\.\d+)? XLM for this call, more than one transaction can pay at all/i.test(said) &&
      /Nothing was sent/.test(said) &&
      /testnet’s price for storage/.test(said),
    `a payment that cannot be afforded stops with a sentence: ${said.slice(0, 120)}`,
  );
  check(!/uint32|undefined|\[object/.test(said), 'in plain words, with no raw error');
  await openTry(visitor, 'purse');
  await visitor.getByTestId('live-purse').click();
  const purseRefusal = visitor.locator('[data-live-purse] .error');
  await purseRefusal.waitFor({ timeout: 120_000 });
  const purseSaid = await text(purseRefusal);
  check(
    /the network asks 500(\.\d+)? XLM for this call/i.test(purseSaid) &&
      /Nothing was sent/.test(purseSaid) &&
      /testnet’s price for storage/.test(purseSaid) &&
      !/uint32|undefined|\[object/.test(purseSaid),
    `the charge from the wallet stops with the same sentence: ${purseSaid.slice(0, 100)}`,
  );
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
