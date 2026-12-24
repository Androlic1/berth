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
import { contractCreatedBy } from './envelope.js';
import { rethrow } from './errors.js';
import { rpcServer, type Network } from './networks.js';
import { send, signatureValue, type PasskeySign } from './passkey.js';

/**
 * A plan the merchant cannot break (contracts/plan). The plan contract owns
 * the merchant account in Berth, so the merchant has no way to charge but
 * through it: exactly the price, once a period, with a time in which the
 * subscriber can take the latest charge back, a pause, and price rises only
 * after notice. Anyone can send the transaction that bills.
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
}

/** What the plan remembers about one subscription. */
export interface FixedPlanBill {
  /** The latest charge, and the Unix time it was made. 0 before the first. */
  amount: bigint;
  at: number;
  /** Whether that charge can still be undone and is set aside for it. */
  held: boolean;
  pausedUntil: number;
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

function refused(error: unknown): never {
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
async function call(
  network: Network,
  plan: string,
  payer: Keypair,
  name: string,
  args: xdr.ScVal[],
  signer?: PlanSigner,
): Promise<{ hash: string; returned?: xdr.ScVal }> {
  const who = signer instanceof Keypair ? signer.publicKey() : signer?.account;
  try {
    return await send(
      network,
      payer,
      (auth) => Operation.invokeContractFunction({ contract: plan, function: name, args, auth }),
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

/** Reads from the plan contract without sending anything. */
async function read(network: Network, plan: string, name: string, args: xdr.ScVal[] = []): Promise<unknown> {
  // A simulation is never submitted, so its source account does not have to exist.
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(new Contract(plan).call(name, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer(network).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return refused(new Error(sim.error));
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`could not read ${name} of ${plan}`);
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
        constructorArgs: [
          new Address(options.berth).toScVal(),
          new Address(options.token).toScVal(),
          new Address(options.merchant).toScVal(),
          i128(options.price),
          u64(options.periodSeconds),
          u64(options.trialSeconds ?? 0),
          u64(options.undoSeconds ?? 0),
          u64(options.noticeSeconds ?? 0),
          u64(options.maxPauseSeconds ?? 0),
        ],
      }),
    );
    return { plan, hash };
  } catch (error) {
    return refused(error);
  }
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
  };
}

/** How much of the merchant account is set aside for subscribers who can still undo. */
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

/** Frees a charge whose time to undo has passed. Anyone can send it. */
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

/** Pays income out of Berth to `to`. Signed by the merchant; only what can no longer be undone leaves. */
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
