// Drives the guardian key in the sandbox on testnet: set it, see a takeover
// with the operator key alone refused, upgrade with both signatures, run a
// recovery through its delay, remove the key and set it again.
// Setup is in web-lib.mjs. About three minutes.
import { openSite, openTry } from './web-lib.mjs';

const { url, page, errors, shot, check, text, finish } = await openSite();
const button = (name) => page.getByRole('button', { name });
const tab = (name) =>
  page
    .getByRole('navigation')
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
const seen = (what, timeout = 120_000) =>
  page
    .getByText(what)
    .first()
    .waitFor({ timeout })
    .then(
      () => true,
      () => false,
    );
const shown = (locator, timeout = 30_000) =>
  locator.waitFor({ timeout }).then(
    () => true,
    () => false,
  );

try {
  await page.goto(url);
  // The sandbox is one of the things under “Try more” on the first page.
  await openTry(page, 'sandbox');
  await button('Start the sandbox').click();
  await button('Create invoice').waitFor({ timeout: 240_000 });
  await tab('Settings');
  check(await seen('Guardian key, post-quantum', 30_000), 'the guardian panel is there');
  check(await button('Set a guardian key').isVisible(), 'no guardian yet');
  await button('Set a guardian key').click();
  check(await seen('Guardian key set'), 'guardian key set');
  check(
    await seen(/a recovery waits 4 ledgers, signatures used so far: 0/, 30_000),
    'the key, its delay and its count are shown',
  );

  await button('Try it with the operator key alone').click();
  check(
    await shown(page.getByTestId('guardian-refusal'), 60_000),
    'a takeover with the operator key alone is refused',
  );
  check(
    /GuardianSignatureNeeded/.test(await text(page.getByTestId('guardian-refusal'))),
    'with the contract’s own reason',
  );
  await button('Upgrade with both keys').click();
  check(
    await seen('Code replaced, signed by the operator and the guardian'),
    'the upgrade with both signatures goes through',
  );
  check(await seen(/signatures used so far: 1/, 30_000), 'one signature used');

  await button('Start a recovery').click();
  check(await seen('Recovery started on the guardian’s signature'), 'recovery started by a bystander');
  check(await seen(/it takes over in \d ledgers?|The delay has passed/, 30_000), 'the wait is shown');
  await shot(page, 'guardian-recovery');
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('button')].some(
        (b) => b.textContent.includes('Finish the recovery') && !b.disabled,
      ),
    null,
    { timeout: 90_000 },
  );
  await button('Finish the recovery').click();
  check(await seen('Recovery finished'), 'recovery finished after its delay');
  check(await shown(button('Start a recovery')), 'no recovery under way any more');

  await button('Pause the contract').click();
  check(await seen('Paused'), 'the operator can still pause');
  await button('Resume the contract').click();
  check(await seen('Resumed'), 'and resume');

  await page.reload();
  await tab('Settings');
  check(
    await seen(/signatures used so far: 2/, 60_000),
    'after a reload the guardian is shown, two signatures used',
  );
  await button('Remove the guardian key').click();
  check(await seen('Guardian key removed'), 'guardian removed with its own signature');
  check(await shown(button('Set a guardian key')), 'back to no guardian');
  await button('Set a guardian key').click();
  check(await seen('Guardian key set'), 'and it can be set again');

  await tab('Books');
  check(await seen(/Nothing contradicts the ledger/i, 90_000), 'the books still agree with the ledger');
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  await finish();
} catch (error) {
  await finish(error);
}
