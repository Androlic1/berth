// Drives the browser demo through the whole flow on testnet and fails if any
// step does not show the expected result. It needs Playwright, which is not
// a dependency of this repository:
//
//   npm install --no-save playwright && npx playwright install chromium
//   npm run web:build
//   npm run web:e2e
//
// Takes about seven minutes, most of it waiting for ledgers to close.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const PORT = 4173;
const url = process.env.BERTH_WEB_URL ?? `http://localhost:${PORT}/`;

let server;
if (!process.env.BERTH_WEB_URL) {
  // Started as a node process of its own, so that stopping it stops the server.
  const vite = new URL('../node_modules/vite/bin/vite.js', import.meta.url).pathname;
  server = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: new URL('../apps/web', import.meta.url),
    stdio: 'ignore',
  });
  await new Promise((resolve) => setTimeout(resolve, 3000));
}

const proxy = process.env.HTTPS_PROXY
  ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' }
  : undefined;
const browser = await chromium.launch({ proxy });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
page.on('pageerror', (error) => errors.push(String(error)));

const started = Date.now();
const step = (text) => console.log(`${Math.round((Date.now() - started) / 1000)}s`.padStart(5), text);
const button = (name, options = {}) => page.getByRole('button', { name, ...options });
const tab = (name) =>
  page
    .getByRole('navigation')
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
const seen = (text, timeout = 120_000) => page.getByText(text).first().waitFor({ timeout });

try {
  await page.goto(url);
  await button('Start the sandbox').click();
  await button('Create invoice').waitFor({ timeout: 180_000 });
  step('sandbox deployed its own contract');

  await button('Create invoice').click();
  await button(/^Pay 12.5 XLM/).waitFor({ timeout: 60_000 });
  await button('Pay half').click();
  await seen('part paid');
  step('half of the invoice paid and credited');
  await button(/^Pay 6.25 XLM/).click();
  await seen('paid in full');
  step('invoice settled');
  await button('Send 2 XLM anyway').click();
  await button('Refund it').waitFor({ timeout: 120_000 });
  await button('Refund it').click();
  await button('Refund it').waitFor({ state: 'detached', timeout: 120_000 });
  step('late payment held apart and refunded');

  await tab('Accounts');
  await page.locator('.account').nth(1).locator('.income summary').click();
  await page.locator('.account').nth(1).getByRole('button', { name: 'Set rule' }).click();
  await seen('Rule set');
  await seen('goes to account 3');
  step('account 1 now passes 20% of its income to the partner');

  await tab('Checkout');
  await page.getByRole('checkbox').first().check();
  await button('Create invoice').click();
  await button(/^Pay 12.5 XLM/).waitFor({ timeout: 60_000 });
  const payLink = await page.locator('.open-page').getAttribute('href');
  await button('Overpay by 1 XLM').click();
  await seen('paid in full');
  await seen('did not ask for went back to its sender');
  await seen('share of income');
  step('exact invoice settled, the extra went back, the partner got a share');

  const customerPage = await context.newPage();
  customerPage.on('pageerror', (error) => errors.push(String(error)));
  await customerPage.goto(new URL(payLink, url).href);
  await customerPage.getByText('paid in full').waitFor({ timeout: 120_000 });
  await customerPage.getByText('sent back to the payer').waitFor({ timeout: 120_000 });
  step('the public payment page shows the receipt and the returned extra');

  await button('Create invoice').click();
  await button(/^Pay 12.5 XLM/).waitFor({ timeout: 60_000 });
  await customerPage.goto(new URL(await page.locator('.open-page').getAttribute('href'), url).href);
  await customerPage.reload();
  await customerPage.getByRole('button', { name: 'Pay from the sandbox customer wallet' }).click();
  // From the moment the payment is sent until the page shows it, the pay
  // button must never be clickable again, or a payer could pay twice.
  const payAgain = customerPage.getByRole('button', { name: 'Pay from the sandbox customer wallet' });
  let sent = false;
  for (const until = Date.now() + 180_000; Date.now() < until;) {
    if (await customerPage.getByText('paid in full').count()) break;
    sent ||= (await customerPage.getByText('Payment sent').count()) > 0;
    if (sent && (await payAgain.count()) && (await payAgain.isEnabled())) {
      throw new Error('the pay button unlocked before the payment showed as paid');
    }
    await customerPage.waitForTimeout(250);
  }
  await customerPage.getByText('paid in full').waitFor({ timeout: 10_000 });
  await customerPage.getByText('credited exactly as paid').waitFor({ timeout: 60_000 });
  step('an invoice paid from its public page settles there without a reload, the button locked meanwhile');

  await customerPage.goto(
    new URL(
      `#/audit/${await page.evaluate(() => JSON.parse(localStorage.getItem('berth.sandbox.v3')).contractId)}`,
      url,
    ).href,
  );
  await customerPage.reload();
  await customerPage.getByText('Nothing contradicts the ledger').waitFor({ timeout: 120_000 });
  await customerPage.close();
  step('the public audit page finds nothing wrong');

  await tab('Subscriptions');
  await button(/^Put 20 XLM/).click();
  await seen('Deposited and credited at once');
  await button('Subscribe to the merchant').click();
  await seen('Subscribed');
  await button('Charge', { exact: true }).click();
  await seen('Charged');
  await button(/^Try to take/).click();
  await seen('more than the subscriber allowed');
  await button('Cancel as the customer').click();
  await seen('Subscription ended');
  step('subscription: charged inside the limit, refused above it, cancelled');

  await tab('Attesters');
  await button('2 of 2').click();
  await seen('2 of 2 attesters must now agree');
  await page.locator('.switch input').nth(1).click();
  await page.getByRole('combobox').selectOption('6');
  await seen('Challenge window changed');
  await tab('Accounts');
  await button('Customer sends to the address').nth(1).click();
  await seen('waiting for attesters');
  step('with one of two attesters off, a deposit waits');

  await tab('Attesters');
  await button('Send the false report').click();
  await seen('recorded one approval of the 2 it needs and credited nothing');
  step('a lying attester credits nothing');

  await page.locator('.switch input').nth(1).click();
  await seen('in challenge window');
  const creditedBefore = await page.getByText('credited as paid').count();
  await button('Reject').click();
  await seen('rejected by operator');
  await button('Reinstate').click();
  await seen('Reinstated, attesters will report it again');
  await page.getByText('credited as paid').nth(creditedBefore).waitFor({ timeout: 240_000 });
  step('pending credit rejected, reinstated and credited after the window');

  await tab('Settings');
  await button('Pause the contract').click();
  await button('Resume the contract').waitFor({ timeout: 60_000 });
  await tab('Accounts');
  await page.locator('.account').nth(1).getByRole('button', { name: 'Deposit through the contract' }).click();
  await seen('The contract is paused');
  await tab('Settings');
  await button('Resume the contract').click();
  await button('Pause the contract').waitFor({ timeout: 60_000 });
  step('pause blocks balance changes, resume lifts it');

  await tab('Books');
  await page.waitForTimeout(7000);
  const verdict = await page.locator('.panel-head .chip').first().innerText();
  if (verdict !== 'nothing contradicts the ledger') throw new Error(`audit says: ${verdict}`);
  step('audit: nothing contradicts the ledger');
  if (errors.length > 0) throw new Error(`the page logged errors:\n${errors.join('\n')}`);
  console.log('PASSED');
} catch (error) {
  console.error('FAILED', error);
  process.exitCode = 1;
} finally {
  await browser.close();
  server?.kill();
}
