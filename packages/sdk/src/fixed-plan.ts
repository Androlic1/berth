import { Buffer } from 'buffer';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { StrKey } from '@stellar/stellar-sdk';
import { contractCodeHash } from './deploy.js';
import { allowOnlyCode, contractCreatedBy } from './envelope.js';
import { NotSentError, WrongSignerError, rethrow } from './errors.js';
import { rpcServer, INCLUSION_FEE, type Network } from './networks.js';
import { send, signatureValue, type PasskeySign } from './passkey.js';

/**
 * A plan the merchant cannot break (contracts/plan). The plan contract owns
 * the merchant account in Berth, so the merchant has no way to charge but
 * through it: exactly the price, once a period, with a time in which the
 * subscriber can take the latest charge back, a pause, and price rises only
 * after notice. A charge is earned second by second over the period it pays
 * for: a subscriber who cancels gets the unused share back without asking,
 * and the merchant can take out only what was earned. Anyone can send the
 * transaction that bills.
 */
export interface FixedPlanTerms {
  /** The Berth contract the plan bills through. */
  berth: string;
  /** The merchant account in it; the plan contract is its owner. */
  account: bigint;
  token: string;
  /** Who announces prices and takes the income out. Never who charges. */
  merchant: string;
  price: bigint;
  periodSeconds: number;
  trialSeconds: number;
  /** How long after a charge the subscriber can undo it. */
  undoSeconds: number;
  /** How long before a higher price can be charged. */
  noticeSeconds: number;
  maxPauseSeconds: number;
  /** A higher price that has been announced, and the Unix time it holds from. */
  nextPrice?: bigint;
  nextFrom?: number;
  closed: boolean;
  /** How many charges one paying account can undo whole; after that it is refunded by time only. */
  maxUndos: number;
}

/** What the plan remembers about one subscription. */
export interface FixedPlanBill {
  /** The latest charge, and the Unix time it was made. 0 before the first. */
  amount: bigint;
  at: number;
  /** Whether part of that charge is still set aside: it can be undone, or pays for time not yet passed. */
  held: boolean;
  pausedUntil: number;
  /** How much of that charge has been freed for the merchant. */
  released: bigint;
  /** The Unix time the period it pays for began; the next charge is due one period later. */
  from: number;
  /** Whether it can be taken back whole within the plan's time to undo. */
  undoable: boolean;
}

/**
 * What the plan has done since it was made. Only the contract's own
 * functions change these numbers, each when it does the thing counted.
 */
export interface FixedPlanRecord {
  /** The Unix time the plan was made. */
  since: number;
  charges: number;
  charged: bigint;
  /** Charges taken back whole within the time to undo. */
  undone: number;
  /** Subscriptions cancelled with part of a charge returned. */
  cancelled: number;
  /** Everything returned to subscribers, by undoing and by cancelling. */
  refunded: bigint;
  priceRises: number;
  priceCuts: number;
}

/** What the plan remembers about one paying account across all its subscriptions here. */
export interface FixedPlanPayer {
  /** The Unix time its one trial began. */
  trialFrom: number;
  /** How many charges it has undone. */
  undos: number;
}

/**
 * What a cancellation at `now` returns of a charge: all of it while it can
 * be undone, afterwards the share that pays for the rest of its period,
 * rounded up. The contract's own arithmetic, for a page that counts it down
 * between two reads of the ledger.
 */
export function fixedPlanRefundAt(
  terms: Pick<FixedPlanTerms, 'periodSeconds' | 'undoSeconds'>,
  bill: FixedPlanBill,
  now: number,
): bigint {
  if (!bill.held) return 0n;
  if (bill.undoable && now < bill.at + terms.undoSeconds) return bill.amount;
  const passed = Math.max(0, now - bill.from);
  if (passed >= terms.periodSeconds) return 0n;
  return bill.amount - (bill.amount * BigInt(passed)) / BigInt(terms.periodSeconds);
}

/** The plan's own refusals, as contracts/plan numbers them. */
export const FIXED_PLAN_ERRORS: Record<number, string> = {
  101: 'BadTerms',
  102: 'NotThisPlan',
  103: 'NotDue',
  104: 'Paused',
  105: 'NothingToUndo',
  106: 'TooLate',
  107: 'FloatTooLow',
  108: 'HeldBack',
  109: 'Closed',
  110: 'PauseTooLong',
  111: 'TooEarly',
  112: 'UndoUsed',
};

