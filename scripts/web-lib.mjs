// What the browser tests share: the preview server, the browser and the
// list of checks. They need Playwright, which is not a dependency of this
// repository:
//
//   npm install --no-save playwright && npx playwright install chromium
//   npm run web:e2e
//
// `npm run web:e2e` builds the site first. To run one script alone, build
// it with `npm run web:build` before.
//
// Set BERTH_WEB_URL to test a site that is already being served, and
// BERTH_SHOTS to a directory to keep screenshots.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const PORT = 4173;
/** Where the page keeps its sandbox. The version is the one in apps/web/src/sandbox.ts. */
export const STORE = 'berth.sandbox.v4';

/** Starts the preview server (unless a site was named) and a browser with one page. */
export async function openSite(options = {}) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const url = process.env.BERTH_WEB_URL ?? `http://localhost:${PORT}/`;
  let server;
  if (!process.env.BERTH_WEB_URL) {
    // Started as a node process of its own, so that stopping it stops the server.
    const vite = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
    server = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort'], {
      cwd: new URL('../apps/web', import.meta.url),
      stdio: 'ignore',
    });
    // The server needs a moment, longer on a slow machine: wait until it answers.
    for (let tries = 0; ; tries += 1) {
      const up = await fetch(url).then(
        (response) => response.ok,
        () => false,
      );
      if (up) break;
      if (tries >= 120) {
        server.kill();
        throw new Error(`the preview server did not answer at ${url} within a minute`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  const proxy = process.env.HTTPS_PROXY
    ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' }
    : undefined;
  const browser = await chromium.launch({ proxy });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const errors = [];
  /** Collects what a page logs as an error. Call it for every further page. */
  const watch = (page) => {
    page.on('pageerror', (error) => errors.push(String(error)));
    return page;
  };
  const page = watch(await context.newPage());

  const shots = process.env.BERTH_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  /** Keeps a picture of `target` when BERTH_SHOTS names a directory. */
  const shot = async (target, name) => {
    if (shots)
      await target.screenshot({ path: `${shots}/${name}.png`, fullPage: true }).catch(() => undefined);
  };

  const started = Date.now();
  let failed = 0;
  let passed = 0;
  /** Prints one line per thing checked and counts the ones that failed. */
  const check = (ok, what) => {
    if (ok) passed += 1;
    else failed += 1;
    console.log(
      `${`${Math.round((Date.now() - started) / 1000)}s`.padStart(5)} ${ok ? 'ok  ' : 'FAIL'} ${what}`,
    );
  };
  /** The words on the page under `locator`, on one line. */
  const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');

  /** Closes everything, prints the verdict and sets the exit code. */
  const finish = async (error) => {
    if (error) {
      failed += 1;
      console.log(`FAIL stopped: ${String(error).slice(0, 600)}`);
      for (const [index, open] of context.pages().entries()) await shot(open, `failed-${index}`);
    }
    await browser.close();
    server?.kill();
    console.log(failed === 0 ? `PASSED: ${passed} checks` : `FAILED: ${failed} of ${passed + failed} checks`);
    process.exitCode = failed === 0 ? 0 : 1;
  };

  return { url, browser, context, page, errors, watch, shot, check, text, finish, server };
}

/**
 * Opens one of the things under "Try more" on the first page, which are
 * closed until asked for, the row "More demos" first when the thing is
 * behind it. One that is open already is left open.
 */
export async function openTry(page, id) {
  const head = page.locator(`[data-try-toggle="${id}"]`);
  await head.waitFor({ state: 'attached', timeout: 60_000 });
  // Five of them are behind the last row, "More demos", which opens first.
  if (!(await head.isVisible())) await page.locator('[data-try-toggle="rest"]').click();
  await head.waitFor({ timeout: 10_000 });
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await page.locator(`#try-${id}`).waitFor({ timeout: 10_000 });
}

/**
 * A browser context in which a stand-in answers what the page asks a wallet
 * extension, the way the extension would: it shares `address`, names the
 * network by `passphrase`, and has each transaction signed by `sign`, which
 * runs in the script. When `sign` gives null the stand-in answers as the
 * extension does when its owner declines. The pages cannot tell it from the
 * extension, so they are driven exactly as a visitor with a wallet drives them.
 */
export async function walletContext(browser, { address, passphrase, sign, viewport }) {
  const context = await browser.newContext({ viewport: viewport ?? { width: 1280, height: 900 } });
  await context.exposeFunction('walletSigns', sign);
  await context.addInitScript(
    (wallet) => {
      window.addEventListener('message', async (event) => {
        const asked = event.data;
        if (event.source !== window || asked?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
        const answers = {
          REQUEST_CONNECTION_STATUS: () => ({ isConnected: true }),
          REQUEST_ALLOWED_STATUS: () => ({ isAllowed: true }),
          SET_ALLOWED_STATUS: () => ({ isAllowed: true }),
          REQUEST_ACCESS: () => ({ publicKey: wallet.address }),
          REQUEST_PUBLIC_KEY: () => ({ publicKey: wallet.address }),
          REQUEST_NETWORK_DETAILS: () => ({
            networkDetails: {
              network: 'TESTNET',
              networkName: 'Test Net',
              networkUrl: '',
              networkPassphrase: wallet.passphrase,
            },
          }),
          SUBMIT_TRANSACTION: async () => {
            const signedTransaction = await window.walletSigns(
              asked.transactionXdr,
              asked.networkPassphrase ?? wallet.passphrase,
            );
            return signedTransaction === null
              ? { apiError: { code: -4, message: 'The user rejected this request.' } }
              : { signedTransaction, signerAddress: wallet.address };
          },
        };
        const answer = await answers[asked.type]?.();
        if (!answer) return;
        window.postMessage(
          { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: asked.messageId, ...answer },
          window.location.origin,
        );
      });
    },
    { address, passphrase },
  );
  return context;
}

/** Presses the first wallet the page offers, once the page has found it usable. */
export async function connectWallet(page) {
  await page.locator('.wallet-choice').first().waitFor({ timeout: 30_000 });
  await page.waitForFunction(
    () => !document.querySelector('.wallet-choice')?.hasAttribute('disabled'),
    null,
    {
      timeout: 30_000,
    },
  );
  await page.locator('.wallet-choice').first().click();
  await page.locator('.wallet-on').waitFor({ timeout: 60_000 });
}
