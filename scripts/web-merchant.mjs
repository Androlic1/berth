// A merchant's way in with a wallet of their own, on the live testnet
// contract: the page "For merchants" makes a plan, gives its subscribe link
// and button, a customer with another wallet subscribes through that link,
// and the merchant bills, frees what the charge has earned and takes it
// out. Both wallets are stand-ins for the wallet extension (web-lib.mjs):
// the pages are driven as a visitor with a wallet drives them, and each
// signature is made here. About three minutes.
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  contractCodeHash,
  fixedPlanBill,
  fixedPlanRecord,
  fixedPlanTerms,
  fundWithFriendbot,
  nativeToken,
  parseDepositAddress,
  tokenBalance,
  toUnits,
} from '@berth/sdk';
import { readFileSync } from 'node:fs';
import { connectWallet, openSite, walletContext } from './web-lib.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const network = TESTNET;
const token = nativeToken(network);
const contract = /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(read('apps/web/src/reference.ts'))[1];
const planCode = /PLAN_CODE = '([0-9a-f]{64})'/.exec(read('apps/web/src/plan-code.ts'))[1];

const { url, browser, page, errors, shot, check, text, finish } = await openSite();
try {
  // ---- the way in, with no wallet --------------------------------------------
  await page.goto(url);
  await page.locator('.landing-top nav a[href="#/merchant"]').click();
  const card = page.locator('[data-merchant]');
  await card.waitFor({ timeout: 30_000 });
  check(
    (await card.locator('[data-merchant-step]').count()) === 3 &&
      /Make the plan/.test(await text(card.locator('[data-merchant-step="1"]'))) &&
      /Give customers the link/.test(await text(card.locator('[data-merchant-step="2"]'))) &&
      /Bill, and take out what is earned/.test(await text(card.locator('[data-merchant-step="3"]'))),
    'the first page links to “For merchants”, which is three numbered steps',
  );
  const cost = await text(card.locator('[data-merchant-cost]'));
  check(
    /What it costs you\..*gets the unused part of the period back.*Berth keeps 1% of each charge/.test(
      cost,
    ) &&
      /Why accept it\..*cannot overcharge/.test(cost) &&
      /No merchant uses this in production yet/.test(cost),
    'it says what the guarantee costs the merchant, why to accept it, and that nobody uses it in production yet',
  );
  const admin = card.locator('[data-berth-admin]');
  await admin.waitFor({ timeout: 60_000 }).catch(() => {});
  const adminText = (await admin.count()) ? await text(admin) : '';
  check(
    /Berth itself has an admin, G[A-Z2-7]+…[A-Z2-7]+ ?, which no plan binds/.test(adminText) &&
      /While the admin pauses Berth, nothing is charged and no money moves/.test(adminText) &&
      /A guardian key \([0-9a-f]{16}…\) is set on this deployment/.test(adminText),
    `it names Berth’s admin and the guardian key, read from the ledger: ${adminText.slice(0, 60)}…`,
  );
  check(
    await card.locator('[data-action="merchant-make"]').isDisabled(),
    'nothing can be made before a wallet is connected',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  check(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the page fits a phone 390 px wide',
  );
  await shot(page, 'merchant-start-phone');
  await page.goto(`${url}#/merchant/not-a-plan`);
  check(
    /does not name a plan/.test(await text(page.locator('[data-merchant-bad]'))),
    'a link that names no plan says so',
  );
  await page.goto(`${url}#/merchant/${contract}`);
  await page.locator('[data-merchant-bad]').waitFor({ timeout: 60_000 });
  check(
    /does not run the plan code this site was built with/.test(
      await text(page.locator('[data-merchant-bad]')),
    ) && (await page.locator('.wallet-choice').count()) === 0,
    'a contract that is not a plan is refused, and no wallet is offered for it',
  );

  // ---- step 1: the merchant's wallet makes a plan ------------------------------
  const merchant = Keypair.random();
  const customer = Keypair.random();
  await Promise.all([
    fundWithFriendbot(network, merchant.publicKey()),
    fundWithFriendbot(network, customer.publicKey()),
  ]);
  const signedBy = (key, list) => async (xdr, passphrase) => {
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    list.push(passphrase);
    tx.sign(key);
    return tx.toXDR();
  };
  const merchantSigned = [];
  const shopContext = await walletContext(browser, {
    address: merchant.publicKey(),
    passphrase: network.networkPassphrase,
    sign: signedBy(merchant, merchantSigned),
  });
  const shop = await shopContext.newPage();
  shop.on('pageerror', (error) => errors.push(String(error)));
  await shop.goto(`${url}#/merchant`);
  await connectWallet(shop);
  check(
    (await text(shop.locator('.wallet-on'))).includes(merchant.publicKey().slice(-4)),
    'the merchant connects a wallet',
  );
  await shop.locator('[data-merchant-price]').fill('1');
  await shop.getByLabel('Name of the plan').fill('Pro & more');
  await shop.locator('[data-action="merchant-make"]').click();
  await shop.locator('[data-merchant-plan]').waitFor({ timeout: 120_000 });
  const plan = /#\/merchant\/(C[A-Z2-7]{55})/.exec(shop.url())?.[1];
  check(
    Boolean(plan),
    `one signature makes the plan, and the page moves to its own link (${plan?.slice(0, 8)}…)`,
  );
  const terms = await fixedPlanTerms(network, plan);
  const berth = new Berth({ contractId: contract, network });
  check(
    (await contractCodeHash(network, plan)) === planCode &&
      terms.berth === contract &&
      terms.merchant === merchant.publicKey() &&
      terms.price === toUnits('1') &&
      terms.periodSeconds === 600 &&
      (await berth.account(terms.account))?.owner === plan,
    'on the ledger: the plan runs the known code, bills 1 XLM every 10 minutes, and owns its merchant account',
  );
  check(
    new RegExp(`Pro & more: 1 XLM every 10 minutes.*owns merchant account ${terms.account}`).test(
      await text(shop.locator('[data-merchant-plan]')),
    ),
    'the page shows the plan as the ledger has it',
  );

  // Berth keeps 1% of a charge on this deployment: the plan needs a float before it bills anyone.
  const float = shop.locator('[data-action="merchant-float"]');
  await float.waitFor({ timeout: 30_000 });
  check(
    /Put 0\.1 XLM in/.test(await text(float)) &&
      /Berth keeps 0\.01 XLM of each charge.*covers 10 subscribers.*stays yours/.test(
        await text(shop.locator('[data-merchant-float]')),
      ),
    'the page asks for the float the plan bills on, and says why and how much',
  );
  await float.click();
  await float.waitFor({ state: 'detached', timeout: 120_000 });
  check(
    (await berth.balance(terms.account, token)) === toUnits('0.1'),
    'a second signature puts 0.1 XLM of the merchant’s own into the plan’s account',
  );
  check(
    (await shop.locator('[data-merchant-step="1"] .merchant-n-done').count()) === 1,
    'step 1 is marked done',
  );

  // ---- step 2: the link and the button -------------------------------------------
  const link = await shop.locator('[data-merchant-link]').getAttribute('href');
  const target = /#\/subscribe\/(W[A-Z2-7]{68})\?(.*)$/.exec(link ?? '');
  const query = new URLSearchParams(target?.[2] ?? '');
  check(
    target !== null &&
      parseDepositAddress(target[1]).id === terms.account &&
      query.get('price') === '1' &&
      query.get('every') === '600' &&
      query.get('name') === 'Pro & more',
    'step 2 gives a subscribe link that names the plan’s account, the price, the period and the name',
  );
  await shop.locator('[data-plan-button] summary').click();
  const tag = (await text(shop.locator('[data-button-tag]'))).replace(/\s+/g, ' ');
  check(
    /^<script src="https?:\/\/[^"]+\/button\.js" data-to="W[A-Z2-7]{68}" data-price="1" data-every="600" data-name="Pro &amp; more"><\/script>$/.test(
      tag,
    ),
    'and one script tag for a subscribe button on the merchant’s own site',
  );
  check(
    /Nobody has subscribed yet/.test(await text(shop.locator('[data-merchant-none]'))),
    'step 3 says nobody has subscribed yet',
  );
  await shot(shop, 'merchant-plan');

  // ---- a customer with another wallet subscribes through the link -----------------
  const customerSigned = [];
  const customerContext = await walletContext(browser, {
    address: customer.publicKey(),
    passphrase: network.networkPassphrase,
    sign: signedBy(customer, customerSigned),
  });
  const sub = await customerContext.newPage();
  sub.on('pageerror', (error) => errors.push(String(error)));
  await sub.goto(link);
  const bound = sub.locator('[data-bound-by-plan]');
  await bound.waitFor({ timeout: 60_000 });
  check(
    /It bills 1 XLM every 10 minutes and nothing else/.test(await text(bound)),
    'the customer’s page shows, before anything is signed, that the plan binds the merchant',
  );
  const notice = sub.locator('[data-plan-notice]');
  const who = sub.locator('[data-berth-admin]');
  await who.waitFor({ timeout: 60_000 }).catch(() => {});
  check(
    /A higher price applies only .+ after it is announced/.test(await text(notice)) &&
      (await who.getAttribute('data-guardian')) === 'set' &&
      /Berth itself has an admin/.test(await text(who)),
    'it shows the notice written in the plan, and who Berth’s admin is and that a guardian key is set',
  );
  await connectWallet(sub);
  await sub.locator('[data-action="sub-open"]').click();
  await sub.getByLabel(/Amount to put in/).waitFor({ timeout: 120_000 });
  await sub.getByLabel(/Amount to put in/).fill('3');
  await sub.locator('[data-action="sub-deposit"]').click();
  await sub.getByText('3 XLM is in your account.').waitFor({ timeout: 120_000 });
  await sub.locator('[data-action="sub-agree"]').click();
  await sub.locator('[data-subscribed]').waitFor({ timeout: 120_000 });
  const [, payer, number] = /Subscription (\d+)\/(\d+) is on the ledger/.exec(
    await text(sub.locator('.sub-done')),
  );
  check(
    customerSigned.length === 3,
    `the customer subscribed with three signatures of their own wallet: ${payer}/${number}`,
  );

  // ---- step 3: the merchant bills, frees and takes out ---------------------------
  const row = shop.locator(`[data-merchant-sub="${payer}/${number}"]`);
  await row.waitFor({ timeout: 60_000 });
  check(
    /due now/.test(await text(row)) && /its account holds 3 XLM/.test(await text(row)),
    'the merchant’s page finds the new subscriber by itself and shows it due',
  );
  await shop.locator(`[data-action="merchant-bill-${payer}-${number}"]`).click();
  await shop.getByText(new RegExp(`Subscription ${payer}/${number} was billed 1 XLM`)).waitFor({
    timeout: 120_000,
  });
  const bill = await fixedPlanBill(network, plan, BigInt(payer), Number(number));
  check(
    bill.amount === toUnits('1') && (await berth.balance(BigInt(payer), token)) === toUnits('2'),
    'the wallet’s signature bills exactly the price: 1 XLM left the customer’s account',
  );
  check(
    /paid/.test(await text(row)) && /next charge from/.test(await text(row)),
    'the subscriber is shown as paid, with the time of the next charge',
  );
  check(
    /charged once/.test(await text(shop.locator('[data-merchant-record]'))) &&
      (await fixedPlanRecord(network, plan)).charges === 1,
    'the plan’s own record counts the charge',
  );
  check(
    (await shop.locator(`[data-action="merchant-bill-${payer}-${number}"]`).count()) === 0,
    'a second bill in the same period is not offered',
  );

  // A charge is earned second by second; after a while a part of it can be freed and taken out.
  const release = shop.locator('[data-action="merchant-release"]');
  await release.waitFor({ timeout: 60_000 });
  await new Promise((resolve) => setTimeout(resolve, 70_000));
  check(
    /has been earned by time/.test(await text(shop.locator('[data-merchant-income]'))),
    'the page counts what the charge has earned so far',
  );
  await release.click();
  await shop.getByText('What the charges have earned so far is freed.').waitFor({ timeout: 120_000 });
  const payout = shop.locator('[data-action="merchant-payout"]');
  const offered = /Take ([\d.]+) XLM out to my wallet/.exec(await text(payout))?.[1];
  check(
    offered !== undefined && Number(offered) > 0.05 && Number(offered) < 0.5,
    `one signature frees what was earned; ${offered} XLM can be taken out, the float stays in`,
  );
  const before = await tokenBalance(network, token, merchant.publicKey());
  await payout.click();
  await shop.getByText(/XLM left the contract for/).waitFor({ timeout: 120_000 });
  let after = await tokenBalance(network, token, merchant.publicKey());
  for (let tries = 0; tries < 6 && after <= before - toUnits('0.5'); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    after = await tokenBalance(network, token, merchant.publicKey());
  }
  // The wallet received the income and paid the network fee of the same transaction.
  check(
    after > before,
    `the income reached the merchant’s wallet: it holds ${Number(after - before) / 1e7} XLM more after the fee`,
  );
  check(
    (await berth.balance(terms.account, token)) >=
      toUnits('0.1') + bill.amount - toUnits(offered) - toUnits('0.011'),
    'what is still set aside for the customer, and the float, stayed in the plan’s account',
  );
  check(
    merchantSigned.length === 5 &&
      merchantSigned.every((passphrase) => passphrase === network.networkPassphrase),
    'the merchant signed five transactions in all, each for the test network',
  );
  await shot(shop, 'merchant-paid');
  await shop.setViewportSize({ width: 390, height: 844 });
  check(
    await shop.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the plan’s page fits a phone 390 px wide',
  );
  await shot(shop, 'merchant-paid-phone');

  // The plan's link alone brings the page back, in a browser that has never seen it.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${url}#/merchant/${plan}`);
  await page.locator(`[data-merchant-sub="${payer}/${number}"]`).waitFor({ timeout: 60_000 });
  check(
    await page.locator('[data-action="merchant-payout"]').isDisabled(),
    'opened with no wallet, the plan’s page shows its subscribers and lets nothing be taken out',
  );
  check(errors.length === 0, `no errors on the page${errors.length ? `: ${errors[0]}` : ''}`);
  await finish();
} catch (error) {
  await finish(error);
}