/** A refusal by the plan contract itself. Berth's own refusals stay `BerthError`. */
export class FixedPlanError extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
  ) {
    super(`${reason} (plan error ${code})`);
    this.name = 'FixedPlanError';
  }
}

export function refused(error: unknown): never {
  const text = error instanceof Error ? error.message : JSON.stringify(error);
  const match = /Error\(Contract, #(\d+)\)/.exec(text);
  const code = match ? Number(match[1]) : 0;
  if (FIXED_PLAN_ERRORS[code]) throw new FixedPlanError(code, FIXED_PLAN_ERRORS[code]!);
  return rethrow(error);
}

/** Who can authorize a call: a wallet's key, or a passkey with the account contract it signs for. */
export type PlanSigner = Keypair | { account: string; sign: PasskeySign };

const u64 = (value: bigint | number) => nativeToScVal(BigInt(value), { type: 'u64' });
const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });

/** Sends one call of the plan contract; `payer` pays the fee, `signer` authorizes if the call asks someone. */
function call(
  network: Network,
  plan: string,
  payer: Keypair,
  name: string,
  args: xdr.ScVal[],
  signer?: PlanSigner,
): Promise<{ hash: string; returned?: xdr.ScVal }> {
  return callContract(network, plan, payer, name, args, signer, refused);
}

/** Reads from the plan contract without sending anything. */
function read(network: Network, plan: string, name: string, args: xdr.ScVal[] = []): Promise<unknown> {
  return readContract(network, plan, name, args, refused);
}

/**
 * Sends one call of a contract that stands beside Berth. `payer` pays the
 * fee, `signer` authorizes if the call asks someone, and `refused` turns a
 * refusal into the error of the contract it came from.
 */
export async function callContract(
  network: Network,
  contract: string,
  payer: Keypair,
  name: string,
  args: xdr.ScVal[],
  signer: PlanSigner | undefined,
  refused: (error: unknown) => never,
): Promise<{ hash: string; returned?: xdr.ScVal }> {
  const who = signer instanceof Keypair ? signer.publicKey() : signer?.account;
  try {
    return await send(
      network,
      payer,
      (auth) => Operation.invokeContractFunction({ contract, function: name, args, auth }),
      async (entries, latestLedger) => {
        const signed: xdr.SorobanAuthorizationEntry[] = [];
        for (const entry of entries) {
          const credentials = entry.credentials;
          const mine =
            signer !== undefined &&
            credentials.type !== 'sorobanCredentialsSourceAccount' &&
            credentials.type !== 'sorobanCredentialsAddressWithDelegates' &&
            Address.fromScAddress(credentials.value.address).toString() === who;
          if (!mine) {
            signed.push(entry);
            continue;
          }
          signed.push(
            signer instanceof Keypair
              ? await authorizeEntry(entry, signer, latestLedger + 60, network.networkPassphrase)
              : await authorizeEntry(
                  entry,
                  async (_, payload) => ({
                    signatureScVal: signatureValue(await signer.sign(payload)),
                    address: signer.account,
                  }),
                  latestLedger + 60,
                  network.networkPassphrase,
                  signer.account,
                ),
          );
        }
        return signed;
      },
    );
  } catch (error) {
    return refused(error);
  }
}

