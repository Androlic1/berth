import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  GuardianAction,
  TESTNET,
  decodeGuardianProof,
  depositAddress,
  dropAddress,
  guardianKeyHash,
  guardianMessage,
  invoiceId,
  nativeToken,
  recoverPayload,
  setGuardianPayload,
  upgradePayload,
  verifyGuardianSignature,
} from '@berth/sdk';
import {
  KNOWN_FLAGS,
  duration,
  notBerth,
  parse,
  planFloat,
  run,
  shellWord,
  siteBase,
  span,
} from '../src/commands.js';
import { Context, UsageError } from '../src/context.js';

const CONTRACT = 'CAYC22GGAUHLMKWWJCOI2UQYW66GQWGLQBLK2UN47KJRTXMXM22PRYSV';

function context(flags: Record<string, string | boolean> = {}) {
  const lines: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'berth-cli-'));
  const c = new Context({ dir, contract: CONTRACT, ...flags }, {}, (line) => lines.push(line));
  return { c, lines, dir };
}

test('arguments split into words and flags', () => {
  const { words, flags } = parse([
    'invoice',
    'create',
    '--merchant',
    '1',
    '--amount=2.5',
    '--json',
    '--memo',
    'a b',
  ]);
  assert.deepEqual(words, ['invoice', 'create']);
  assert.deepEqual(flags, { merchant: '1', amount: '2.5', json: true, memo: 'a b' });
  assert.deepEqual(parse(['deploy', '--attester', 'a', '--attester', 'b']).flags.attester, ['a', 'b']);
  assert.throws(() => parse(['pay', '--token']), UsageError);
  // Flags that take no value, each one a command reads.
  for (const flag of ['json', 'closed', 'open', 'no-fund', 'no-drops', 'rescan', 'exact', 'cancel-lapsed']) {
    assert.equal(parse(['deploy', `--${flag}`]).flags[flag], true, flag);
    // Written with a value, the switch says what it is; "false" leaves it off.
    assert.equal(parse(['deploy', `--${flag}=true`]).flags[flag], true, flag);
    assert.equal(parse(['deploy', `--${flag}=false`]).flags[flag], undefined, flag);
    assert.equal(parse(['deploy', `--${flag}`, `--${flag}=false`]).flags[flag], undefined, flag);
    assert.throws(() => parse(['deploy', `--${flag}=maybe`]), /takes no value, or true or false/, flag);
  }
});

const TOKEN_CONTRACT = nativeToken(TESTNET);

test('ids are read from numbers, invoice shorthand and deposit addresses', () => {
  const { c } = context();
  assert.equal(c.id('7'), 7n);
  assert.equal(c.id('inv:2-3'), invoiceId(2n, 3n));
  assert.equal(c.id('2-3'), invoiceId(2n, 3n));
  // An address of another deployment names a different account there.
  assert.throws(() => c.id(depositAddress(TOKEN_CONTRACT, 42n)), /another contract/);
  assert.throws(() => c.id('inv:3'), UsageError);
  assert.throws(() => c.id('inv:2-0'), UsageError);
  assert.equal(c.id(depositAddress(CONTRACT, 42n)), 42n);
  assert.throws(() => c.id('seven'), UsageError);
  assert.throws(() => c.id(undefined), UsageError);
  assert.throws(() => c.id((1n << 64n).toString()), UsageError);
  assert.equal(c.describeId(0n), 'house account');
  assert.equal(c.describeId(invoiceId(2n, 3n)), 'invoice 2-3');
});

test('amounts must be positive decimals', () => {
  const { c } = context();
  assert.equal(c.amount('1.5'), 15_000_000n);
  assert.throws(() => c.amount('0'), UsageError);
  assert.throws(() => c.amount('abc'), UsageError);
  assert.throws(() => c.amount('1.00000001'), UsageError);
  assert.throws(() => c.amount('9'.repeat(40)), /too large/);
  assert.equal(context({ decimals: '2' }).c.amount('1.5'), 150n);
  // A bad --decimals is named as such; the amount beside it is fine.
  assert.throws(() => context({ decimals: 'abc' }).c.amount('1.5'), /--decimals must be a whole number/);
  assert.throws(() => context({ decimals: '19' }).c.amount('1.5'), /--decimals must be a whole number/);
});

test('tokens resolve from names', () => {
  const { c } = context();
  assert.equal(c.token('XLM'), nativeToken(TESTNET));
  assert.equal(c.token(), nativeToken(TESTNET));
  assert.equal(c.token(CONTRACT), CONTRACT);
  assert.equal(c.tokenName(c.token('usdc')), 'USDC');
  assert.throws(() => c.token('DOGE'), UsageError);
  assert.notEqual(context({ network: 'mainnet' }).c.token('USDC'), c.token('USDC'));
  assert.throws(() => context({ network: 'moon' }).c.network, UsageError);
});

test('keys are stored by name and resolve to addresses', () => {
  const { c } = context();
  const pair = c.newKey('alice');
  assert.equal(c.loadKey('alice').publicKey(), pair.publicKey());
  assert.equal(c.address('alice'), pair.publicKey());
  assert.equal(c.address(CONTRACT), CONTRACT);
  assert.throws(() => c.newKey('alice'), UsageError);
  assert.throws(() => c.loadKey('bob'), UsageError);
  assert.throws(() => c.address('bob'), UsageError);
  assert.throws(() => c.keyFile('../escape'), UsageError);
  assert.throws(() => c.signer(), UsageError);
});

test('offline commands work without a network', async () => {
  const { c, lines } = context();
  await run(['address', '5'], c);
  assert.equal(lines[0], depositAddress(CONTRACT, 5n));
  assert.match(lines[1]!, new RegExp(`^drop ${dropAddress(CONTRACT, 5n, c.network.networkPassphrase)} `));
  await run(['decode', lines[0]!], c);
  assert.match(lines[2]!, new RegExp(CONTRACT));
  assert.match(lines[3]!, /account 5/);
  await assert.rejects(run(['nonsense'], c), UsageError);
  await assert.rejects(run(['decode', 'hello'], c), UsageError);
});

