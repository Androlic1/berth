// Drives the subscribe button a merchant embeds: the tag the sandbox gives
// for its plan, the sample shop page that carries it, the button it becomes
// and the subscribe page behind it, on which the sandbox's customer key
// signs in place of a wallet. Then what a broken tag and a hostile plan name
// turn into. Setup is in web-lib.mjs. About two minutes.
import { openSite, openTry } from './web-lib.mjs';

const { url, context, page, errors, watch, shot, check, text, finish } = await openSite();
const button = (name) => page.getByRole('button', { name });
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
  const box = page.locator('[data-plan-button]');
  await box.locator('summary').click();
  const tag = await text(box.locator('[data-button-tag]'));
  check(
    /^<script src="https?:\/\/[^"]+\/button\.js"\s+data-to="W[A-Z2-7]{68}"\s+data-price="3"\s+data-every="\d+"\s+data-name="Sandbox plan"><\/script>$/.test(
      tag.replace(/\s+/g, ' '),
    ),
    `the tag for the sandbox's plan: ${tag.replace(/\s+/g, ' ').slice(0, 90)}…`,
  );
  const merchant = tag.match(/data-to="(W[A-Z2-7]{68})"/)?.[1];
  const every = tag.match(/data-every="(\d+)"/)?.[1];

  const [sample] = await Promise.all([
    context.waitForEvent('page'),
    box.locator('[data-action="button-demo"]').click(),
  ]);
  watch(sample);
  await sample.locator('a.berth-button').waitFor({ timeout: 30_000 });
  // Loaded once more with every request counted from the start: the page and the script are the only two.
  const requests = [];
  sample.on('request', (request) => requests.push(request.url()));
  await sample.reload();
  await sample.locator('a.berth-button').waitFor({ timeout: 30_000 });
  const label = await text(sample.locator('a.berth-button'));
  check(/^Subscribe · 3 XLM every /.test(label), `on the sample shop page the tag is a button: ${label}`);
  check(
    (await text(sample.locator('#tag'))).includes(`data-to="${merchant}"`),
    'the sample page shows the tag it carries',
  );
  await shot(sample, 'button-sample');

  const [subscribe] = await Promise.all([
    context.waitForEvent('page'),
    sample.locator('a.berth-button').click(),
  ]);
  watch(subscribe);
  check(
    subscribe.url().startsWith(`${url}#/subscribe/${merchant}?price=3&every=${every}`),
    'the button opens the subscribe page of this site for that merchant and plan',
  );
  await subscribe.getByText('What you agree to').waitFor({ timeout: 60_000 });
  const head = await text(subscribe.locator('.pub-card'));
  check(
    /Sandbox plan/i.test(head) && /at most 3 XLM every/.test(head),
    `the subscribe page shows the plan: ${head.slice(0, 80)}`,
  );
  check(
    requests.length === 2 && requests.every((asked) => /\/button(-demo\.html\?[^/]*|\.js)$/.test(asked)),
    `the page with the button asked for itself and the script and nothing else: ${requests.length} requests`,
  );

  // The whole way through, with the sandbox's customer key in place of a wallet.
  await subscribe.locator('[data-action="use-sandbox"]').click();
  await subscribe.locator('.sub-steps').waitFor({ timeout: 60_000 });
  await subscribe.locator('[data-action="sub-deposit"]').click();
  await subscribe.getByText('3 XLM is in your account.').waitFor({ timeout: 90_000 });
  await subscribe.locator('[data-action="sub-agree"]').click();
  const done = await subscribe
    .locator('[data-subscribed]')
    .waitFor({ timeout: 90_000 })
    .then(
      () => true,
      () => false,
    );
  check(done, 'a visitor who came through the button is subscribed');
  await page.bringToFront();
  const rows = page.locator('.billing-rows li');
  await rows
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  check((await rows.count()) === 1, 'and the merchant’s page lists the new subscriber');

  // A tag that names no address says so where the merchant will see it.
  await sample.goto(`${url}button-demo.html?to=nobody&price=3&every=60`);
  await sample.locator('.berth-button').waitFor({ timeout: 30_000 });
  check(
    /^Berth button: data-to must be a deposit address/.test(await text(sample.locator('.berth-button'))) &&
      (await sample.locator('a.berth-button').count()) === 0,
    'a tag without an address becomes a note, not a button',
  );
  await sample.goto(`${url}button-demo.html?to=${merchant}&price=-1&every=60`);
  await sample.locator('.berth-button').waitFor({ timeout: 30_000 });
  check(
    /data-price must be an amount above zero/.test(await text(sample.locator('.berth-button'))),
    'nor one with a price below zero',
  );

  // A plan name is text wherever it is shown.
  const hostile = '<img src=x onerror="window.pwned=1">"><script>window.pwned=1</script>';
  await sample.goto(
    `${url}button-demo.html?to=${merchant}&price=3&every=60&name=${encodeURIComponent(hostile)}`,
  );
  await sample.locator('a.berth-button').waitFor({ timeout: 30_000 });
  await sample.waitForTimeout(1500);
  check(
    (await sample.evaluate(() => window.pwned)) === undefined && (await sample.locator('img').count()) === 0,
    'a plan name made of markup stays text on the sample page',
  );
  const [named] = await Promise.all([context.waitForEvent('page'), sample.locator('a.berth-button').click()]);
  watch(named);
  await named.getByText('What you agree to').waitFor({ timeout: 60_000 });
  check(
    (await named.evaluate(() => window.pwned)) === undefined &&
      (await named.locator('img[src="x"]').count()) === 0,
    'and on the subscribe page',
  );
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  await finish();
} catch (error) {
  console.error(error);
  await finish(error);
}