/** Reads from a contract that stands beside Berth without sending anything. */
export async function readContract(
  network: Network,
  contract: string,
  name: string,
  args: xdr.ScVal[],
  refused: (error: unknown) => never,
): Promise<unknown> {
  // A simulation is never submitted, so its source account does not have to exist.
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(new Contract(contract).call(name, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer(network).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return refused(new Error(sim.error));
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result)
    throw new Error(`could not read ${name} of ${contract}`);
  return scValToNative(sim.result.retval);
}

/**
 * Makes a plan. The contract opens the merchant account in `berth` for
 * itself and fixes the terms; `merchant` is the address that will announce
 * prices and take the income out. `wasmHash` is contracts/plan as uploaded
 * to the network, `salt` any 32 bytes. Returns the plan's address.
 */
export async function deployFixedPlan(options: {
  network: Network;
  payer: Keypair;
  wasmHash: string;
  salt: Uint8Array;
  berth: string;
  token: string;
  merchant: string;
  price: bigint;
  periodSeconds: number;
  trialSeconds?: number;
  undoSeconds?: number;
  noticeSeconds?: number;
  maxPauseSeconds?: number;
  /** How many charges one paying account can undo whole. 1 when left out. */
  maxUndos?: number;
}): Promise<{ plan: string; hash: string }> {
  const { network, payer } = options;
  if (options.salt.length !== 32) throw new Error('a plan needs a 32-byte salt');
  // The contract refuses these in its constructor, where the network gives no reason; said here instead.
  if (
    options.price <= 0n ||
    options.periodSeconds <= 0 ||
    (options.undoSeconds ?? 0) > options.periodSeconds
  ) {
    throw new FixedPlanError(101, FIXED_PLAN_ERRORS[101]!);
  }
  const plan = contractCreatedBy(network, payer.publicKey(), Buffer.from(options.salt).toString('hex'));
  try {
    const { hash } = await send(network, payer, () =>
      Operation.createCustomContract({
        address: Address.fromString(payer.publicKey()),
        wasmHash: Buffer.from(options.wasmHash, 'hex'),
        salt: Buffer.from(options.salt),
        constructorArgs: makingArgs(options),
      }),
    );
    return { plan, hash };
  } catch (error) {
    return refused(error);
  }
}

/** The terms a plan is made with; what is left out is zero, and one undo per paying account. */
export interface FixedPlanMaking {
  /** The Berth contract the plan opens its merchant account in. */
  berth: string;
  token: string;
  /** The address that will announce prices and take the income out. */
  merchant: string;
  price: bigint;
  periodSeconds: number;
  trialSeconds?: number;
  undoSeconds?: number;
  noticeSeconds?: number;
  maxPauseSeconds?: number;
  maxUndos?: number;
}

const makingArgs = (terms: FixedPlanMaking): xdr.ScVal[] => [
  new Address(terms.berth).toScVal(),
  new Address(terms.token).toScVal(),
  new Address(terms.merchant).toScVal(),
  i128(terms.price),
  u64(terms.periodSeconds),
  u64(terms.trialSeconds ?? 0),
  u64(terms.undoSeconds ?? 0),
  u64(terms.noticeSeconds ?? 0),
  u64(terms.maxPauseSeconds ?? 0),
  u32(terms.maxUndos ?? 1),
];

/**
 * Builds the transaction that makes a plan, for a wallet to sign: the
 * merchant needs no key on a server to bind itself. `from` is the `G...`
 * address that signs and pays; the plan's address follows from it and
 * `salt`, and is returned with the unsigned transaction. Simulated first,
 * so terms the contract would refuse fail here, before a wallet is asked.
 */
export async function buildFixedPlanDeploy(
  options: {
    network: Network;
    from: string;
    wasmHash: string;
    salt: Uint8Array;
    validFor?: number;
    onlyCode?: string[];
  },
  terms: FixedPlanMaking,
): Promise<{ xdr: string; plan: string }> {
  const { network, from } = options;
  if (options.salt.length !== 32) throw new Error('a plan needs a 32-byte salt');
  if (terms.price <= 0n || terms.periodSeconds <= 0 || (terms.undoSeconds ?? 0) > terms.periodSeconds) {
    throw new FixedPlanError(101, FIXED_PLAN_ERRORS[101]!);
  }
  const server = rpcServer(network);
  let source: Account;
  try {
    source = await server.getAccount(from);
  } catch {
    throw new NotSentError(
      `the signing account could not be read from ${network.name}: it may never have held XLM. Nothing was sent`,
    );
  }
  const tx = new TransactionBuilder(source, {
    fee: INCLUSION_FEE,
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(
      Operation.createCustomContract({
        address: Address.fromString(from),
        wasmHash: Buffer.from(options.wasmHash, 'hex'),
        salt: Buffer.from(options.salt),
        constructorArgs: makingArgs(terms),
      }),
    )
    .setTimeout(options.validFor ?? 120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return refused(new Error(sim.error));
  if (rpc.Api.isSimulationRestore(sim)) {
    throw new NotSentError(
      'part of what this call touches has been archived by the network and must be restored first. Nothing was sent',
    );
  }
  const built = rpc.assembleTransaction(tx, sim).build().toXDR();
  if (options.onlyCode) allowOnlyCode(built, options.onlyCode);
  return { xdr: built, plan: contractCreatedBy(network, from, Buffer.from(options.salt).toString('hex')) };
}

/** The plan's terms as they stand now. */
export async function fixedPlanTerms(network: Network, plan: string): Promise<FixedPlanTerms> {
  const raw = (await read(network, plan, 'terms')) as Record<string, unknown>;
  const nextFrom = Number(raw.next_from as bigint);
  return {
    berth: raw.berth as string,
    account: raw.account as bigint,
    token: raw.token as string,
    merchant: raw.merchant as string,
    price: raw.price as bigint,
    periodSeconds: Number(raw.period as bigint),
    trialSeconds: Number(raw.trial as bigint),
    undoSeconds: Number(raw.window as bigint),
    noticeSeconds: Number(raw.notice as bigint),
    maxPauseSeconds: Number(raw.max_pause as bigint),
    ...(nextFrom ? { nextPrice: raw.next_price as bigint, nextFrom } : {}),
    closed: raw.closed as boolean,
    maxUndos: Number(raw.max_undos),
  };
}

/** What the plan remembers about a subscription: its latest charge and any pause. */
export async function fixedPlanBill(
  network: Network,
  plan: string,
  payer: bigint,
  number: number,
): Promise<FixedPlanBill> {
  const raw = (await read(network, plan, 'bill_of', [u64(payer), u32(number)])) as Record<string, unknown>;
  return {
    amount: raw.amount as bigint,
    at: Number(raw.at as bigint),
    held: raw.held as boolean,
    pausedUntil: Number(raw.paused_until as bigint),
    released: raw.released as bigint,
    from: Number(raw.from as bigint),
    undoable: raw.undoable as boolean,
  };
}

/** What the plan has done since it was made, as its own contract counted it. */
export async function fixedPlanRecord(network: Network, plan: string): Promise<FixedPlanRecord> {
  const raw = (await read(network, plan, 'record')) as Record<string, unknown>;
  return {
    since: Number(raw.since as bigint),
    charges: Number(raw.charges),
    charged: raw.charged as bigint,
    undone: Number(raw.undone),
    cancelled: Number(raw.cancelled),
    refunded: raw.refunded as bigint,
    priceRises: Number(raw.price_rises),
    priceCuts: Number(raw.price_cuts),
  };
}

/** What the subscriber would get back by cancelling now. */
export async function fixedPlanRefundNow(
  network: Network,
  plan: string,
  payer: bigint,
  number: number,
): Promise<bigint> {
  return (await read(network, plan, 'refund_now', [u64(payer), u32(number)])) as bigint;
}

/** What the merchant can take out now: what the plan's account holds beyond everything set aside. */
export async function fixedPlanFree(network: Network, plan: string): Promise<bigint> {
  return (await read(network, plan, 'free')) as bigint;
}

/** What the plan remembers about a paying account, if it has seen it. */
export async function fixedPlanPayer(
  network: Network,
  plan: string,
  payer: bigint,
): Promise<FixedPlanPayer | undefined> {
  const raw = (await read(network, plan, 'payer', [u64(payer)])) as Record<string, unknown> | undefined;
  if (!raw) return undefined;
  return { trialFrom: Number(raw.trial_from as bigint), undos: Number(raw.undos) };
}

/** How much of the merchant account is set aside for subscribers: charges that can be undone and time not yet earned. */
export async function fixedPlanHeld(network: Network, plan: string): Promise<bigint> {
  return (await read(network, plan, 'held')) as bigint;
}

/** The Unix time from which this subscription can next be billed. */
export async function fixedPlanDue(
  network: Network,
  plan: string,
  payer: bigint,
  number: number,
): Promise<number> {
  return Number((await read(network, plan, 'due', [u64(payer), u32(number)])) as bigint);
}

/** Bills one subscription the plan's price. Any funded key can send it; nobody's signature is asked. */
export async function billFixedPlan(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
}): Promise<{ hash: string; amount: bigint }> {
  const { hash, returned } = await call(options.network, options.plan, options.payer, 'bill', [
    u64(options.subscriber),
    u32(options.number),
  ]);
  return { hash, amount: returned ? (scValToNative(returned) as bigint) : 0n };
}

/** Takes the latest charge back in full and ends the subscription. Signed by the subscriber. */
export async function undoFixedPlanBill(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
  signer: PlanSigner;
}): Promise<{ hash: string; amount: bigint }> {
  const { hash, returned } = await call(
    options.network,
    options.plan,
    options.payer,
    'undo',
    [u64(options.subscriber), u32(options.number)],
    options.signer,
  );
  return { hash, amount: returned ? (scValToNative(returned) as bigint) : 0n };
}

/**
 * Ends the subscription at any moment and returns the unused share of the
 * latest charge: all of it while it can be undone, afterwards by time,
 * rounded up. Signed by the subscriber; the merchant is not asked. The
 * refund goes to the paying account in Berth, or with `toWallet` out of
 * Berth to the address that owns the account, in the same transaction.
 */
export async function cancelFixedPlan(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
  signer: PlanSigner;
  toWallet?: boolean;
}): Promise<{ hash: string; refund: bigint }> {
  const { hash, returned } = await call(
    options.network,
    options.plan,
    options.payer,
    options.toWallet ? 'cancel_out' : 'cancel',
    [u64(options.subscriber), u32(options.number)],
    options.signer,
  );
  return { hash, refund: returned ? (scValToNative(returned) as bigint) : 0n };
}

/**
 * Records that a paying account has begun its one trial. Anyone can send
 * it; a merchant sends it before serving a new subscriber, so that leaving
 * inside the trial and subscribing again gives no second one.
 */
export async function enterFixedPlan(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
}): Promise<{ hash: string }> {
  const { hash } = await call(options.network, options.plan, options.payer, 'enter', [
    u64(options.subscriber),
    u32(options.number),
  ]);
  return { hash };
}