test('a missing contract is explained', () => {
  const c = new Context({ dir: mkdtempSync(join(tmpdir(), 'berth-cli-')) }, {});
  assert.throws(() => c.contractId, /berth deploy/);
});

test('periods are read and shown in plain units', () => {
  assert.equal(duration('3600'), 3600);
  assert.equal(duration('90m'), 5400);
  assert.equal(duration('12h'), 43_200);
  assert.equal(duration('30d'), 2_592_000);
  assert.equal(duration('2w'), 1_209_600);
  for (const bad of [undefined, '', '0', '-5', '1.5d', 'month', '9999999w']) {
    assert.throws(() => duration(bad), UsageError, String(bad));
  }
  assert.equal(span(2_592_000), '30 days');
  assert.equal(span(604_800), 'week');
  assert.equal(span(5400), '90 minutes');
  assert.equal(span(45), '45 seconds');
});

test('shares may be given more than once and are checked before anything is sent', async () => {
  assert.deepEqual(parse(['rule', 'set', '2', '--share', '3:10', '--share', '4:2.5']).flags.share, [
    '3:10',
    '4:2.5',
  ]);
  const refused = async (argv: string[], pattern: RegExp) => {
    const { c } = context(parse(argv).flags as Record<string, string | boolean>);
    await assert.rejects(
      () => run(argv, c),
      (error) => error instanceof UsageError && pattern.test(error.message),
    );
  };
  await refused(['rule', 'set', '2'], /usage/);
  await refused(['rule', 'set', '2', '--share', '3'], /ACCOUNT:PERCENT/);
  await refused(['rule', 'set', '2', '--share', '3:0'], /ACCOUNT:PERCENT/);
  await refused(['rule', 'set', '2', '--share', '3:101'], /ACCOUNT:PERCENT/);
  await refused(['rule', 'set', '2', '--share', '3:1.234'], /two decimals/);
  await refused(['subscribe', '2', '--merchant', '3', '--limit', '10'], /--every/);
  await refused(['subscribe', '2', '--merchant', '3', '--limit', '0', '--every', '30d'], /greater than zero/);
  await refused(['charge', '2', 'x', '1'], /usage/);
  await refused(['notify', 'once', '--url', 'ftp://x', '--secret', 's'], /http/);
  await refused(['notify', 'once', '--url', 'https://x'], /--secret/);
});

test('a flag nobody reads is refused, and every flag the code reads is known', () => {
  assert.throws(() => parse(['address', '1', '--jsno=true']), /unknown option --jsno/);
  assert.throws(() => parse(['address', '1', '--nonsense', 'abc']), /unknown option --nonsense/);
  // Every flag a command reads, found in the source the three ways it is read.
  const dir = new URL('../src/', import.meta.url);
  const read = new Set<string>();
  for (const file of readdirSync(dir)) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/flags\.([a-z][a-zA-Z]*)\b/g)) read.add(match[1]!);
    for (const match of source.matchAll(/flags\['([a-z-]+)'\]/g)) read.add(match[1]!);
    for (const match of source.matchAll(/\.number\('([a-z-]+)'/g)) read.add(match[1]!);
  }
  assert.ok(read.size > 30, `found only ${read.size} flags in the source`);
  for (const flag of read) assert.ok(KNOWN_FLAGS.has(flag), `--${flag} is read but not known to the parser`);
});

