// The mainnet page, "#/mainnet", without real money.
//
// First, the site as it is built: while no plan is recorded on mainnet the
// page says so and asks no wallet for anything; once one is, it shows the
// real-money notice and the wallets, and never a test key. Nothing is
// signed on mainnet by this script, in either case.
//
// Then the same page run end to end on testnet. A plan with the terms of
// the mainnet one (0.1 XLM every 30 days) is made on the reference
// deployment, the site is built a second time with VITE_BERTH_REHEARSAL
// naming it, and a wallet extension is stood in for by a few lines that
// answer the page's requests and sign with a testnet key held by this
// script, not by the page. The five signatures are made as a visitor would
// make them: open an account, pay in, subscribe, bill, cancel; the unused
// part comes back to the wallet. About four minutes.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  deployFixedPlan,
  fixedPlanRecord,
  fixedPlanTerms,
  fundWithFriendbot,
  nativeToken,
  tokenBalance,
} from '@berth/sdk';
import { openSite, openTry } from './web-lib.mjs';

const at = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8');
const recorded = existsSync(at('packages/cli/mainnet-plan.json'));

const { url, browser, page, errors, shot, check, text, finish } = await openSite();
let preview;
let built;
try {
  // ---- the site as it is published ------------------------------------------
  await page.goto(url);
  await openTry(page, 'mainnet');
  const card = page.locator('[data-live-mainnet]');
  check(
    (await card.getAttribute('data-live-mainnet')) === (recorded ? 'on' : 'off'),
    recorded
      ? 'the first page offers mainnet under “Try more”, a record of the plan being there'
      : 'the first page says under “Try more” that nothing is offered on mainnet yet',
  );
  check(
    recorded
      ? /real money.*not audited.*Only your own wallet signs/.test(await text(card))
      : /Nothing is offered on mainnet yet/.test(await text(card)) &&
          (await card.locator('a, button').count()) === 0,
    recorded
      ? 'and says it is real money, unaudited, signed by your wallet only'
      : 'and offers no button there',
  );

  await page.goto(`${url}#/mine`);
  const tabs = page.locator('[data-net-switch] [data-net]');
  await tabs.first().waitFor({ timeout: 30_000 });
  check(
    (await tabs.count()) === 2 &&
      (await page.locator('[data-net="testnet"]').getAttribute('aria-current')) === 'page',
    'My subscriptions has a switch between testnet and mainnet, and opens on testnet',
  );
  await page.locator('[data-net="mainnet"]').click();
  await page.locator('[data-real]').waitFor({ timeout: 30_000 });
  const state = await page.locator('[data-real]').getAttribute('data-real');
  check(state === (recorded ? 'mainnet' : 'absent'), `the switch opens the mainnet page (${state})`);
  if (recorded) {
    check(
      /This is real money, kept tiny on purpose.*not audited.*above 1 XLM/.test(
        await text(page.locator('[data-real-notice]')),
      ),
      'the mainnet page says before anything else that the money is real, the amounts and that it is not audited',
    );
    check((await page.locator('.wallet-choice').count()) > 0, 'it offers the wallets');
  } else {
    check(
      /Nothing is offered on mainnet yet/.test(await text(page.locator('[data-real-absent]'))) &&
        (await page.locator('.wallet-choice').count()) === 0,
      'with no plan recorded it says so in one sentence and offers no wallet',
    );
  }
  check(
    (await page.locator('[data-action="use-sandbox"], [data-action="mine-make"]').count()) === 0 &&
      !/test wallet|sandbox/i.test(await text(page.locator('[data-real]'))),
    'no test wallet and no sandbox key is offered on the mainnet page',
  );
  await shot(page, 'mainnet-published');

  // ---- the same page, end to end on testnet ---------------------------------
  const network = TESTNET;
  const token = nativeToken(network);
  const contract = /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(read('apps/web/src/reference.ts'))[1];
  const planCode = /PLAN_CODE = '([0-9a-f]{64})'/.exec(read('apps/web/src/plan-code.ts'))[1];
  const merchant = Keypair.random();
  const visitor = Keypair.random();
  await Promise.all([merchant, visitor].map((key) => fundWithFriendbot(network, key.publicKey())));
  const PRICE = 1_000_000n;
  const PERIOD = 30 * 86_400;
  const { plan } = await deployFixedPlan({
    network,
    payer: merchant,
    wasmHash: planCode,
    salt: createHash('sha256').update(merchant.publicKey()).digest(),
    berth: contract,
    token,
    merchant: merchant.publicKey(),
    price: PRICE,
    periodSeconds: PERIOD,
    noticeSeconds: 7 * 86_400,
    maxUndos: 0,
  });
  const account = (await fixedPlanTerms(network, plan)).account;
  const berth = new Berth({ contractId: contract, network });
  await berth.as(merchant).deposit(account, token, PRICE);

  built = mkdtempSync(join(tmpdir(), 'berth-rehearsal-'));
  const vite = fileURLToPath(at('node_modules/vite/bin/vite.js'));
  const made = spawnSync(process.execPath, [vite, 'build', '--outDir', built, '--emptyOutDir'], {
    cwd: at('apps/web'),
    env: {
      ...process.env,
      VITE_BERTH_REHEARSAL: JSON.stringify({
        plan,
        account: account.toString(),
        price: PRICE.toString(),
        periodSeconds: PERIOD,
      }),
    },
    encoding: 'utf8',
  });
  if (made.status !== 0) throw new Error(`the rehearsal build failed: ${made.stderr.slice(-400)}`);
  const PORT = 4174;
  preview = spawn(
    process.execPath,
    [vite, 'preview', '--outDir', built, '--port', String(PORT), '--strictPort'],
    { cwd: at('apps/web'), stdio: 'ignore' },
  );
  const rehearsal = `http://localhost:${PORT}/`;
  for (let tries = 0; ; tries += 1) {
    if (
      await fetch(rehearsal).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (tries >= 120) throw new Error('the rehearsal site did not answer within a minute');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  // A stand-in for the wallet extension: it answers what the page asks an extension, and signs here, in
  // this script, after a moment in which the page shows what it is waiting for.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const asked = [];
  await context.exposeFunction('walletSigns', async (xdr, passphrase) => {
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    asked.push({ passphrase, fee: BigInt(tx.fee) });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    tx.sign(visitor);
    return tx.toXDR();
  });
  await context.addInitScript(
    ({ address, passphrase }) => {
      window.addEventListener('message', async (event) => {
        const asked = event.data;
        if (event.source !== window || asked?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
        const answers = {
          REQUEST_CONNECTION_STATUS: () => ({ isConnected: true }),
          REQUEST_ALLOWED_STATUS: () => ({ isAllowed: true }),
          SET_ALLOWED_STATUS: () => ({ isAllowed: true }),
          REQUEST_ACCESS: () => ({ publicKey: address }),
          REQUEST_PUBLIC_KEY: () => ({ publicKey: address }),
          REQUEST_NETWORK_DETAILS: () => ({
            networkDetails: {
              network: 'TESTNET',
              networkName: 'Test Net',
              networkUrl: '',
              networkPassphrase: passphrase,
            },
          }),
          SUBMIT_TRANSACTION: async () => ({
            signedTransaction: await window.walletSigns(
              asked.transactionXdr,
              asked.networkPassphrase ?? passphrase,
            ),
            signerAddress: address,
          }),
        };
        const answer = await answers[asked.type]?.();
        if (!answer) return;
        window.postMessage(
          { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: asked.messageId, ...answer },
          window.location.origin,
        );
      });
    },
    { address: visitor.publicKey(), passphrase: network.networkPassphrase },
  );
  const real = await context.newPage();
  real.on('pageerror', (error) => errors.push(String(error)));
  await real.goto(`${rehearsal}#/mainnet`);
  await real.locator('[data-real="rehearsal"]').waitFor({ timeout: 30_000 });
  check(
    /No real money moves here/.test(await text(real.locator('[data-real-rehearsal]'))),
    'a rehearsal build says on the page that it runs on testnet and moves no real money',
  );
  check(
    /0\.1 XLM.*every 30 days.*not audited.*anyone can bill 0\.1 XLM once every 30 days/.test(
      await text(real.locator('[data-real-notice]')),
    ),
    'the notice names the price, the period, that it is not audited and that anyone can bill while subscribed',
  );
  check(
    (await real.locator('[data-action^="real-"]').count()) === 0,
    'nothing can be signed before a wallet is connected',
  );
  const choice = real.locator('.wallet-choice').first();
  await real.waitForFunction(
    () => !document.querySelector('.wallet-choice')?.hasAttribute('disabled'),
    null,
    {
      timeout: 30_000,
    },
  );
  await choice.click();
  await real.locator('[data-real-steps]').waitFor({ timeout: 60_000 });
  check(
    (await text(real.locator('.wallet-on'))).includes(visitor.publicKey().slice(-4)),
    'the wallet connects and the page reads what it has: no account yet',
  );

  const before = await tokenBalance(network, token, visitor.publicKey());
  const says = {
    open: /Moves no money/,
    deposit: /0\.1 XLM leaves your wallet/,
    subscribe: /Moves no money\. It signs a limit: the plan may take at most 0\.1 XLM every 30 days/,
    bill: /The plan takes its price, 0\.1 XLM, from your account\. Anyone can send this call/,
    cancel: /The plan sends the unused share of the 30 days, about 0\.09\d+ XLM, to your wallet/,
  };
  for (const step of ['open', 'deposit', 'subscribe', 'bill', 'cancel']) {
    const button = real.locator(`[data-action="real-${step}"]`);
    await button.waitFor({ timeout: 90_000 });
    const ask = await text(real.locator('[data-real-ask]'));
    check(
      /Real XLM\./.test(ask) && says[step].test(ask) && /Network fee:/.test(ask),
      `${step}: before the signature the page says what it moves and that a fee is paid`,
    );
    const signedBefore = asked.length;
    await button.click();
    // While the wallet is asked, the page shows the fee of this very transaction.
    const fee = real.locator('[data-fee]');
    await fee.waitFor({ timeout: 60_000 });
    const shown = BigInt(await fee.getAttribute('data-fee'));
    await real.locator(`[data-real-log] li:nth-child(${signedBefore + 1})`).waitFor({ timeout: 120_000 });
    const one = asked[signedBefore];
    check(
      asked.length === signedBefore + 1 && one.passphrase === network.networkPassphrase && one.fee === shown,
      `${step}: one request reached the wallet, for this network, with the fee the page showed (${Number(shown) / 1e7} XLM)`,
    );
    await real.locator('[data-real-note]').waitFor({ timeout: 120_000 });
  }
  await real.locator('[data-real-done]').waitFor({ timeout: 60_000 });
  check(
    (await real.locator('[data-real-step][data-state="done"]').count()) === 5 &&
      (await real.locator('[data-action^="real-"]').count()) === 0,
    'after the cancellation all five steps are marked done and nothing more is asked for',
  );
  const after = await tokenBalance(network, token, visitor.publicKey());
  const fees = asked.reduce((sum, one) => sum + one.fee, 0n);
  const counted = await fixedPlanRecord(network, plan);
  check(
    counted.charges === 1 && counted.cancelled === 1 && counted.refunded > 0n && counted.refunded < PRICE,
    `the plan counts one charge and one cancellation, ${Number(counted.refunded) / 1e7} XLM returned`,
  );
  // The wallet paid the fees and the part of the price that was used, and nothing else.
  const lost = before - after;
  check(
    lost > 0n && lost <= fees + (PRICE - counted.refunded) + PRICE / 100n,
    `the wallet is down ${Number(lost) / 1e7} XLM: the fees (at most ${Number(fees) / 1e7}) and the used part of the price`,
  );
  check(
    /no active subscription/.test(await text(real.locator('[data-real-summary]'))) &&
      (await real.locator('[data-real-log] li').count()) === 5,
    'the page shows no active subscription and the five transactions it sent',
  );
  check(
    (await real.locator('[data-real-out]').count()) === 0,
    'nothing is left in the account in the contract',
  );
  await shot(real, 'mainnet-rehearsal');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ').slice(0, 300)}` : ''}`);
  await finish();
} catch (error) {
  await finish(error);
} finally {
  preview?.kill();
  if (built) rmSync(built, { recursive: true, force: true });
}