/** Nothing is billed until `until` (Unix time). Signed by the subscriber. 0 ends a pause. */
export async function pauseFixedPlan(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
  until: number;
  signer: PlanSigner;
}): Promise<{ hash: string }> {
  const { hash } = await call(
    options.network,
    options.plan,
    options.payer,
    'pause',
    [u64(options.subscriber), u32(options.number), u64(options.until)],
    options.signer,
  );
  return { hash };
}

/** Frees what a charge has earned so far, so the merchant can take it out. Anyone can send it. */
export async function releaseFixedPlanBill(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
}): Promise<{ hash: string }> {
  const { hash } = await call(options.network, options.plan, options.payer, 'release', [
    u64(options.subscriber),
    u32(options.number),
  ]);
  return { hash };
}

/** Frees what several charges have earned so far, in one call. Anyone can send it. */
export async function releaseFixedPlanBills(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  subscriptions: { subscriber: bigint; number: number }[];
}): Promise<{ hash: string }> {
  const list = xdr.ScVal.scvVec(
    options.subscriptions.map((one) => xdr.ScVal.scvVec([u64(one.subscriber), u32(one.number)])),
  );
  const { hash } = await call(options.network, options.plan, options.payer, 'release_all', [list]);
  return { hash };
}

/** Sets the price. Lower holds at once; higher only from the returned Unix time. Signed by the merchant. */
export async function announceFixedPlanPrice(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  merchant: Keypair;
  price: bigint;
}): Promise<{ hash: string; from: number }> {
  const { hash, returned } = await call(
    options.network,
    options.plan,
    options.payer,
    'announce_price',
    [i128(options.price)],
    options.merchant,
  );
  return { hash, from: returned ? Number(scValToNative(returned) as bigint) : 0 };
}