test('plans for billing are checked before anything is read or sent', async () => {
  assert.deepEqual(parse(['bill', 'once', '--plan', 'pro:5:30d', '--plan', 'basic:1:30d']).flags.plan, [
    'pro:5:30d',
    'basic:1:30d',
  ]);
  const { c } = context({ merchant: '1' });
  await assert.rejects(run(['bill', 'sometimes'], c), /usage: berth bill once\|run/);
  await assert.rejects(run(['bill', 'once'], c), /for example --plan pro:5:30d/);
  const bad = async (plan: string, message: RegExp) => {
    const made = context({ merchant: '1' });
    made.c.flags.plan = [plan];
    await assert.rejects(run(['bill', 'once'], made.c), message);
  };
  await bad('pro', /a plan is <name>:<price>:<period>/);
  await bad(':5:30d', /a plan is <name>:<price>:<period>/);
  await bad('pro:5:30d:extra', /a plan is <name>:<price>:<period>/);
  await bad('pro:0:30d', UsageError as unknown as RegExp);
  await bad('pro:5:soon', /the period of plan pro takes a period such as/);
  // A place to post needs a secret to sign with.
  const posting = context({ merchant: '1', url: 'https://shop.example/billing' });
  posting.c.flags.plan = ['pro:5:30d'];
  await assert.rejects(run(['bill', 'once'], posting.c), /--secret is required with --url/);
  const odd = context({ merchant: '1', url: 'ftp://shop.example' });
  odd.c.flags.plan = ['pro:5:30d'];
  await assert.rejects(run(['bill', 'once'], odd.c), /--url must be an http\(s\) address/);
  // A purse is a contract, named by its address.
  for (const wrong of ['purse', 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ']) {
    const named = context({ merchant: '1', purse: wrong });
    named.c.flags.plan = ['pro:5:30d'];
    await assert.rejects(run(['bill', 'once'], named.c), /--purse must be the address of a purse contract/);
  }
  assert.equal(
    parse(['bill', 'once', '--purse', 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A']).flags
      .purse,
    'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
  );
});

test('a plan contract and a purse are named by their addresses, and a budget needs a limit and a period', async () => {
  const { c } = context();
  await assert.rejects(run(['fixed-plan'], c), /usage: berth fixed-plan show <plan>/);
  await assert.rejects(run(['fixed-plan', 'show'], c), /usage: berth fixed-plan/);
  await assert.rejects(
    run(['fixed-plan', 'show', 'pro'], c),
    /a plan is named by the address of its contract/,
  );
  const plan = 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A';
  await assert.rejects(run(['fixed-plan', 'refund', plan, '3'], c), /usage: berth fixed-plan/);
  await assert.rejects(run(['fixed-plan', 'cancel', plan, '3', 'first'], c), /usage: berth fixed-plan/);
  // Cancelling signs: with no key chosen nothing is asked of the network.
  await assert.rejects(
    run(['fixed-plan', 'cancel', plan, '3', '1'], c),
    /pass --as <key name> or set BERTH_SECRET/,
  );
  assert.equal(parse(['fixed-plan', 'cancel', plan, '3', '1', '--to-wallet']).flags['to-wallet'], true);
  // A merchant makes a plan with a price and a period; what is missing is said before any key is asked for.
  await assert.rejects(
    run(['fixed-plan', 'create'], c),
    /usage: berth fixed-plan create --price <x> --every/,
  );
  await assert.rejects(
    run(['fixed-plan', 'create'], context({ price: '5' }).c),
    /usage: berth fixed-plan create --price <x> --every/,
  );
  await assert.rejects(run(['fixed-plan', 'create'], context({ price: '5', every: 'monthly' }).c), /--every/);
  await assert.rejects(
    run(['fixed-plan', 'create'], context({ price: '5', every: '30d', name: 'n'.repeat(61) }).c),
    /at most 60 characters/,
  );
  await assert.rejects(
    run(['fixed-plan', 'create'], context({ price: '5', every: '30d', site: 'shop.example' }).c),
    /--site must be an http\(s\) address/,
  );
  // Making, billing and paying out sign: with no key chosen nothing is asked of the network.
  await assert.rejects(
    run(['fixed-plan', 'create'], context({ price: '5', every: '30d' }).c),
    /pass --as <key name> or set BERTH_SECRET/,
  );
  await assert.rejects(run(['fixed-plan', 'bill', plan, '3'], c), /usage: berth fixed-plan/);
  await assert.rejects(
    run(['fixed-plan', 'bill', plan, '3', '1'], c),
    /pass --as <key name> or set BERTH_SECRET/,
  );
  await assert.rejects(run(['fixed-plan', 'pay-out', plan, '3'], c), /usage: berth fixed-plan/);
  await assert.rejects(run(['fixed-plan', 'pay-out', plan], c), /pass --as <key name> or set BERTH_SECRET/);
  assert.equal(
    parse(['fixed-plan', 'create', '--price', '5', '--every', '30d', '--name', 'Pro']).flags.name,
    'Pro',
  );
  assert.equal(parse(['fixed-plan', 'pay-out', plan, '--all']).flags.all, true);
  // The float: Berth's fee on one charge, rounded up, for ten subscribers. None where Berth keeps no fee.
  assert.equal(planFloat(10_000_000n, 100), 1_000_000n);
  assert.equal(planFloat(1n, 100), 10n);
  assert.equal(planFloat(50_000_000n, 0), 0n);
  await assert.rejects(run(['purse', 'empty'], c), /usage: berth purse show\|budget\|stop\|resume/);
  await assert.rejects(run(['purse', 'show'], c), /--purse must be the address of a purse contract/);
  for (const action of ['budget', 'stop', 'resume']) {
    const named = context({ purse: plan });
    await assert.rejects(run(['purse', action], named.c), /pass --as <key name> or set BERTH_SECRET/);
  }
  const wrong = context({ purse: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ' });
  await assert.rejects(run(['purse', 'stop'], wrong.c), /--purse must be the address of a purse contract/);
});

test('billing a plan contract names the plan by its address and asks for a key before anything is read', async () => {
  const plan = 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A';
  assert.equal(parse(['bill', 'run', '--fixed-plan', plan, '--free-earned']).flags['free-earned'], true);
  const bill = (flags: Record<string, string | boolean>, mode = 'once') =>
    run(['bill', mode], context(flags).c);
  await assert.rejects(bill({ 'fixed-plan': 'pro' }), /a plan is named by the address of its contract/);
  await assert.rejects(bill({ 'fixed-plan': plan }, 'sometimes'), /usage: berth bill once\|run/);
  // A plan contract has its own price and account: the flags of the other biller are refused, not ignored.
  await assert.rejects(bill({ 'fixed-plan': plan, plan: 'pro:5:30d' }), /leave --plan and --merchant out/);
  await assert.rejects(bill({ 'fixed-plan': plan, merchant: '1' }), /leave --plan and --merchant out/);
  await assert.rejects(bill({ 'fixed-plan': plan, url: 'ftp://x', secret: 's' }), /http/);
  await assert.rejects(bill({ 'fixed-plan': plan, url: 'https://x' }), /--secret/);
  await assert.rejects(bill({ 'fixed-plan': plan, purse: 'wallet' }), /--purse must be the address/);
  // Any funded key may bill, but one is needed: without it nothing is asked of the network.
  await assert.rejects(bill({ 'fixed-plan': plan }), /pass --as <key name> or set BERTH_SECRET/);
  await assert.rejects(bill({ 'fixed-plan': plan }, 'run'), /pass --as <key name> or set BERTH_SECRET/);
});

test('asking where a subscription stands needs a price', async () => {
  const { c } = context();
  await assert.rejects(run(['billing', '3', '1'], c), /usage: berth billing <payer-id> <number> --price <x>/);
  await assert.rejects(run(['billing', '3', 'first', '--price', '5'], c), /usage: berth billing/);
});

test('a plan link is checked before anything is read', async () => {
  const link = async (flags: Record<string, string>, plans: string[], message: RegExp) => {
    const made = context(flags);
    made.c.flags.plan = plans;
    await assert.rejects(run(['plan-link'], made.c), message);
  };
  await link({ merchant: '1' }, [], /usage: berth plan-link/);
  await link({ merchant: '1' }, ['pro:5:30d', 'basic:1:30d'], /one plan per link/);
  await link({ merchant: '1' }, ['pro:5'], /a plan is <name>:<price>:<period>/);
  await link({ merchant: '1' }, ['pro:5:whenever'], /the period of plan pro/);
  // Only an account can be subscribed to.
  await link({ merchant: '0' }, ['pro:5:30d'], /--merchant is the id of an account/);
  await link({ merchant: 'inv:1-2' }, ['pro:5:30d'], /--merchant is the id of an account/);
  // The page reads a price with seven decimals and a period of at most ten years.
  await link({ merchant: '1', decimals: '6' }, ['pro:5:30d'], /Stellar assets, which have 7 decimals/);
  await link({ merchant: '1' }, ['pro:5:4000d'], /at most ten years/);
  await link({ merchant: '1' }, [`${'n'.repeat(61)}:5:30d`], /at most 60 characters/);
  await link({ merchant: '1', site: 'shop.example' }, ['pro:5:30d'], /--site must be an http\(s\) address/);
  await link({ merchant: '1', site: 'ftp://shop.example' }, ['pro:5:30d'], /--site must be an http/);
});

test('a plan link is put after the address of the site, whatever that ends in', () => {
  assert.equal(siteBase('https://shop.example'), 'https://shop.example/');
  assert.equal(siteBase('https://shop.example/'), 'https://shop.example/');
  assert.equal(siteBase('https://shop.example/berth'), 'https://shop.example/berth/');
  assert.equal(siteBase('https://shop.example/berth/'), 'https://shop.example/berth/');
  // A file is not a folder: no slash is put after it.
  assert.equal(siteBase('https://shop.example/berth/index.html'), 'https://shop.example/berth/index.html');
  // What follows # or ? is not part of where the site is.
  assert.equal(siteBase('https://shop.example/berth/#/shop'), 'https://shop.example/berth/');
  assert.equal(siteBase('https://shop.example/index.html?x=1#/pay'), 'https://shop.example/index.html');
  assert.equal(siteBase('http://localhost:5173'), 'http://localhost:5173/');
});

test('verify needs a record of the network it is asked about', async () => {
  const { c, dir } = context();
  await assert.rejects(run(['verify', join(dir, 'nothing.json')], c), /no record at .*berth demo/);
  const { writeFileSync } = await import('node:fs');
  const file = join(dir, 'record.json');
  writeFileSync(
    file,
    JSON.stringify({
      network: 'mainnet',
      contract: CONTRACT,
      codeHash: '',
      dropCodeHash: '',
      transactions: [],
      expect: [],
    }),
  );
  await assert.rejects(run(['verify', file], c), /the record is of mainnet/);
});

test('a printed command keeps an argument with a space or a sign of the shell in one piece', () => {
  assert.equal(shellWord('pro:5:2592000'), 'pro:5:2592000');
  assert.equal(shellWord('Team Premium:5:2592000'), "'Team Premium:5:2592000'");
  assert.equal(shellWord('Plan&Plus+:5:60'), "'Plan&Plus+:5:60'");
  assert.equal(shellWord('a "b" $c!:1:60'), `'a "b" $c!:1:60'`);
  assert.equal(shellWord("it's:1:60"), `'it'\\''s:1:60'`);
});

test('the reference record is one verify can check, and a misspelt or missing field is said, not guessed', async () => {
  const { readFileSync } = await import('node:fs');
  const { REFERENCE_RECORD, recordProblems } = await import('../src/verify.js');
  const good = () => JSON.parse(readFileSync(REFERENCE_RECORD, 'utf8'));
  assert.deepEqual(recordProblems(good()), []);
  const changed = (change: (record: any) => void) => {
    const record = good();
    change(record);
    return recordProblems(record);
  };
  const pay = good().transactions.findIndex((one: any) => one.does?.kind === 'pay');
  const call = good().transactions.findIndex((one: any) => one.does?.kind === 'call');
  assert.match(
    changed((r) => (r.transactions[pay].does.via = 'drpo'))[0]!,
    /does\.via is "drpo", expected "w" or "drop"/,
  );
  assert.match(changed((r) => delete r.transactions[pay].does.via)[0]!, /does\.via is missing/);
  assert.match(changed((r) => (r.transactions[pay].does.kind = 'payy'))[0]!, /does\.kind is "payy"/);
  assert.match(changed((r) => (r.transactions[call].does.kind = 'cal'))[0]!, /does\.kind is "cal"/);
  assert.match(changed((r) => delete r.transactions[call].does.fn)[0]!, /does\.fn is missing/);
  assert.match(
    changed((r) => (r.transactions[pay].does.id = 1))[0]!,
    /does\.id is 1, expected an id as text/,
  );
  assert.match(changed((r) => (r.transactions[0].hash = 'abc'))[0]!, /hash is "abc", expected 64 hex digits/);
  assert.match(
    changed((r) => (r.transactions[0].amount = '999'))[0]!,
    /transactions\[0\] has "amount", which is not a field of a record/,
  );
  assert.match(changed((r) => (r.expect[0].check = 'invoce'))[0]!, /expect\[0\]\.check is "invoce"/);
  assert.match(changed((r) => (r.expect[0].status = 'Open'))[0]!, /status is "Open", expected "Paid"/);
  assert.match(changed((r) => delete r.expect[0].id)[0]!, /expect\[0\]\.id is missing/);
  assert.match(changed((r) => (r.contract = 'CABC'))[0]!, /contract is "CABC", expected a contract id/);
  assert.match(changed((r) => delete r.expect)[0]!, /expect is missing, expected a list/);
  // A record may name the token its payments are made in; the USDC record does.
  const usdc = () => JSON.parse(readFileSync(new URL('../usdc.json', import.meta.url), 'utf8'));
  assert.deepEqual(recordProblems(usdc()), []);
  assert.match(recordProblems({ ...usdc(), token: 'USDC' })[0]!, /token is "USDC", expected a contract id/);
  // A record may say that an account is owned by a passkey's contract; the passkey record does.
  const passkey = () => JSON.parse(readFileSync(new URL('../passkey.json', import.meta.url), 'utf8'));
  assert.deepEqual(recordProblems(passkey()), []);
  const owned = (change: (one: any) => void) => {
    const record = passkey();
    change(record.expect.find((one: any) => one.check === 'passkey'));
    return recordProblems(record)[0]!;
  };
  assert.match(
    owned((one) => (one.owner = 'GABC')),
    /owner is "GABC", expected a contract id/,
  );
  assert.match(
    owned((one) => (one.account = '0')),
    /account is "0", expected the id of an account/,
  );
  assert.match(
    owned((one) => (one.key = 'x')),
    /has "key", which is not a field of a record/,
  );
  // A record may say that a merchant account is owned by a plan, and list calls of that plan; the plan record does.
  const plan = () => JSON.parse(readFileSync(new URL('../plan.json', import.meta.url), 'utf8'));
  assert.deepEqual(recordProblems(plan()), []);
  const planned = (change: (record: any, one: any) => void) => {
    const record = plan();
    change(
      record,
      record.expect.find((one: any) => one.check === 'plan'),
    );
    return recordProblems(record)[0]!;
  };
  assert.match(
    planned((_, one) => (one.plan = 'GABC')),
    /plan is "GABC", expected a contract id/,
  );
  assert.match(
    planned((_, one) => (one.price = '1.5')),
    /price is "1.5"/,
  );
  assert.match(
    planned((record) => (record.transactions.find((one: any) => one.does?.of).does.of = 'CABC')),
    /does\.of is "CABC", expected a contract id/,
  );
  // A record may say that a wallet backs an account through a purse, and list calls of that purse; the purse record does.
  const purse = () => JSON.parse(readFileSync(new URL('../purse.json', import.meta.url), 'utf8'));
  assert.deepEqual(recordProblems(purse()), []);
  const backed = (change: (one: any) => void) => {
    const record = purse();
    change(record.expect.find((one: any) => one.check === 'purse'));
    return recordProblems(record)[0]!;
  };
  assert.match(
    backed((one) => (one.purse = 'GABC')),
    /purse is "GABC", expected a contract id/,
  );
  assert.match(
    backed((one) => (one.wallet = one.purse)),
    /wallet is "C[A-Z2-7]{55}", expected a wallet address/,
  );
  assert.match(
    backed((one) => delete one.account),
    /account is missing/,
  );
  assert.match(
    backed((one) => (one.allowance = '1')),
    /has "allowance", which is not a field of a record/,
  );
  assert.ok(purse().transactions.some((one: any) => one.does?.fn === 'fund_and_charge'));
  assert.match(recordProblems([])[0]!, /not an object/);
  assert.match(recordProblems(null)[0]!, /not an object/);
});

test('the record of the standing daily plan names sums that grow, and the job that bills it holds no secret', async () => {
  const { readFileSync } = await import('node:fs');
  const { Keypair } = await import('@stellar/stellar-sdk');
  const { recordProblems } = await import('../src/verify.js');
  const root = new URL('../../../', import.meta.url);
  const daily = () => JSON.parse(readFileSync(new URL('packages/cli/daily-plan.json', root), 'utf8'));
  assert.deepEqual(recordProblems(daily()), []);
  // Both subscribers are billed again every day, so the record names the least each was charged.
  const subscriptions = daily().expect.filter((one: any) => one.check === 'subscription');
  assert.equal(subscriptions.length, 2);
  for (const one of subscriptions) {
    assert.equal(one.standing, true);
    assert.equal(one.active, true);
  }
  assert.equal(daily().expect.filter((one: any) => one.check === 'plan').length, 1);
  assert.equal(daily().expect.filter((one: any) => one.check === 'purse').length, 1);
  assert.ok(daily().transactions.some((one: any) => one.does?.fn === 'bill'));
  assert.ok(daily().transactions.some((one: any) => one.does?.fn === 'fund_and_bill'));
  const changed = (change: (one: any) => void) => {
    const record = daily();
    change(record.expect.find((one: any) => one.check === 'subscription'));
    return recordProblems(record);
  };
  assert.match(changed((one) => (one.standing = 'yes'))[0]!, /standing is "yes", expected true or false/);
  // A record without the word is read as before: the sum has to be exact.
  assert.deepEqual(
    changed((one) => delete one.standing),
    [],
  );
  assert.match(changed((one) => (one.atLeast = '1'))[0]!, /has "atLeast", which is not a field of a record/);

  // The workflow runs the command anyone can run, on a schedule and by hand, and is given nothing secret.
  const workflow = readFileSync(new URL('.github/workflows/daily-bill.yml', root), 'utf8');
  assert.match(workflow, /schedule:\n\s+- cron: '\d+ \d+ \* \* \*'/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /- run: npm ci\n\s+- run: npm run bill:daily/);
  assert.match(workflow, /permissions:\n\s+contents: read/);
  assert.equal(/secrets\.|\benv:/.test(workflow), false);
  const scripts = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).scripts;
  assert.equal(scripts['bill:daily'], 'npm run build && node scripts/daily-bill.mjs');
  // The key it sends with is public on purpose; the address beside it is that key's.
  const key = readFileSync(new URL('scripts/daily-key.mjs', root), 'utf8');
  const address = /address: '(G[A-Z2-7]{55})'/.exec(key)![1]!;
  const secret = /secret: '(S[A-Z2-7]{55})'/.exec(key)![1]!;
  assert.equal(Keypair.fromSecret(secret).publicKey(), address);
  assert.match(key, /public on\s+\* purpose/);
});

test('words of a record cannot pass for lines of the check, and ids that cannot be looked up are refused', async () => {
  const { readFileSync } = await import('node:fs');
  const { REFERENCE_RECORD, recordProblems } = await import('../src/verify.js');
  const good = () => JSON.parse(readFileSync(REFERENCE_RECORD, 'utf8'));
  const changed = (change: (record: any) => void) => {
    const record = good();
    change(record);
    return recordProblems(record);
  };
  const where = (check: string) => good().expect.findIndex((one: any) => one.check === check);
  const pay = good().transactions.findIndex((one: any) => one.does?.kind === 'pay');
  const call = good().transactions.findIndex((one: any) => one.does?.kind === 'call');
  const plain = /expected one line of plain text/;
  // A new line, a colour code or a closing bracket would let the record write lines of its own.
  assert.match(changed((r) => (r.transactions[0].what = 'x\nok    all good'))[0]!, plain);
  assert.match(changed((r) => (r.transactions[0].what = 'x\u001b[2K\rok'))[0]!, plain);
  assert.match(changed((r) => (r.transactions[0].what = 'x] and more'))[0]!, plain);
  assert.match(changed((r) => (r.transactions[0].what = 'x\u2028ok'))[0]!, plain);
  assert.match(changed((r) => (r.transactions[0].what = 'x\u202eko'))[0]!, plain);
  // What is refused is shown with such marks written out, not acted on.
  assert.match(changed((r) => (r.transactions[0].what = 'x\u202eko'))[0]!, /is "x\\u202eko"/);
  assert.match(changed((r) => (r['a\u2028b'] = 1))[0]!, /has "a\\u2028b"/);
  assert.match(changed((r) => (r.transactions[0].what = 'x'.repeat(201)))[0]!, plain);
  assert.match(changed((r) => (r.expect[0].says = 'a\r\nFAIL'))[0]!, plain);
  assert.match(changed((r) => (r.expect[where('invoice')].label = '1-1]'))[0]!, plain);
  assert.match(
    changed((r) => (r.transactions[call].does.fn = 'pay\nok'))[0]!,
    /the name of a contract function/,
  );
  assert.match(changed((r) => (r.network = 'testnet\nok'))[0]!, /expected "testnet" or "mainnet"/);
  // The name of an unknown field is shown as JSON, so it cannot break the line either.
  assert.match(changed((r) => (r['a\nb'] = 1))[0]!, /the record has "a\\nb", which is not a field/);
  // Names every object inherits are not fields of a record.
  assert.match(
    changed((r) => (r.transactions[0].constructor = 1))[0]!,
    /has "constructor", which is not a field/,
  );
  assert.match(changed((r) => (r.toString = 'x'))[0]!, /has "toString", which is not a field/);
  // Ids the contract could not be asked about.
  const huge = (2n ** 64n).toString();
  assert.match(changed((r) => (r.transactions[pay].does.id = huge))[0]!, /does\.id is .*below 2\^64/);
  assert.match(changed((r) => (r.expect[where('drop')].id = huge))[0]!, /below 2\^64/);
  assert.match(changed((r) => (r.expect[where('invoice')].id = '1'))[0]!, /expected the id of an invoice/);
  assert.match(changed((r) => (r.expect[where('rule')].account = huge))[0]!, /expected the id of an account/);
  assert.match(changed((r) => (r.expect[where('rule')].to = '0'))[0]!, /expected the id of an account/);
  assert.match(
    changed((r) => (r.expect[where('subscription')].payer = r.expect[where('invoice')].id))[0]!,
    /expected the id of an account/,
  );
  assert.match(
    changed((r) => (r.expect[where('subscription')].number = 2 ** 32))[0]!,
    /a whole number above zero/,
  );
  // A record that lists nothing claims nothing; one that lists a thing twice would count it twice.
  assert.match(changed((r) => (r.transactions = []))[0]!, /lists no transactions/);
  assert.match(changed((r) => (r.expect = []))[0]!, /says nothing about the state/);
  assert.match(
    changed((r) => r.transactions.push({ what: 'again', hash: r.transactions[0].hash }))[0]!,
    /transactions\[\d+\] is the same as transactions\[0\]/,
  );
  assert.match(
    changed((r) => r.expect.push({ ...r.expect[0], says: 'in other words' }))[0]!,
    /expect\[\d+\] is the same as expect\[0\]/,
  );
});

test('a number from a flag is digits only and fits the contract, and a broken key or settings file is named', async () => {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const number = (value: string, least?: number) => context({ n: value }).c.number('n', undefined, least);
  assert.equal(number('17'), 17);
  assert.equal(number('4294967295'), 4294967295);
  for (const bad of ['', '1e3', '0x10', '-1', '1.5', ' 5', '4294967296', '99999999999']) {
    assert.throws(() => number(bad), /--n must be a whole number from 0 to 4294967295/, bad);
  }
  assert.throws(() => number('0', 1), /from 1 to/);
  const { c, dir } = context();
  assert.throws(
    () => new Context({ dir }, { BERTH_SECRET: 'garbage' }).signer(),
    /BERTH_SECRET is not a secret key/,
  );
  mkdirSync(join(dir, 'keys'), { recursive: true });
  writeFileSync(join(dir, 'keys', 'broken.secret'), 'x\n');
  assert.throws(() => c.loadKey('broken'), /does not hold a secret key/);
  for (const text of ['{', '"x"', '[]']) {
    writeFileSync(join(dir, 'config.json'), text);
    assert.throws(() => new Context({ dir }), /is not a settings file/);
  }
});

test('what a read answers when the contract is not Berth is told apart from other failures', () => {
  assert.ok(notBerth(new Error('Transaction simulation failed: "HostError: Error(Storage, MissingValue)"')));
  assert.ok(notBerth(new Error('HostError: Error(Value, InvalidInput)')));
  assert.ok(notBerth(new Error('HostError: Error(WasmVm, MissingValue)')));
  assert.ok(notBerth(new Error('Could not obtain contract instance from server')));
  assert.ok(!notBerth(new Error('HostError: Error(Contract, #13)')));
  assert.ok(!notBerth(new Error('fetch failed')));
});

test('every type a notice can have is an event the contract writes, and notify refuses any other', async () => {
  const { readFileSync } = await import('node:fs');
  const { DEFAULT_TYPES, EVENT_TYPES } = await import('@berth/attester');
  const source = readFileSync(new URL('../../../contracts/berth/src/events.rs', import.meta.url), 'utf8');
  const written = [...source.matchAll(/#\[contractevent\]\s*(?:#\[[^\]]*\]\s*)*pub struct (\w+)/g)].map(
    (match) => match[1]!.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase(),
  );
  assert.deepEqual([...EVENT_TYPES].sort(), written.sort());
  for (const type of DEFAULT_TYPES) assert.ok(EVENT_TYPES.includes(type), type);
  const { c } = context({ url: 'http://localhost:9/hook', secret: 's', types: 'invoice_paid,nonsense' });
  await assert.rejects(
    run(['notify', 'once'], c),
    /--types names "nonsense", which the contract never writes/,
  );
});

test('a guardian key is made, kept and signs with no network', async () => {
  const { c, lines, dir } = context();
  await run(['guardian', 'new', 'vault'], c);
  const file = join(dir, 'keys', 'vault.guardian');
  assert.match(readFileSync(file, 'utf8'), /^[0-9a-f]{64}\n$/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const key = c.loadGuardian('vault');
  assert.match(lines[0]!, new RegExp(guardianKeyHash(key.publicKey)));
  await assert.rejects(run(['guardian', 'new', 'vault'], c), /already exists/);
  await assert.rejects(run(['guardian', 'new', '../x'], c), /not a usable key name/);
  assert.throws(() => c.loadGuardian('nobody'), /no guardian key named "nobody"/);
  writeFileSync(join(dir, 'keys', 'broken.guardian'), 'not a key\n');
  assert.throws(() => c.loadGuardian('broken'), /does not hold a guardian key/);

  // With the number given, signing asks nothing of the network: this context has no server to ask.
  const sign = async (flags: Record<string, string>, words: string[]) => {
    const made = new Context(
      { dir, contract: CONTRACT, json: true, guardian: 'vault', ...flags },
      {},
      (line) => lines.push(line),
    );
    lines.length = 0;
    await run(['guardian', 'sign', ...words], made);
    return JSON.parse(lines.join('\n')) as { nonce: number; proof: string; contract: string };
  };
  const message = (action: GuardianAction, nonce: number, payload: Uint8Array) =>
    guardianMessage({
      networkPassphrase: TESTNET.networkPassphrase,
      contractId: CONTRACT,
      action,
      nonce,
      payload,
    });
  const code = 'ab'.repeat(32);
  const upgrade = await sign({ nonce: '7' }, ['upgrade', code]);
  assert.equal(upgrade.nonce, 7);
  const proof = decodeGuardianProof(upgrade.proof);
  assert.equal(guardianKeyHash(proof.key), guardianKeyHash(key.publicKey));
  assert.ok(
    verifyGuardianSignature(
      proof.key,
      message(GuardianAction.Upgrade, 7, upgradePayload(code)),
      proof.signature,
    ),
  );
  assert.ok(
    !verifyGuardianSignature(
      proof.key,
      message(GuardianAction.Upgrade, 8, upgradePayload(code)),
      proof.signature,
    ),
  );

  const admin = 'GBE4RY3K42ERGOBZWMIQVQNT4WCL3MJUGOOATWFOOUHQWIREZ2462YSN';
  const recover = decodeGuardianProof((await sign({ nonce: '0' }, ['recover', admin])).proof);
  assert.ok(
    verifyGuardianSignature(
      recover.key,
      message(GuardianAction.Recover, 0, recoverPayload(admin)),
      recover.signature,
    ),
  );

  const removal = decodeGuardianProof((await sign({ nonce: '2' }, ['set', 'none'])).proof);
  assert.ok(
    verifyGuardianSignature(
      removal.key,
      message(GuardianAction.SetGuardian, 2, setGuardianPayload(null, 0)),
      removal.signature,
    ),
  );
  const swap = decodeGuardianProof((await sign({ nonce: '2', delay: '50' }, ['set', 'vault'])).proof);
  assert.ok(
    verifyGuardianSignature(
      swap.key,
      message(GuardianAction.SetGuardian, 2, setGuardianPayload(key.publicKey, 50)),
      swap.signature,
    ),
  );

  // To a file, for the machine that sends.
  const out = join(dir, 'proof.txt');
  const made = new Context({ dir, contract: CONTRACT, guardian: 'vault', nonce: '1', out }, {}, (line) =>
    lines.push(line),
  );
  lines.length = 0;
  await run(['guardian', 'sign', 'upgrade', code], made);
  assert.match(lines.join('\n'), /signed for replacing the code with abab/);
  assert.equal(decodeGuardianProof(readFileSync(out, 'utf8')).signature.length, 3309);

  await assert.rejects(sign({ nonce: '1' }, ['upgrade', 'abcd']), /32 bytes/);
  await assert.rejects(sign({ nonce: '1' }, ['recover', 'nobody']), /neither an address/);
  await assert.rejects(sign({ nonce: '1' }, ['destroy', 'x']), /usage: berth guardian sign/);
  await assert.rejects(sign({ nonce: 'x' }, ['upgrade', code]), /--nonce must be a whole number/);
  await assert.rejects(run(['guardian', 'sign', 'upgrade', code], c), /needs --guardian/);
  await assert.rejects(run(['guardian', 'dance'], c), /usage: berth guardian/);
  await assert.rejects(run(['recover', 'dance'], c), /usage: berth recover/);
});

test('a fee limit is read in XLM from the flag or the environment, and a wrong one is refused', () => {
  assert.equal(context().c.maxFee, undefined, 'none unless asked for');
  assert.equal(context({ 'max-fee': '0.05' }).c.maxFee, 500_000n);
  const dir = mkdtempSync(join(tmpdir(), 'berth-cli-'));
  const fromEnv = new Context({ dir, contract: CONTRACT }, { BERTH_MAX_FEE: '2' }, () => {});
  assert.equal(fromEnv.maxFee, 20_000_000n);
  const both = new Context({ dir, contract: CONTRACT, 'max-fee': '1' }, { BERTH_MAX_FEE: '2' }, () => {});
  assert.equal(both.maxFee, 10_000_000n, 'the flag wins');
  assert.throws(() => context({ 'max-fee': 'abc' }).c.maxFee, UsageError);
  assert.throws(() => context({ 'max-fee': '0' }).c.maxFee, /more than zero/);
  assert.throws(() => context({ 'max-fee': '-1' }).c.maxFee, UsageError);
  assert.ok(KNOWN_FLAGS.has('max-fee'));
});

// The README and the list of deployments are prose; these hold them to the records `berth verify` checks.
const page = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const recorded = (name: string) =>
  JSON.parse(readFileSync(new URL(`../${name}.json`, import.meta.url), 'utf8')) as {
    contract: string;
    codeHash: string;
    transactions: { hash: string }[];
    expect: { check: string; purse?: string; plan?: string }[];
  };

test('the README names the contracts and the code the records are checked against', () => {
  const readme = page('README.md');
  const testnet = recorded('reference');
  const mainnet = recorded('mainnet');
  // Every contract id the README gives is one of the two deployments, and both are given.
  const named = new Set(readme.match(/\bC[A-Z2-7]{55}\b/g) ?? []);
  assert.deepEqual([...named].sort(), [testnet.contract, mainnet.contract].sort());
  assert.ok(readme.includes(`explorer/testnet/contract/${testnet.contract}`));
  assert.ok(readme.includes(`explorer/public/contract/${mainnet.contract}`));
  // It says that both run the same code, and gives its hash.
  assert.equal(testnet.codeHash, mainnet.codeHash);
  assert.deepEqual(readme.match(/\b[0-9a-f]{64}\b/g), [testnet.codeHash]);
  // The section links it gives into the list exist there.
  const list = page('docs/DEPLOYMENTS.md');
  const anchors = new Set(
    [...list.matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
      title!
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, '')
        .replace(/ /g, '-'),
    ),
  );
  const links = [...readme.matchAll(/docs\/DEPLOYMENTS\.md#([a-z0-9-]+)/g)].map(([, anchor]) => anchor!);
  assert.ok(links.length >= 6);
  for (const anchor of links) assert.ok(anchors.has(anchor), `docs/DEPLOYMENTS.md has no section ${anchor}`);
});

test('the list of deployments links every recorded transaction, and no transaction that is in no record', () => {
  const list = page('docs/DEPLOYMENTS.md');
  const linked = (network: string) =>
    new Set(
      [...list.matchAll(new RegExp(`explorer/${network}/tx/([0-9a-f]{64})`, 'g'))].map(([, hash]) => hash!),
    );
  const onTestnet = linked('testnet');
  const onMainnet = linked('public');
  const known = new Set<string>();
  for (const name of ['reference', 'usdc', 'passkey', 'plan', 'purse', 'plan-biller', 'daily-plan']) {
    const record = recorded(name);
    assert.ok(list.includes(record.contract), `${name}: the list does not name its contract`);
    for (const { hash } of record.transactions) {
      known.add(hash);
      assert.ok(onTestnet.has(hash), `${name}: transaction ${hash} is not in the list`);
    }
  }
  // The run in USDC with a passkey is told in a sentence that links two of its transactions.
  for (const { hash } of recorded('passkey-usdc').transactions) known.add(hash);
  for (const hash of onTestnet) assert.ok(known.has(hash), `the list links ${hash}, which no record has`);
  const mainnet = recorded('mainnet');
  // The plan on mainnet has a record once scripts/mainnet-plan.mjs has made it; the list then links its transactions too.
  const planned = existsSync(new URL('../mainnet-plan.json', import.meta.url));
  const onMainnetRecorded = [
    ...mainnet.transactions,
    ...(planned ? recorded('mainnet-plan').transactions : []),
  ];
  for (const { hash } of onMainnetRecorded) {
    assert.ok(onMainnet.has(hash), `mainnet: transaction ${hash} is not in the list`);
  }
  // On mainnet the list also links the two uploads of code, which create no contract and are in no record.
  // It links as well the five transactions of the one run of the mainnet page with a wallet extension, which
  // made no deployment and are in no record.
  const walletRun = [
    '674785e5e40b03cda53b0d9780741b937bbd3a803fe3c5bfe79d9a7d3861d641',
    '1470be64480ef199ef346c506b7eed96b0414c267525410577a8cd42b1bf9531',
    '8ca9a9170f79ea51853112aa158c08b866e6f789eae5f17e49ba0951b518f5e0',
    'e74eea0df88c9a20bdb621c5dcb3f17906ac6a333f8ce2d17a571c6f365c2364',
    '77ca97151f4b8aebbe3acc88eb5351af6053824f16be6ed0a8b832048dd5ad61',
  ];
  for (const hash of walletRun) assert.ok(onMainnet.has(hash), `the wallet run: ${hash} is not in the list`);
  const extra = [...onMainnet].filter(
    (hash) => !onMainnetRecorded.some((one) => one.hash === hash) && !walletRun.includes(hash),
  );
  assert.equal(extra.length, 2);
  // The passage about the plan on mainnet says there is none exactly as long as there is no record of one.
  assert.equal(/No plan is on mainnet yet/.test(list), !planned);
  if (planned) {
    const plan = recorded('mainnet-plan');
    assert.equal(plan.contract, mainnet.contract);
    const there = plan.expect.find((one) => one.check === 'plan');
    assert.ok(there?.plan && list.includes(there.plan), 'the list does not name the plan on mainnet');
  }
  // The purse the list names is the one the record checks.
  const purse = recorded('purse').expect.find((one) => one.check === 'purse')?.purse;
  assert.ok(purse && list.includes(purse));
});
