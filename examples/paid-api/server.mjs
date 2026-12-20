// A paid API in one file: every call costs a fixed price, taken from a
// subscription whose limit the caller set. The caller signs nothing per
// call and can never be charged more than it allowed.
//
//   BERTH_CONTRACT=C...  BERTH_SECRET=S...  MERCHANT_ACCOUNT=1  node server.mjs
//
// BERTH_SECRET is the key that owns the merchant account. It only ever
// signs `charge`, and the contract refuses any charge above the limit.
import http from 'node:http';
import { Keypair } from '@stellar/stellar-sdk';
import { Berth, BerthError, NotSentError, TESTNET, fromUnits, nativeToken, toUnits } from '@berth/sdk';

if (!process.env.BERTH_CONTRACT || !process.env.BERTH_SECRET) {
  console.error('set BERTH_CONTRACT and BERTH_SECRET, see README.md');
  process.exit(1);
}
const PORT = Number(process.env.PORT ?? 8787);
const PRICE = toUnits(process.env.PRICE ?? '0.05');
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 15_000);
/** How long a charge whose answer was lost is watched for: a sent transaction stays valid five minutes. */
const LOST_ANSWER_MS = Number(process.env.LOST_ANSWER_MS ?? 310_000);
const MERCHANT = BigInt(process.env.MERCHANT_ACCOUNT ?? '1');
const TOKEN = nativeToken(TESTNET);
const berth = new Berth({ contractId: process.env.BERTH_CONTRACT, network: TESTNET }).as(
  Keypair.fromSecret(process.env.BERTH_SECRET),
);

/**
 * What each subscription owes for calls already served, under its canonical
 * name `payer/number`: `open` waits for the next charge, `flying` is in a
 * charge that has been sent and not settled yet. `busy` is that charge, for
 * a request to wait on; `round` counts charges, so a request can tell that
 * what it read from the ledger is from before one.
 */
const owed = new Map();
const book = (name) =>
  owed.get(name) ?? owed.set(name, { open: 0n, flying: 0n, busy: undefined, round: 0 }).get(name);
/** Everything one paying account owes across its subscriptions. */
const owedBy = (payer) => {
  let sum = 0n;
  for (const [name, entry] of owed) {
    if (name.startsWith(`${payer}/`)) sum += entry.open + entry.flying;
  }
  return sum;
};

/** Account owners, remembered briefly so a flood of bad proofs costs few reads. */
const owners = new Map();
async function ownerOf(payer) {
  const known = owners.get(payer);
  if (known && known.until > Date.now()) return known.owner;
  const account = await berth.account(payer);
  if (owners.size > 10_000) owners.clear();
  owners.set(payer, { owner: account?.owner, until: Date.now() + 30_000 });
  return account?.owner;
}

const offer = {
  error: 'payment required',
  accepts: [
    {
      scheme: 'berth-subscription',
      network: 'stellar-testnet',
      contract: berth.contractId,
      merchant: MERCHANT.toString(),
      token: TOKEN,
      pricePerCall: PRICE.toString(),
      how:
        'Open an account in the contract, put money in it, and subscribe to the merchant account with ' +
        'a limit you choose. Then send x-berth-subscription: <account>/<number> and ' +
        'x-berth-proof: <unix seconds>.<signature by the account owner of "berth-api:<account>/<number>:<unix seconds>", hex>.',
    },
  ],
};

/** Who is calling, or a reason to refuse. Nothing here trusts the caller. */
async function identify(request) {
  const [time, signature] = String(request.headers['x-berth-proof'] ?? '').split('.');
  const match = /^(\d{1,10})\/(\d{1,10})$/.exec(String(request.headers['x-berth-subscription'] ?? ''));
  if (!match || !time || !signature) return { refuse: offer };
  if (!/^\d{1,12}$/.test(time) || !/^[0-9a-f]{128}$/i.test(signature)) {
    return { refuse: { error: 'the proof is malformed' } };
  }
  if (Math.abs(Date.now() / 1000 - Number(time)) > 60) return { refuse: { error: 'the proof is too old' } };
  const payer = BigInt(match[1]);
  const number = Number(match[2]);
  // One name per subscription: "01/1" and "1/1" are counted together.
  const name = `${payer}/${number}`;
  const owner = await ownerOf(payer);
  if (!owner) return { refuse: { error: 'no such subscription' } };
  let signed = false;
  try {
    signed = Keypair.fromPublicKey(owner).verify(
      Buffer.from(`berth-api:${name}:${time}`),
      Buffer.from(signature, 'hex'),
    );
  } catch {
    // Not a key that signs this way.
  }
  if (!signed) return { refuse: { error: 'the proof is not signed by the account owner' } };
  const subscription = await berth.subscription(payer, number);
  if (!subscription) return { refuse: { error: 'no such subscription' } };
  if (subscription.merchant !== MERCHANT || subscription.token !== TOKEN) {
    return { refuse: { error: 'that subscription pays someone else' } };
  }
  return { name, payer, number };
}