/** Pays income out of Berth to `to`. Signed by the merchant; only what was earned and freed leaves. */
export async function payOutFixedPlan(options: {
  network: Network;
  plan: string;
  payer: Keypair;
  merchant: Keypair;
  to: string;
  amount: bigint;
}): Promise<{ hash: string }> {
  const { hash } = await call(
    options.network,
    options.plan,
    options.payer,
    'pay_out',
    [new Address(options.to).toScVal(), i128(options.amount)],
    options.merchant,
  );
  return { hash };
}

/**
 * The plan that binds a merchant account, if one does: the account's owner
 * is a contract that runs `planCode` and names this Berth contract and this
 * account in its terms. Undefined for an account owned by a key or by any
 * other code, which is bound by nothing but each subscriber's limit.
 */
export async function fixedPlanOwning(
  network: Network,
  options: { berth: string; account: bigint; owner: string; planCode: string },
): Promise<{ plan: string; terms: FixedPlanTerms } | undefined> {
  if (!StrKey.isValidContract(options.owner)) return undefined;
  if ((await contractCodeHash(network, options.owner)) !== options.planCode) return undefined;
  const terms = await fixedPlanTerms(network, options.owner);
  if (terms.berth !== options.berth || terms.account !== options.account) return undefined;
  return { plan: options.owner, terms };
}

