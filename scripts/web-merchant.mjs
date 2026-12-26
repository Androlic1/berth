// A merchant's way in with a wallet of their own, on the live testnet
// contract: the page "For merchants" makes a plan, gives its subscribe link
// and button, two customers with wallets of their own subscribe through
// that link, one paying into an account and one paying from the wallet
// through the purse, and the merchant bills both with one button, frees
// what the charges have earned and takes it out. In the next period the
// second customer's budget, then its stop switch, then an allowance set to
// zero refuse the bill, each by its name, and a new allowance lets it
// through. The wallets are stand-ins for the wallet extension
// (web-lib.mjs): the pages are driven as a visitor with a wallet drives
// them, and each signature is made here. About fifteen minutes, ten of
// them waiting for the plan's second period.
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  approvePurse,
  contractCodeHash,
  fixedPlanBill,
  fixedPlanDue,
  fixedPlanRecord,
  fixedPlanTerms,
  fundWithFriendbot,
  nativeToken,
  parseDepositAddress,
  purseAllowance,
  purseWalletOf,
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
const purse = /REFERENCE_PURSE = '(C[A-Z2-7]{55})'/.exec(read('apps/web/src/reference.ts'))[1];
const daily = {
  plan: /plan: '(C[A-Z2-7]{55})'/.exec(read('apps/web/src/daily-plan.ts'))[1],
  runs: /runs: '([^']+)'/.exec(read('apps/web/src/daily-plan.ts'))[1],
};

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
  const job = card.locator('[data-merchant-daily]');
  check(
    /A standing plan of 0\.5 XLM a day is billed this way every day by a public job: its runs/.test(
      await text(job),
    ) &&
      (await job.locator('a').first().getAttribute('href')) === `#/merchant/${daily.plan}` &&
      (await job.locator('a').last().getAttribute('href')) === daily.runs &&
      /\/actions\/workflows\/daily-bill\.yml$/.test(daily.runs),
    'one line says a standing plan is billed every day by a public job, and links to the plan and to the job’s runs',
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
  const walleted = Keypair.random();
  await Promise.all([merchant, customer, walleted].map((key) => fundWithFriendbot(network, key.publicKey())));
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

  // ---- a second customer subscribes through the same link and pays from the wallet ----
  const walletedSigned = [];
  const walletedContext = await walletContext(browser, {
    address: walleted.publicKey(),
    passphrase: network.networkPassphrase,
    sign: signedBy(walleted, walletedSigned),
  });
  const sub2 = await walletedContext.newPage();
  sub2.on('pageerror', (error) => errors.push(String(error)));
  await sub2.goto(link);
  await sub2.locator('[data-bound-by-plan]').waitFor({ timeout: 60_000 });
  await connectWallet(sub2);
  await sub2.locator('[data-action="sub-open"]').click();
  const choose = sub2.locator('[data-action="sub-from-wallet"]');
  await choose.waitFor({ timeout: 120_000 });
  check(
    /Or pay from your wallet at each charge, with nothing paid in/.test(await text(choose)),
    'with an account open, the subscribe page offers to pay from the wallet at each charge',
  );
  await choose.click();
  const fromWalletStep = sub2.locator('[data-sub-from="wallet"]');
  check(
    /Nothing is paid in ahead.*never above the limit you sign/.test(await text(fromWalletStep)) &&
      /an allowance on the token of 100 XLM, 100 charges, good for 90 days/.test(await text(fromWalletStep)),
    'it says what that means: nothing paid in, the limit holds, and an allowance of 100 charges for 90 days',
  );
  await sub2.locator('[data-action="sub-enroll"]').click();
  await sub2.locator('[data-action="sub-allow"]').waitFor({ timeout: 120_000 });
  await sub2.locator('[data-action="sub-allow"]').click();
  await sub2.locator('[data-action="sub-agree"]').waitFor({ timeout: 120_000 });
  await sub2.locator('[data-action="sub-agree"]').click();
  await sub2.locator('[data-subscribed]').waitFor({ timeout: 120_000 });
  const [, payer2, number2] = /Subscription (\d+)\/(\d+) is on the ledger/.exec(
    await text(sub2.locator('.sub-done')),
  );
  check(
    walletedSigned.length === 4 &&
      /The merchant’s next bill takes this period’s 1 XLM from your wallet/.test(
        await text(sub2.locator('.sub-done')),
      ),
    `the second customer subscribed with four signatures and paid nothing in: ${payer2}/${number2}`,
  );
  check(
    (await berth.balance(BigInt(payer2), token)) === 0n &&
      (await purseWalletOf(network, purse, BigInt(payer2))) === walleted.publicKey() &&
      (await purseAllowance(network, { token, wallet: walleted.publicKey(), purse })) === toUnits('100'),
    'on the ledger: its account holds nothing, the purse names its wallet, and the wallet allows the purse 100 XLM',
  );

  // ---- step 3: the merchant bills both with one button, frees and takes out -------
  const row = shop.locator(`[data-merchant-sub="${payer}/${number}"]`);
  const row2 = shop.locator(`[data-merchant-sub="${payer2}/${number2}"]`);
  await row.waitFor({ timeout: 60_000 });
  await row2.waitFor({ timeout: 60_000 });
  check(
    /due now/.test(await text(row)) &&
      /pays from its account, which holds 3 XLM/.test(await text(row)) &&
      (await row.getAttribute('data-merchant-pays')) === 'account',
    'the merchant’s page finds the first subscriber by itself: due, paying from its account',
  );
  check(
    /due now/.test(await text(row2)) &&
      /pays from its wallet, at the moment of the bill/.test(await text(row2)) &&
      (await row2.getAttribute('data-merchant-pays')) === 'wallet',
    'and the second: due, paying from its wallet',
  );
  const billAll = shop.locator('[data-action="merchant-bill"]');
  check(
    (await billAll.count()) === 1 &&
      (await text(billAll)) === 'Bill what is due' &&
      (await shop.locator('[data-action^="merchant-bill-"]').count()) === 0 &&
      /2 subscribers, 1 XLM each, one transaction for each/.test(
        await text(shop.locator('[data-merchant-bill]')),
      ),
    'there is one button for both kinds, “Bill what is due”, and none per subscriber',
  );
  const inWallet = () => tokenBalance(network, token, walleted.publicKey());
  let walletBefore = await inWallet();
  const signedBefore = merchantSigned.length;
  await billAll.click();
  const said = shop.locator('[data-merchant-note]');
  await shop
    .getByText(/Billed 2 subscriptions 1 XLM each: 1 from the account, 1 from the wallet/)
    .waitFor({ timeout: 180_000 });
  const bill = await fixedPlanBill(network, plan, BigInt(payer), Number(number));
  check(
    bill.amount === toUnits('1') && (await berth.balance(BigInt(payer), token)) === toUnits('2'),
    'the first is billed exactly the price from its account: 1 XLM left it',
  );
  const bill2 = await fixedPlanBill(network, plan, BigInt(payer2), Number(number2));
  check(
    bill2.amount === toUnits('1') &&
      walletBefore - (await inWallet()) === toUnits('1') &&
      (await berth.balance(BigInt(payer2), token)) === 0n,
    'the second is billed from its wallet through the purse: exactly 1 XLM left the wallet, which signed nothing and paid no fee',
  );
  check(
    merchantSigned.length === signedBefore + 2 && walletedSigned.length === 4,
    'the merchant’s wallet signed one transaction for each bill, the subscriber’s none',
  );
  check(
    (await row.locator('[data-merchant-result="account"]').count()) === 1 &&
      /Billed 1 XLM from the account/.test(await text(row)) &&
      (await row.locator('a[href*="/tx/"]').count()) === 1 &&
      (await row2.locator('[data-merchant-result="wallet"]').count()) === 1 &&
      /Billed 1 XLM from the wallet/.test(await text(row2)) &&
      (await row2.locator('a[href*="/tx/"]').count()) === 1,
    'each subscriber’s row says how it was paid, from the account or from the wallet, with its transaction',
  );
  check(
    /paid/.test(await text(row)) &&
      /next charge from .*from its account/.test(await text(row)) &&
      /next charge from .*from its wallet/.test(await text(row2)),
    'both are shown as paid, with the time of the next charge and where it will come from',
  );
  check(
    /charged 2 times/.test(await text(shop.locator('[data-merchant-record]'))) &&
      (await fixedPlanRecord(network, plan)).charges === 2,
    'the plan’s own record counts both charges',
  );
  check((await billAll.count()) === 0, 'a second bill in the same period is not offered');
  await shot(shop, 'merchant-billed');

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
    offered !== undefined && Number(offered) > 0.05 && Number(offered) < 1,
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
      toUnits('0.1') + bill.amount + bill2.amount - toUnits(offered) - toUnits('0.021'),
    'what is still set aside for the customers, and the float, stayed in the plan’s account',
  );
  check(
    merchantSigned.length === 6 &&
      merchantSigned.every((passphrase) => passphrase === network.networkPassphrase),
    'the merchant signed six transactions in all, each for the test network',
  );
  await shot(shop, 'merchant-paid');
  await shop.setViewportSize({ width: 390, height: 844 });
  check(
    await shop.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the plan’s page fits a phone 390 px wide',
  );
  await shot(shop, 'merchant-paid-phone');

  // ---- the next period: the subscriber's wallet refuses, by name ---------------------
  await shop.setViewportSize({ width: 1280, height: 900 });
  // The second customer sets a budget below the price, on the page of their subscriptions.
  const purseOf = await walletedContext.newPage();
  purseOf.on('pageerror', (error) => errors.push(String(error)));
  await purseOf.goto(`${url}#/mine`);
  await purseOf.locator('[data-action="mine-connect"]').click();
  await connectWallet(purseOf);
  const mine = purseOf.locator('[data-mine]');
  await mine.locator('[data-mine-limit]').waitFor({ timeout: 120_000 });
  check(
    /paid from your wallet/.test(await text(mine.locator(`[data-mine-sub="${payer2}/${number2}"]`))),
    'the second customer’s page of subscriptions lists it as paid from the wallet',
  );
  await mine.locator('[data-mine-limit]').fill('0.5');
  await purseOf.locator('[data-action="mine-budget"]').click();
  await mine.locator('[data-mine-budget="XLM"]').waitFor({ timeout: 120_000 });
  check(
    /of 0\.5 XLM used in this day/.test(await text(mine.locator('[data-mine-budget="XLM"]'))),
    'it sets a budget of 0.5 XLM a day for the wallet, below the plan’s price',
  );

  for (;;) {
    const now = Number(await berth.ledgerTime());
    const next = Math.max(
      await fixedPlanDue(network, plan, BigInt(payer), Number(number)),
      await fixedPlanDue(network, plan, BigInt(payer2), Number(number2)),
    );
    if (now > next) break;
    console.log(`      waiting ${next - now + 1} s for the plan’s next period`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(next - now + 1, 60) * 1000));
  }
  const refusedRow = (name) =>
    shop.locator(`[data-merchant-sub="${payer2}/${number2}"]`).filter({ hasText: name });
  await refusedRow('OverBudget').waitFor({ timeout: 90_000 });
  check(
    /refused by its wallet/.test(await text(row2)) &&
      /OverBudget: the charge is above what the budget of the subscriber’s wallet leaves/.test(
        await text(row2),
      ),
    'when the next bill falls due the page says, before anything is pressed, that the wallet’s budget refuses it: OverBudget',
  );
  await billAll.waitFor({ timeout: 60_000 });
  walletBefore = await inWallet();
  let signedThen = merchantSigned.length;
  await billAll.click();
  await shop
    .getByText(/Billed 1 subscription 1 XLM: 1 from the account, 0 from the wallet/)
    .waitFor({ timeout: 180_000 });
  check(
    /1 subscription refused by the subscriber’s wallet \(OverBudget\); nothing left the wallet/.test(
      await text(said),
    ) &&
      (await row2.locator('[data-merchant-result="refused"]').count()) === 1 &&
      /Not billed\. The subscriber’s wallet refused it, OverBudget/.test(await text(row2)),
    'the same button bills the one that pays from its account and reports the other as refused, by name',
  );
  check(
    (await fixedPlanBill(network, plan, BigInt(payer2), Number(number2))).at === bill2.at &&
      (await inWallet()) === walletBefore &&
      (await berth.balance(BigInt(payer), token)) === toUnits('1') &&
      merchantSigned.length === signedThen + 1,
    'on the ledger: the first was billed again, nothing left the second’s wallet, and the refused bill asked the merchant for no signature',
  );

  // Stop all refuses it too.
  await purseOf.locator('[data-action="mine-stop"]').click();
  await mine.locator('[data-mine-stopped]').waitFor({ timeout: 120_000 });
  await refusedRow('Stopped: the subscriber has stopped everything paid from the wallet').waitFor({
    timeout: 90_000,
  });
  signedThen = merchantSigned.length;
  // The customer's own wallet paid the fee of its Stop all; what it holds is read again after it.
  walletBefore = await inWallet();
  await billAll.click();
  await shop.getByText(/Nothing was billed\./).waitFor({ timeout: 120_000 });
  check(
    /Nothing was billed\. 1 subscription refused by the subscriber’s wallet \(Stopped\); nothing left the wallet/.test(
      await text(said),
    ) &&
      /The subscriber’s wallet refused it, Stopped/.test(await text(row2)) &&
      (await inWallet()) === walletBefore &&
      merchantSigned.length === signedThen,
    'after the customer presses Stop all, the bill is refused as Stopped; nothing is signed and nothing leaves the wallet',
  );
  await shot(shop, 'merchant-refused');

  // The customer resumes and removes the budget; then the allowance ends, as it does when it expires.
  await purseOf.locator('[data-action="mine-resume"]').click();
  await mine.locator('[data-mine-stopped]').waitFor({ state: 'detached', timeout: 120_000 });
  await purseOf.locator('[data-action="mine-budget-clear"]').click();
  await mine.locator('[data-mine-budget="XLM"]').waitFor({ state: 'detached', timeout: 120_000 });
  await approvePurse({ network, wallet: walleted, purse, token, amount: 0n });
  await refusedRow('AllowanceTooLow').waitFor({ timeout: 90_000 });
  check(
    /AllowanceTooLow: the wallet’s allowance to the purse has expired or is used up/.test(await text(row2)),
    'with the switch and the budget out of the way and the allowance at zero, the page names that: AllowanceTooLow',
  );
  // The subscribe page lets the customer give a new allowance, and the bill then goes through.
  await sub2.goto(link);
  await sub2.reload();
  await connectWallet(sub2);
  const renew = sub2.locator('.sub-done [data-action="sub-allow"]');
  await renew.waitFor({ timeout: 120_000 });
  check(
    /its allowance to the purse is below this period’s 1 XLM/.test(await text(sub2.locator('.sub-done'))),
    'the customer’s subscribe page says the allowance is too low and offers a new one',
  );
  await renew.click();
  await sub2.getByText(/The merchant’s next bill takes this period’s 1 XLM from your wallet/).waitFor({
    timeout: 120_000,
  });
  await shop
    .locator(`[data-merchant-sub="${payer2}/${number2}"]`)
    .filter({ hasText: 'due now' })
    .waitFor({ timeout: 90_000 });
  walletBefore = await inWallet();
  await billAll.click();
  await shop
    .getByText(/Billed 1 subscription 1 XLM: 0 from the account, 1 from the wallet/)
    .waitFor({ timeout: 180_000 });
  check(
    walletBefore - (await inWallet()) === toUnits('1') &&
      (await fixedPlanBill(network, plan, BigInt(payer2), Number(number2))).at > bill2.at &&
      (await fixedPlanRecord(network, plan)).charges === 4,
    'with a new allowance the bill goes through: 1 XLM left the wallet, and the plan counts four charges in all',
  );
  check(
    walletedSigned.length === 9 &&
      walletedSigned.every((passphrase) => passphrase === network.networkPassphrase),
    'the second customer signed nine transactions in the browser, none of them a bill',
  );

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