const server = http.createServer(async (request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  try {
    if (request.url !== '/fact') return send(404, { error: 'try GET /fact' });
    const caller = await identify(request);
    if (caller.refuse) return send(402, caller.refuse);
    const entry = book(caller.name);
    let room;
    let balance;
    for (;;) {
      // A charge on its way changes what the ledger says. Wait for it, and
      // read again if one started while we were reading: a number from
      // before a charge must never be weighed against the book after it.
      while (entry.busy) await entry.busy;
      const round = entry.round;
      // What the contract would still let us take under this subscription,
      // and what the account holds for all of its subscriptions together.
      [room, balance] = await Promise.all([
        berth.chargeable(caller.payer, caller.number),
        berth.balance(caller.payer, TOKEN),
      ]);
      if (entry.round === round && !entry.busy) break;
    }
    // From here to the end nothing is awaited, so the check and the entry
    // on the book are one step: calls arriving together cannot share room.
    const mine = entry.open + entry.flying + PRICE;
    if (mine > room || owedBy(caller.payer) + PRICE > balance) {
      return send(402, { ...offer, error: 'the limit you set is used up, or your account is empty' });
    }
    entry.open += PRICE;
    send(200, {
      fact: FACTS[Math.floor(Math.random() * FACTS.length)],
      charged: fromUnits(PRICE),
      leftThisPeriod: fromUnits(room - mine),
    });
  } catch (error) {
    send(500, { error: String(error?.message ?? error) });
  }
});

/** Takes what was served since the last round: one transaction per subscription. */
async function settle() {
  for (const [name, entry] of [...owed]) {
    if (entry.open === 0n) {
      if (entry.flying === 0n && !entry.busy) owed.delete(name);
      continue;
    }
    let done;
    entry.busy = new Promise((resolve) => (done = resolve));
    entry.round += 1;
    try {
      await chargeOne(name, entry);
    } finally {
      entry.flying = 0n;
      entry.round += 1;
      entry.busy = undefined;
      done();
    }
  }
}

async function chargeOne(name, entry) {
  const payer = BigInt(name.split('/')[0]);
  const number = Number(name.split('/')[1]);
  let amount = entry.open;
  entry.open = 0n;
  entry.flying = amount;
  let before;
  try {
    before = (await berth.subscription(payer, number))?.charged_total;
    try {
      const sent = await berth.charge(payer, number, amount);
      return console.log(`charged ${fromUnits(amount)} XLM under ${name}  ${sent.hash}`);
    } catch (error) {
      if (!(error instanceof BerthError) || error.errorName !== 'LimitExceeded') throw error;
      // More was served than can be taken now. Take what the ledger still allows.
      const room = await berth.chargeable(payer, number);
      if (room <= 0n) throw error;
      console.log(`only ${fromUnits(room)} of ${fromUnits(amount)} XLM can be taken under ${name}`);
      amount = room;
      const sent = await berth.charge(payer, number, amount);
      return console.log(`charged ${fromUnits(amount)} XLM under ${name}  ${sent.hash}`);
    }
  } catch (error) {
    if (error instanceof BerthError) {
      // The contract refused: cancelled or emptied in the meantime. Those calls were free.
      return console.log(`could not charge ${fromUnits(amount)} XLM under ${name}: ${error.errorName}`);
    }
    if (error instanceof NotSentError) {
      // The network did not take the charge at all, after several tries: it
      // is in no queue, so there is nothing to watch for. Next round.
      entry.open += amount;
      return console.log(
        `charge of ${fromUnits(amount)} XLM under ${name} waits for the next round: ${error.message}`,
      );
    }
    // The answer was lost. The charge may still be applied in the next
    // ledgers, so watch the ledger before deciding either way.
    if (await landed(payer, number, before, amount)) {
      return console.log(`charged ${fromUnits(amount)} XLM under ${name} (the answer was lost)`);
    }
    entry.open += amount;
    console.log(`charge of ${fromUnits(amount)} XLM under ${name} postponed: ${error?.message ?? error}`);
  }
}

/**
 * After a charge whose answer never came: did the ledger take it anyway?
 * A transaction that was sent can still be applied for as long as it is
 * valid, so the ledger is watched for that long. When it cannot be told,
 * the charge counts as taken, so nobody pays twice.
 */
async function landed(payer, number, before, amount) {
  if (before === undefined) return false;
  for (let waited = 0; waited <= LOST_ANSWER_MS; waited += 5_000) {
    try {
      const now = (await berth.subscription(payer, number))?.charged_total;
      if (now === undefined || now >= before + amount) return true;
    } catch {
      if (waited + 5_000 > LOST_ANSWER_MS) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  return false;
}

const FACTS = [
  'A Stellar ledger closes about every five seconds.',
  'A muxed contract address carries a 64-bit id next to the contract.',
  'One stroop is a ten-millionth of a lumen.',
];

let settling = Promise.resolve();
const timer = setInterval(() => (settling = settling.then(settle)), SETTLE_MS);
server.listen(PORT, () => console.log(`paid API on :${PORT}, ${fromUnits(PRICE)} XLM per call`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    clearInterval(timer);
    server.close();
    await settling.then(settle);
    process.exit(0);
  });
}