/**
 * What a wallet can be asked to do to a plan: bill one subscription, which anyone may, or as the subscriber
 * cancel, take the latest charge back, or pause.
 */
export type FixedPlanCall =
  /** Bills subscription `number` of account `payer` the plan's price. The signing wallet only pays the fee. */
  | { call: 'plan_bill'; plan: string; payer: bigint; number: number }
  /**
   * Ends subscription `number` of account `payer` and returns the unused share of its latest charge: to the
   * account, or with `toWallet` out of Berth to the signing wallet.
   */
  | { call: 'plan_cancel'; plan: string; payer: bigint; number: number; toWallet?: boolean }
  /** Returns the whole latest charge of subscription `number` of account `payer` and ends it. */
  | { call: 'plan_undo'; plan: string; payer: bigint; number: number }
  /** Nothing is billed until `until` (Unix time); 0 ends a pause. */
  | { call: 'plan_pause'; plan: string; payer: bigint; number: number; until: number }
  /**
   * The merchant's own call: pays `amount` of the plan's income out of Berth to `to`. Signed by the address
   * the plan names as its merchant; only what time has earned leaves.
   */
  | { call: 'plan_pay_out'; plan: string; to: string; amount: bigint }
  /**
   * Frees what the latest charges of these subscriptions have earned by time, so that the merchant can take
   * it out. Anyone may send it; one that can still be undone is passed over.
   */
  | { call: 'plan_release'; plan: string; subscriptions: { payer: bigint; number: number }[] };

/**
 * Builds a subscriber's call of a plan for a wallet to sign, as `buildCall`
 * does for Berth's own: simulated first, refused in words when the plan
 * would refuse it, and with `WrongSignerError` when the signing address is
 * not the owner of the paying account. Returns the unsigned transaction.
 */
export async function buildFixedPlanCall(
  options: { network: Network; from: string; validFor?: number; onlyCode?: string[] },
  what: FixedPlanCall,
): Promise<string> {
  const { network, from } = options;
  const server = rpcServer(network);
  const args =
    what.call === 'plan_pay_out'
      ? [new Address(what.to).toScVal(), i128(what.amount)]
      : what.call === 'plan_release'
        ? [
            xdr.ScVal.scvVec(
              what.subscriptions.map((one) => xdr.ScVal.scvVec([u64(one.payer), u32(one.number)])),
            ),
          ]
        : what.call === 'plan_pause'
          ? [u64(what.payer), u32(what.number), u64(what.until)]
          : [u64(what.payer), u32(what.number)];
  let source: Account;
  try {
    source = await server.getAccount(from);
  } catch {
    throw new NotSentError(
      `the signing account could not be read from ${network.name}: it may never have held XLM. Nothing was sent`,
    );
  }
  const tx = new TransactionBuilder(source, {
    fee: INCLUSION_FEE,
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: what.plan,
        function:
          what.call === 'plan_bill'
            ? 'bill'
            : what.call === 'plan_cancel'
              ? what.toWallet
                ? 'cancel_out'
                : 'cancel'
              : what.call === 'plan_undo'
                ? 'undo'
                : what.call === 'plan_pay_out'
                  ? 'pay_out'
                  : what.call === 'plan_release'
                    ? 'release_all'
                    : 'pause',
        args,
      }),
    )
    .setTimeout(options.validFor ?? 120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return refused(new Error(sim.error));
  if (rpc.Api.isSimulationRestore(sim)) {
    throw new NotSentError(
      'part of what this call touches has been archived by the network and must be restored first. Nothing was sent',
    );
  }
  // The sender signs the transaction and with it the call. Anyone else the call asks would have to sign too.
  const others = (sim.result?.auth ?? [])
    .map((entry) => entry.credentials)
    .filter((credentials) => credentials.type !== 'sorobanCredentialsSourceAccount')
    .map((credentials) =>
      credentials.type === 'sorobanCredentialsAddressWithDelegates'
        ? 'another address'
        : Address.fromScAddress(credentials.value.address).toString(),
    );
  if (others.length > 0) throw new WrongSignerError(others);
  const built = rpc.assembleTransaction(tx, sim).build().toXDR();
  if (options.onlyCode) allowOnlyCode(built, options.onlyCode);
  return built;
}
