// A subscriber with no wallet, on the landing page: a passkey opens an
// account on the live contract, agrees to a limit, is charged, cancels and
// takes its money out. The browser's own virtual authenticator plays the
// device, so every signature is a real WebAuthn signature that the network
// checks. Setup is in web-lib.mjs. About two minutes.
import { readFileSync } from 'node:fs';
import { depositAddress } from '@berth/sdk';
import { openSite, openTry } from './web-lib.mjs';

const { url, page, context, browser, watch, errors, shot, check, text, finish } = await openSite();
const contract = /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(
  readFileSync(new URL('../apps/web/src/reference.ts', import.meta.url), 'utf8'),
)[1];

try {
  // A device with a fingerprint reader that always says yes.
  const device = await context.newCDPSession(page);
  await device.send('WebAuthn.enable');
  const { authenticatorId } = await device.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto(url);
  const card = page.locator('[data-live-passkey]');
  await page.locator('[data-try-toggle="passkey"]').waitFor({ timeout: 60_000 });
  check(!(await card.isVisible()), 'the passkey card is closed until it is asked for');
  await openTry(page, 'passkey');
  await card.waitFor({ timeout: 60_000 });
  check(/no wallet and no seed phrase/.test(await text(card)), 'the card says who it is for');
  await page.getByTestId('live-passkey').click();
  await page
    .getByTestId('live-passkey-end')
    .waitFor({ timeout: 240_000 })
    .catch(() => {});
  let said = await text(card);
  check((await card.locator('.step-done').count()) === 6, 'the six steps with a passkey finished');
  check(/a P-256 key; the page holds only its public half/.test(said), 'the device made a passkey');
  check(
    /its owner is the passkey’s contract, not a wallet/.test(said),
    'the account is owned by the passkey’s contract',
  );
  check(/collected: account \d+ holds 5 XLM/.test(said), '5 XLM sent to the account’s address is credited');
  check(/subscription \d+\/1, signed by the passkey alone/.test(said), 'the passkey agreed to the limit');
  check(/1 XLM moved from account \d+ to the shop’s/.test(said), 'the shop charged 1 XLM without the device');
  // The device counts its signatures; making the passkey counts as the first.
  const signed = async () =>
    (await device.send('WebAuthn.getCredentials', { authenticatorId })).credentials.map(
      (one) => one.signCount,
    );
  let counts = await signed();
  check(
    counts.length === 1 && counts[0] === 3,
    `the device holds one passkey and signed twice with it, for the opening and the limit (count ${counts})`,
  );
  await shot(page, 'passkey-subscribed');

  const account = /account (\d+); its owner/.exec(said)?.[1];
  await page.getByTestId('live-passkey-end').click();
  await page
    .getByText('No wallet took part.')
    .waitFor({ timeout: 180_000 })
    .catch(() => {});
  said = await text(card);
  check((await card.locator('.step-done').count()) === 3, 'the three steps of the way out finished');
  check(/is ended for good/.test(said), 'the passkey cancelled the subscription');
  check(/refused by the contract \(SubscriptionEnded\)/.test(said), 'the shop is refused after that');
  check(/4 XLM left account \d+ for G/.test(said), 'the passkey sent the remaining 4 XLM out');
  counts = await signed();
  check(counts[0] === 5, `and twice more, to cancel and to take the money out (count ${counts})`);
  await shot(page, 'passkey-left');

  // The public page of that account, read from the ledger by anyone.
  if (account) {
    await page.goto(`${url}#/account/${depositAddress(contract, BigInt(account))}`);
    const seen = await page
      .getByText(/ended/i)
      .first()
      .waitFor({ timeout: 60_000 })
      .then(
        () => true,
        () => false,
      );
    check(seen, 'the public page of the account shows its subscription as ended');
  }

  // A second run in the same browser uses the same passkey and account, and signs a new limit.
  await page.goto(url);
  await openTry(page, 'passkey');
  await page.getByTestId('live-passkey').click();
  await page
    .getByTestId('live-passkey-end')
    .waitFor({ timeout: 240_000 })
    .catch(() => {});
  said = await text(card);
  check(/the one this browser made before/.test(said), 'a second run uses the passkey made before');
  check(/opened before/.test(said), 'and the account it opened');
  check(/subscription \d+\/2, signed by the passkey alone/.test(said), 'and signs a second subscription');

  // The page opened again: it reads from the ledger that the passkey is subscribed, offers the way
  // out and charges nothing. Opening a page is not agreeing to a charge.
  await page.reload();
  await openTry(page, 'passkey');
  await page
    .locator('[data-passkey-standing]')
    .waitFor({ timeout: 60_000 })
    .catch(() => {});
  said = await text(card);
  check(
    /subscribed already: account \d+, charged 1 XLM so far/.test(said),
    'a page opened again says the passkey is subscribed and what was charged',
  );
  check(
    (await page.getByTestId('live-passkey-end').count()) === 1 &&
      (await page.getByTestId('live-passkey').count()) === 0,
    'and offers only the way out: no button that would charge again',
  );

  // A person who closes the device's prompt: the browser answers NotAllowedError. Nothing is sent and the page says so.
  await page.evaluate(() => {
    navigator.credentials.get = () =>
      Promise.reject(new DOMException('The operation was not allowed.', 'NotAllowedError'));
  });
  await page.getByTestId('live-passkey-end').click();
  const refused = await card
    .getByText(/the device’s prompt was closed or timed out, so nothing was signed and nothing was sent/i)
    .waitFor({ timeout: 90_000 })
    .then(
      () => true,
      () => false,
    );
  check(refused, 'when the device’s prompt is closed nothing is sent and the page says so');
  check(
    (await card.locator('.step-failed').count()) === 1,
    'and the step is shown as failed, with a button to go on',
  );
  // A security key on USB with no fingerprint reader: it says that a person touched it, and no more.
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const second = watch(await other.newPage());
  const key = await other.newCDPSession(second);
  await key.send('WebAuthn.enable');
  await key.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'usb',
      hasResidentKey: false,
      hasUserVerification: false,
      automaticPresenceSimulation: true,
    },
  });
  await second.goto(url);
  const plain = second.locator('[data-live-passkey]');
  await openTry(second, 'passkey');
  await second.getByTestId('live-passkey').click();
  await second
    .getByTestId('live-passkey-end')
    .waitFor({ timeout: 240_000 })
    .catch(() => {});
  check(
    (await plain.locator('.step-done').count()) === 6,
    'a security key with no fingerprint reader gets through the six steps as well',
  );
  const keptPlain = await second.evaluate(() => JSON.parse(localStorage.getItem('berth.passkey.v1')));
  const keptVerified = await page.evaluate(() => JSON.parse(localStorage.getItem('berth.passkey.v1')));
  check(
    keptVerified.verified === true && keptPlain.verified === false,
    'the account asks for a fingerprint where the device checked one, and for a touch where it cannot',
  );
  await other.close();

  // A device that never answers its prompt: the card says what it waits for and can be told to stop.
  const silent = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const third = watch(await silent.newPage());
  const mute = await silent.newCDPSession(third);
  await mute.send('WebAuthn.enable');
  await mute.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: false,
    },
  });
  await third.goto(url);
  const waiting = third.locator('[data-live-passkey]');
  await openTry(third, 'passkey');
  await third.getByTestId('live-passkey').click();
  await waiting
    .locator('[data-passkey-waiting]')
    .waitFor({ timeout: 90_000 })
    .catch(() => {});
  check(
    /Waiting for this device to show its passkey prompt/.test(await text(waiting)) &&
      /stops waiting after 2 minutes/.test(await text(waiting)),
    'with a device that does not answer, the card says what it is waiting for and for how long',
  );
  await third.locator('[data-action="passkey-stop"]').click();
  await waiting
    .locator('.step-failed')
    .first()
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
  check(
    /you stopped waiting for the passkey prompt, so nothing was signed and nothing was sent/i.test(
      await text(waiting),
    ) && (await waiting.locator('[data-passkey-waiting]').count()) === 0,
    `“Stop waiting” ends it with a plain sentence: ${(await text(waiting)).slice(-160)}`,
  );
  check(
    await waiting.locator('button:not([disabled])').first().isVisible(),
    'and the card can be started again',
  );
  await silent.close();

  check(errors.length === 0, `no errors on the page${errors.length ? `: ${errors[0]}` : ''}`);
  await finish();
} catch (error) {
  await finish(error);
}
