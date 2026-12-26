// Drives a subscribe link and the payer's own page on testnet, signing with
// the sandbox's customer key in place of a wallet: the plan as the customer
// sees it, one press that does the steps that are left, a double click, the merchant's biller, taking
// money out, ending the subscription, links that do not work and a phone
// screen. Setup is in web-lib.mjs. About six minutes.
import { TESTNET, depositAddress, invoiceId, nativeToken } from '@berth/sdk';
import { STORE, openSite, openTry } from './web-lib.mjs';

const { url, context, page, errors, watch, shot, check, text, finish } = await openSite();
const button = (name) => page.getByRole('button', { name });
let sub;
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
  const link = await page.locator('[data-action="plan-link"]').getAttribute('href');
  check(
    /^#\/subscribe\/W[A-Z2-7]{68}\?price=3&every=120&name=Sandbox\+plan$/.test(link ?? ''),
    `the plan link: ${link?.slice(0, 24)}…${link?.slice(-36)}`,
  );
  const contractId = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).contractId, STORE);

  sub = watch(await context.newPage());
  await sub.goto(`${url}${link}`);
  await sub.getByText('What you agree to').waitFor({ timeout: 30_000 });
  const head = await text(sub.locator('.pub-card'));
  check(
    /Sandbox plan/i.test(head) &&
      /3 XLM/.test(head) &&
      /every 2 minutes/.test(head) &&
      /Paid to account 1 /.test(head),
    `the plan as the customer sees it: ${head.slice(0, 90)}`,
  );
  check(/at most 3 XLM every 2 minutes/.test(head), 'the terms name the limit');
  await sub.locator('[data-action="use-sandbox"]').waitFor({ timeout: 30_000 });
  await sub.locator('[data-action="use-sandbox"]').click();
  await sub.locator('.sub-steps').waitFor({ timeout: 60_000 });
  const steps0 = await text(sub.locator('.sub-steps'));
  check(
    /Account 2 is yours/.test(steps0) && /The account holds 0 XLM/.test(steps0),
    `the customer’s account is found: ${steps0.slice(0, 60)}`,
  );
  const go = sub.locator('[data-action="sub-go"]');
  const asks = sub.locator('[data-sub-asks]');
  const stepState = (key) => sub.locator(`[data-sub-step="${key}"]`).getAttribute('data-state');
  check(
    (await go.count()) === 1 &&
      /^Subscribe/.test(await text(go)) &&
      (await sub.locator('.sub-steps button').count()) === 0,
    'there is one button, “Subscribe”, and none per step',
  );
  // Nothing typed pays in what is missing, here one period's price.
  check(
    /It takes 2 signatures, one after another: pay in 3 XLM, sign the limit\./.test(await text(asks)) &&
      /A Stellar transaction carries one contract call/.test(await text(asks)),
    `beside the button: how many signatures, for what, and why they are not one: ${(await text(asks)).slice(0, 70)}`,
  );
  check(
    (await stepState('open')) === 'done' &&
      (await stepState('deposit')) === 'waiting' &&
      (await stepState('agree')) === 'waiting',
    'the list shows the account as done and the two steps that are left',
  );
  await shot(sub, 'subscribe-steps');
  await sub.getByLabel(/Amount to put in/).fill('1');
  check(
    (await go.isDisabled()) && /One period needs 3 XLM in the account/.test(await text(asks)),
    'an amount below one period’s price cannot be started',
  );
  await sub.getByLabel(/Amount to put in/).fill('7');
  check(/pay in 7 XLM, sign the limit/.test(await text(asks)), 'a larger amount typed is what is paid in');

  // One press, clicked twice: the deposit and the signature, each once.
  await go.dblclick();
  await sub.locator('[data-subscribed]').waitFor({ timeout: 120_000 });
  check(
    /The account holds 7 XLM/.test(await text(sub.locator('.sub-steps'))) &&
      (await sub.locator('[data-sub-tx]').count()) === 2 &&
      (await sub.locator('[data-sub-step][data-state="done"]').count()) === 3,
    'one press paid 7 XLM in and signed the limit: every step is ticked, the two made here with their transactions',
  );
  const done = await text(sub.locator('.sub-done'));
  check(
    /Subscription 2\/1 is on the ledger/.test(done) &&
      /charges this period’s 3 XLM at its next run/.test(done),
    `subscribed: ${done.slice(0, 110)}`,
  );
  check((await go.count()) === 0, 'the subscribe button is gone');
  await shot(sub, 'subscribe-done');

  // A second visit finds the subscription instead of offering another.
  await sub.reload();
  await sub.locator('[data-action="use-sandbox"]').click();
  await sub.locator('[data-subscribed]').waitFor({ timeout: 60_000 });
  check((await go.count()) === 0, 'opened again, the page shows the subscription and offers no second one');

  // The merchant's biller charges it, and the customer's page says so.
  await page.bringToFront();
  await page.locator('.billing-rows li').first().waitFor({ timeout: 60_000 });
  check(
    /2\/1/.test(await text(page.locator('.billing-rows'))),
    'the merchant’s billing panel lists the new subscriber',
  );
  await button('Run the biller once').click();
  await page
    .getByText(/paid until/)
    .first()
    .waitFor({ timeout: 90_000 });
  await sub.bringToFront();
  await sub.getByText(/Paid until/).waitFor({ timeout: 60_000 });
  check(true, `after the biller ran: ${(await text(sub.locator('.sub-done'))).slice(0, 60)}`);

  // The customer's own page.
  const manage = await sub.getByRole('link', { name: 'See or end your subscriptions' }).getAttribute('href');
  check(
    /^#\/account\/W[A-Z2-7]{68}$/.test(manage ?? ''),
    `the link to the account page: ${manage?.slice(0, 22)}…`,
  );
  await sub.goto(`${url}${manage}`);
  await sub.locator('.account-subs li').first().waitFor({ timeout: 60_000 });
  const account = async () => text(sub.locator('.account'));
  let seen = await account();
  check(
    /Account 2 /i.test(seen) && /HOLDS, XLM 4 XLM/i.test(seen),
    `the account page: ${seen.slice(0, 100)}`,
  );
  const row = async () => text(sub.locator('.account-subs li').first());
  check(
    /2\/1 · to account 1/.test(await row()) &&
      /active/.test(await row()) &&
      /3 XLM every 2 minutes/.test(await row()) &&
      /CHARGED THIS PERIOD 3 XLM/i.test(await row()),
    `the subscription there: ${(await row()).slice(0, 150)}`,
  );
  check(
    (await sub.locator('[data-action="end-1"]').count()) === 0,
    'nothing can be changed before a wallet is connected',
  );
  await sub.locator('[data-action="use-sandbox"]').click();
  await sub.locator('[data-action="account-withdraw"]').waitFor({ timeout: 30_000 });
  await shot(sub, 'account');
  check(
    /^Take out 4 XLM/.test(await text(sub.locator('[data-action="account-withdraw"]'))),
    'with nothing typed, one press takes out everything the account holds',
  );

  // Take money out.
  await sub.getByLabel('Amount to take out').fill('9');
  check(
    await sub.locator('[data-action="account-withdraw"]').isDisabled(),
    'more than the account holds cannot be taken out',
  );
  await sub.getByLabel('Amount to take out').fill('1');
  await sub.locator('[data-action="account-withdraw"]').click();
  await sub.getByText('1 XLM was sent to your wallet.').waitFor({ timeout: 90_000 });
  check(/HOLDS, XLM 3 XLM/i.test(await account()), 'one XLM was taken out');

  // End the subscription.
  await sub.locator('[data-action="end-1"]').click();
  check(/cannot be started again/.test(await row()), 'ending asks once more');
  await sub.getByRole('button', { name: 'keep it' }).click();
  check(/active/.test(await row()), 'and can be called off');
  await sub.locator('[data-action="end-1"]').click();
  await sub.locator('[data-action="end-1-yes"]').click();
  await sub.getByText(/Subscription 2\/1 is ended/).waitFor({ timeout: 90_000 });
  check(/ended: cancelled/.test(await row()), `ended: ${(await row()).slice(0, 60)}`);
  check((await sub.locator('[data-action="end-1"]').count()) === 0, 'an ended subscription has no button');

  // The biller charges nothing more.
  await page.bringToFront();
  await page.waitForTimeout(6000);
  await button('Run the biller once').click();
  await page.getByText('The biller ran').first().waitFor({ timeout: 90_000 });
  await page.waitForTimeout(8000);
  const rows = await text(page.locator('.billing-rows'));
  check(/2\/1 ended: cancelled/.test(rows), `the merchant sees it ended: ${rows}`);
  await sub.bringToFront();
  await sub.waitForTimeout(6000);
  check(
    /CHARGED IN ALL 3 XLM/i.test(await row()) && /HOLDS, XLM 3 XLM/i.test(await account()),
    'nothing was charged after the end',
  );

  // The subscribe page for the same plan now offers a new subscription again.
  await sub.goto(`${url}${link}`);
  await sub.locator('[data-action="use-sandbox"]').click();
  await go.waitFor({ timeout: 60_000 });
  check(
    /It takes 1 signature: sign the limit\./.test(await text(asks)),
    'after the end the plan can be subscribed to anew, with one signature: the account holds the price',
  );

  // A wallet that owns nothing here cannot change the account.
  // (The page is about account 1, the merchant's; the customer key does not own it.)
  await sub.goto(`${url}#/account/${depositAddress(contractId, 1n)}`);
  await sub.locator('[data-action="use-sandbox"]').click();
  await sub.getByText(/not to the connected address/).waitFor({ timeout: 30_000 });
  check(
    (await sub.locator('[data-action="account-withdraw"]').count()) === 0,
    'an address that is not the owner gets no buttons',
  );

  // Links that do not work say so.
  const merchantW = depositAddress(contractId, 1n);
  const cases = [
    [`#/subscribe/garbage?price=3&every=60`, /does not work/, /starts with W/],
    [`#/subscribe/${merchantW}?price=0&every=60`, /does not work/, /not more than zero/],
    [`#/subscribe/${merchantW}?price=abc&every=60`, /does not work/, /does not say a price/],
    [`#/subscribe/${merchantW}?price=3`, /does not work/, /how often/],
    [`#/subscribe/${merchantW}?price=3&every=60&token=XYZ`, /does not work/, /not a token contract/],
    [`#/subscribe/${merchantW}?price=3&every=60&price=0.01`, /does not work/, /"price" more than once/],
    [`#/subscribe/${merchantW}?price=3&every=60&every=1`, /does not work/, /"every" more than once/],
    [
      `#/subscribe/${depositAddress(contractId, invoiceId(1n, 1n))}?price=3&every=60`,
      /does not work/,
      /not the address of an account/,
    ],
    [`#/account/nothing`, /not the address of an account/, /does not parse/],
    [
      `#/account/${depositAddress(contractId, invoiceId(1n, 1n))}`,
      /not the address of an account/,
      /does not parse/,
    ],
  ];
  for (const [hash, title, reason] of cases) {
    await sub.goto('about:blank');
    await sub.goto(`${url}${hash}`);
    await sub.locator('.pub-card h1').waitFor({ timeout: 20_000 });
    const card = await text(sub.locator('.pub-card'));
    check(
      title.test(card) && reason.test(card) && (await sub.locator('.wallet-pick').count()) === 0,
      `${hash.slice(0, 28)}…${hash.slice(-22)}: ${card.slice(0, 70)}`,
    );
  }
  await sub.goto('about:blank');
  await sub.goto(`${url}#/subscribe/${depositAddress(contractId, 99n)}?price=3&every=60`);
  await sub.getByText(/does not exist in this contract/).waitFor({ timeout: 30_000 });
  check(
    (await sub.locator('.wallet-pick').count()) === 0,
    'a plan of an account that does not exist offers no wallet',
  );
  await sub.goto('about:blank');
  await sub.goto(`${url}#/account/${depositAddress(contractId, 99n)}`);
  await sub.getByText('No such account').waitFor({ timeout: 30_000 });
  check(true, 'an account that does not exist is said to be missing');
  // A wallet is offered only for this site's contract code and for a Stellar asset.
  const offered = () => sub.locator('.wallet-pick, [data-action="use-sandbox"], .wallet-choice').count();
  await sub.goto('about:blank');
  await sub.goto(`${url}#/subscribe/${merchantW}?price=3&every=60&token=${contractId}`);
  await sub.locator('[data-refused="token"]').waitFor({ timeout: 40_000 });
  check(
    (await offered()) === 0,
    `a plan in a token that is not a Stellar asset offers no wallet: ${(await text(sub.locator('[data-refused="token"]'))).slice(0, 70)}`,
  );
  const foreign = depositAddress(nativeToken(TESTNET), 1n);
  await sub.goto('about:blank');
  await sub.goto(`${url}#/subscribe/${foreign}?price=3&every=60`);
  await sub.locator('[data-refused="contract"]').waitFor({ timeout: 40_000 });
  check(
    (await offered()) === 0,
    `a plan at a contract that is not Berth offers no wallet: ${(await text(sub.locator('[data-refused="contract"]'))).slice(0, 70)}`,
  );
  await sub.goto('about:blank');
  await sub.goto(`${url}#/account/${foreign}`);
  await sub.locator('[data-refused="contract"]').waitFor({ timeout: 40_000 });
  check((await offered()) === 0, 'an account address of a contract that is not Berth offers no wallet');
  await sub.goto('about:blank');
  await sub.goto(`${url}#/pay/${foreign}`);
  await sub.waitForTimeout(12_000);
  check(
    (await offered()) === 0,
    `a payment address of a contract that is not Berth offers no wallet: ${(await text(sub.locator('.pub-card').first())).slice(0, 70)}`,
  );
  // A name may hold the characters a link gives a meaning to; they stay part of the name.
  await sub.goto('about:blank');
  await sub.goto(
    `${url}#/subscribe/${merchantW}?price=3&every=86400&name=${encodeURIComponent('Tea & Coffee + more&price=0.01')}`,
  );
  await sub.getByText('What you agree to').waitFor({ timeout: 30_000 });
  const named = await text(sub.locator('.pub-card'));
  check(
    /Tea & Coffee \+ more&price=0\.01/i.test(named) && /at most 3 XLM every day/.test(named),
    `a name with & and + in it stays a name and changes no price: ${named.slice(0, 80)}`,
  );
  // A name with markup in it is shown as text.
  await sub.goto('about:blank');
  await sub.goto(
    `${url}#/subscribe/${merchantW}?price=3&every=86400&name=${encodeURIComponent('<img src=x onerror=alert(1)>')}`,
  );
  await sub.getByText('What you agree to').waitFor({ timeout: 30_000 });
  check(
    (await sub.locator('.pub-card img').count()) === 0 &&
      /every day/.test(await text(sub.locator('.pub-card'))),
    'a plan name with markup in it stays text',
  );

  // A narrow screen.
  await sub.setViewportSize({ width: 390, height: 800 });
  for (const hash of [link, manage]) {
    await sub.goto('about:blank');
    await sub.goto(`${url}${hash}`);
    await sub.locator('[data-action="use-sandbox"]').click();
    await sub.waitForTimeout(4000);
    const wide = await sub.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    check(wide <= 0, `nothing sticks out on a phone screen, ${hash.slice(0, 12)} (${wide}px)`);
    await shot(sub, `phone-${hash.slice(2, 9)}`);
  }
  check(errors.length === 0, `page errors: ${errors.length} ${errors.slice(0, 2).join(' | ')}`);
  await finish();
} catch (error) {
  await finish(error);
}
