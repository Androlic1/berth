// Drives the demo shop page (#/shop) on testnet: orders in XLM and in the
// test USDC, paid from the demo wallet through the order's drop address and
// from the public payment page, the download, the receipt, a double click,
// a reload, the audit of the shop's contract and a phone screen.
// Setup is in web-lib.mjs. About five minutes.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSite } from './web-lib.mjs';

const { url, context, page, errors, watch, shot, check, text, finish } = await openSite({
  acceptDownloads: true,
});
const wallet = async () => {
  const shown = await text(page.locator('.shop-wallet .mono'));
  const m = shown.match(/([\d,.]+) XLM · ([\d,.]+) USDC/);
  return m ? { xlm: Number(m[1].replace(/,/g, '')), usdc: Number(m[2].replace(/,/g, '')), shown } : { shown };
};
const card = () => page.locator('.shop-order');
const waitPaid = async (seconds = 90) => {
  await card()
    .locator('[data-action="shop-download"]')
    .waitFor({ timeout: seconds * 1000 });
};
const waitWallet = async (test, seconds = 30) => {
  for (let i = 0; i < seconds; i += 1) {
    const w = await wallet();
    if (w.xlm !== undefined && test(w)) return w;
    await page.waitForTimeout(1000);
  }
  return wallet();
};
try {
  await page.goto(`${url}#/shop`);
  await page.locator('[data-action="shop-open"]').click();
  await page.locator('.shop-product').first().waitFor({ timeout: 180_000 });
  check((await page.locator('.shop-product').count()) === 3, 'the shop opens with three products');
  const start = await waitWallet((w) => w.xlm > 0);
  check(start.usdc === 1000 && start.xlm > 9990, `the demo wallet: ${start.shown}`);

  // 1. An order in XLM, paid from the demo wallet through the drop address.
  await page.locator('[data-action="buy-tide"]').click();
  await card().waitFor({ timeout: 60_000 });
  await card().getByText('waiting for payment').waitFor({ timeout: 30_000 });
  check(
    /Order #1-1 · Tide chart/i.test(await text(card())),
    `the order: ${(await text(card())).slice(0, 80)}`,
  );
  await shot(page, 'shop-order');
  await page.locator('[data-action="shop-pay"]').click();
  await waitPaid();
  check(/paid in full/.test(await text(card())), 'paid in full after one click');
  const after1 = await waitWallet((w) => w.xlm < start.xlm - 1.9);
  check(
    start.xlm - after1.xlm >= 2 && start.xlm - after1.xlm < 3,
    `the wallet paid 2 XLM and fees (the first payment also makes the order’s drop address): ${after1.shown}`,
  );
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-action="shop-download"]').click(),
  ]);
  const file = join(mkdtempSync(join(tmpdir(), 'berth-shop-')), 'downloaded.svg');
  await download.saveAs(file);
  const svg = readFileSync(file, 'utf8');
  check(
    download.suggestedFilename() === 'tide-1-1.svg' && svg.startsWith('<svg') && svg.includes('order 1-1'),
    `the download: ${download.suggestedFilename()}, ${svg.length} bytes`,
  );
  const receipt = await card()
    .getByRole('link', { name: /Receipt/ })
    .getAttribute('href');
  check(/^#\/pay\/W[A-Z2-7]+$/.test(receipt ?? ''), `the receipt link: ${receipt?.slice(0, 20)}…`);
  const tx = await card()
    .getByRole('link', { name: /The payment on the ledger/ })
    .getAttribute('href');
  check(
    /stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/.test(tx ?? ''),
    'a link to the payment on the ledger',
  );
  const receiptPage = watch(await context.newPage());
  await receiptPage.goto(`${url}${receipt}`);
  await receiptPage
    .getByText(/paid in full|Paid/i)
    .first()
    .waitFor({ timeout: 60_000 });
  check(true, 'the receipt page reads the order as paid from the ledger');
  await receiptPage.close();

  // 2. An order in the test USDC.
  await page.locator('[data-action="buy-knots"]').click();
  await card().getByText('Order #1-2').waitFor({ timeout: 60_000 });
  await card().getByText('waiting for payment').waitFor({ timeout: 30_000 });
  await page.locator('[data-action="shop-pay"]').click();
  await waitPaid();
  const after2 = await waitWallet((w) => w.usdc === 995);
  check(after2.usdc === 995, `the wallet paid 5 USDC: ${after2.shown}`);

  // 3. An order paid from outside the shop page, to its W address; the page notices by itself.
  await page.locator('[data-action="buy-lights"]').click();
  await card().getByText('Order #1-3').waitFor({ timeout: 60_000 });
  await card().getByText('waiting for payment').waitFor({ timeout: 30_000 });
  const payLink = await card()
    .getByRole('link', { name: /your own wallet/ })
    .getAttribute('href');
  const payPage = watch(await context.newPage());
  await payPage.goto(`${url}${payLink}`);
  const sandboxPay = payPage.getByRole('button', { name: /sandbox customer wallet/i }).first();
  await sandboxPay.waitFor({ timeout: 60_000 });
  await sandboxPay.click();
  await waitPaid(120);
  check(
    /paid in full/.test(await text(card())),
    'an order paid on the public pay page shows as paid in the shop',
  );
  await payPage.close();

  // 4. Two quick clicks pay once.
  const before4 = await waitWallet((w) => w.xlm !== undefined);
  await page.locator('[data-action="buy-tide"]').click();
  await card().getByText('Order #1-4').waitFor({ timeout: 60_000 });
  await card().getByText('waiting for payment').waitFor({ timeout: 30_000 });
  await page.locator('[data-action="shop-pay"]').dblclick();
  await waitPaid();
  await page.waitForTimeout(12_000);
  const after4 = await waitWallet((w) => w.xlm < before4.xlm - 1.9);
  check(
    before4.xlm - after4.xlm >= 2 && before4.xlm - after4.xlm < 2.5,
    `two quick clicks paid once: ${before4.shown} → ${after4.shown}`,
  );

  // 5. The list of orders, and a reload.
  const list = await text(page.locator('.shop-orders'));
  check(
    (list.match(/paid/g) ?? []).length === 4 && /#1-1/.test(list) && /#1-4/.test(list),
    `four orders, all paid: ${list.slice(0, 120)}`,
  );
  await page.reload();
  await page.locator('.shop-orders').waitFor({ timeout: 60_000 });
  await waitPaid(60);
  const again = await text(page.locator('.shop-orders'));
  for (let i = 0; i < 30 && (again.match(/reading/g) ?? []).length > 0; i += 1)
    await page.waitForTimeout(1000);
  check(
    ((await text(page.locator('.shop-orders'))).match(/paid/g) ?? []).length === 4,
    'after a reload the orders are still there, paid',
  );
  // An older order can be opened again and downloaded.
  await page.locator('.shop-orders .row').last().click();
  await card().getByText('Order #1-1').waitFor({ timeout: 10_000 });
  check(
    await page.locator('[data-action="shop-download"]').isVisible(),
    'an older order opens again with its download',
  );
  await shot(page, 'shop-paid');

  // 6. The books of the shop, and the sandbox behind it.
  await page.getByRole('link', { name: /Check the shop’s books/ }).click();
  await page
    .getByText(/nothing contradicts the ledger|The books match|matches the ledger/i)
    .first()
    .waitFor({ timeout: 120_000 });
  check(true, 'the public audit of the shop’s contract passes');
  await page.goto(`${url}#/shop`);
  await page.getByRole('link', { name: 'Open the sandbox' }).click();
  await page.getByRole('button', { name: 'Create invoice' }).waitFor({ timeout: 60_000 });
  await page.getByText('#1-4').first().waitFor({ timeout: 60_000 });
  check(true, 'the sandbox shows the shop’s invoices');
  await page.getByRole('link', { name: /Demo shop/ }).click();
  await page.locator('.shop-product').first().waitFor({ timeout: 30_000 });
  check(true, 'and its header leads back to the shop');

  // 7. A narrow screen.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(500);
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check(wide <= 0, `nothing sticks out on a phone screen (${wide}px)`);
  await shot(page, 'shop-phone');
  check(errors.length === 0, `page errors: ${errors.length} ${errors.slice(0, 2).join(' | ')}`);
  await finish();
} catch (error) {
  await finish(error);
}
