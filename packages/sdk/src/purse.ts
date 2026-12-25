import { Buffer } from 'buffer';
import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { allowOnlyCode, contractCreatedBy } from './envelope.js';
import { NotSentError, WrongSignerError } from './errors.js';
import { callContract, readContract, refused as refusedByPlan, type PlanSigner } from './fixed-plan.js';
import { rpcServer, type Network } from './networks.js';
import { send } from './passkey.js';

/**
 * Paying a subscription from the subscriber's own wallet (contracts/purse).
 *
 * Berth charges a subscription out of what the paying account holds in
 * Berth. With a purse nothing is paid in ahead of time: the subscriber
 * gives the purse contract an ordinary token allowance and enrolls the
 * account, and at the moment of a charge the purse moves in exactly what
 * the charge is short of, never more than the limit the subscriber signed
 * still leaves in the current period. The charge is in the same
 * transaction, so a charge that is refused takes nothing from the wallet.
 */

/** The purse's own refusals, as contracts/purse numbers them. */
export const PURSE_ERRORS: Record<number, string> = {
  201: 'NotEnrolled',
  202: 'NotOwner',
  203: 'NoSubscription',
  204: 'Ended',
  205: 'AboveLimit',
  206: 'BadAmount',
  207: 'AllowanceTooLow',
  208: 'WalletTooLow',
  209: 'NotCovered',
  210: 'NotThisPlan',
  211: 'NotBilled',
};

/** A refusal by the purse contract itself. The plan's stay `FixedPlanError`, Berth's `BerthError`. */
export class PurseError extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
  ) {
    super(`${reason} (purse error ${code})`);
    this.name = 'PurseError';
  }
}

/** The purse error a failed call or simulation names, if it names one. */
export function purseErrorOf(error: unknown): PurseError | undefined {
  const text = error instanceof Error ? error.message : JSON.stringify(error);
  const match = /Error\(Contract, #(\d+)\)/.exec(text ?? '');
  const code = match ? Number(match[1]) : 0;
  return PURSE_ERRORS[code] ? new PurseError(code, PURSE_ERRORS[code]!) : undefined;
}

function refused(error: unknown): never {
  const mine = purseErrorOf(error);
  if (mine) throw mine;
  // A plan's refusal and Berth's pass through the purse with their own numbers.
  return refusedByPlan(error);
}

/** A conservative count of ledgers in a day, the one the contracts use. */
export const LEDGERS_PER_DAY = 17_280;

/** How long an allowance to a purse lasts unless a caller says otherwise: 90 days. */
export const PURSE_ALLOWANCE_DAYS = 90;

const u64 = (value: bigint | number) => nativeToScVal(BigInt(value), { type: 'u64' });
const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const address = (value: string) => new Address(value).toScVal();
const amountOf = (returned: xdr.ScVal | undefined) => (returned ? (scValToNative(returned) as bigint) : 0n);

/** The last ledger an allowance given now for `days` days can be used in. */
export async function purseAllowanceUntil(network: Network, days = PURSE_ALLOWANCE_DAYS): Promise<number> {
  if (!(days > 0)) throw new Error('an allowance has to last more than zero days');
  const latest = await rpcServer(network).getLatestLedger();
  return latest.sequence + Math.round(days * LEDGERS_PER_DAY);
}

/**
 * Makes a purse for a Berth contract. The purse has no admin and cannot be
 * changed afterwards; one purse serves every subscriber of that contract.
 * `wasmHash` is contracts/purse as uploaded to the network, `salt` any 32
 * bytes. Returns the purse's address.
 */
export async function deployPurse(options: {
  network: Network;
  payer: Keypair;
  wasmHash: string;
  salt: Uint8Array;
  berth: string;
}): Promise<{ purse: string; hash: string }> {
  const { network, payer } = options;
  if (options.salt.length !== 32) throw new Error('a purse needs a 32-byte salt');
  const purse = contractCreatedBy(network, payer.publicKey(), Buffer.from(options.salt).toString('hex'));
  try {
    const { hash } = await send(network, payer, () =>
      Operation.createCustomContract({
        address: Address.fromString(payer.publicKey()),
        wasmHash: Buffer.from(options.wasmHash, 'hex'),
        salt: Buffer.from(options.salt),
        constructorArgs: [address(options.berth)],
      }),
    );
    return { purse, hash };
  } catch (error) {
    return refused(error);
  }
}

/** The Berth contract a purse pays into. It is fixed when the purse is made. */
export async function purseBerth(network: Network, purse: string): Promise<string> {
  return (await readContract(network, purse, 'berth', [], refused)) as string;
}

/** The wallet that backs account `account` through this purse, if one does. */
export async function purseWalletOf(
  network: Network,
  purse: string,
  account: bigint,
): Promise<string | undefined> {
  return ((await readContract(network, purse, 'wallet_of', [u64(account)], refused)) ?? undefined) as
    string | undefined;
}

/**
 * What can still be charged under a subscription in the current period:
 * what the subscriber's limits leave, whatever the account holds. Zero when
 * it has ended.
 */
export async function purseRoom(
  network: Network,
  purse: string,
  account: bigint,
  number: number,
): Promise<bigint> {
  return (await readContract(network, purse, 'room', [u64(account), u32(number)], refused)) as bigint;
}

/**
 * What a charge of `amount` would take from the wallet now: the amount less
 * what the account already holds. Fails with the `PurseError` the charge
 * would fail with, for example `AllowanceTooLow`. Reads only.
 */
export async function purseShortfall(
  network: Network,
  purse: string,
  account: bigint,
  number: number,
  amount: bigint,
): Promise<bigint> {
  return (await readContract(
    network,
    purse,
    'shortfall',
    [u64(account), u32(number), i128(amount)],
    refused,
  )) as bigint;
}

/** What `wallet` currently allows the purse to take of `token`. Zero when it has expired. */
export async function purseAllowance(
  network: Network,
  options: { token: string; wallet: string; purse: string },
): Promise<bigint> {
  return (await readContract(
    network,
    options.token,
    'allowance',
    [address(options.wallet), address(options.purse)],
    refused,
  )) as bigint;
}

/**
 * Lets the purse take up to `amount` of `token` from the wallet, for
 * `days` days (90 unless given). This is `approve` on the token itself,
 * signed by the wallet. It replaces any earlier allowance; an amount of
 * zero ends it. The purse still takes nothing beyond what a subscription's
 * limit leaves, however large the allowance is.
 */
export async function approvePurse(options: {
  network: Network;
  /** Pays the fee. The wallet itself unless another key is given. */
  payer?: Keypair;
  wallet: Keypair;
  purse: string;
  token: string;
  amount: bigint;
  days?: number;
}): Promise<{ hash: string; until: number }> {
  const { network, wallet } = options;
  if (options.amount < 0n) throw new Error('an allowance cannot be negative');
  const until = options.amount === 0n ? 0 : await purseAllowanceUntil(network, options.days);
  const { hash } = await callContract(
    network,
    options.token,
    options.payer ?? wallet,
    'approve',
    [address(wallet.publicKey()), address(options.purse), i128(options.amount), u32(until)],
    wallet,
    refused,
  );
  return { hash, until };
}

/**
 * Names the signer as the wallet that backs account `account`. Signed by
 * the owner of that account. It moves nothing and allows nothing by
 * itself: the allowance is given with `approvePurse`.
 */
export async function enrollPurse(options: {
  network: Network;
  purse: string;
  /** Pays the fee. */
  payer: Keypair;
  account: bigint;
  wallet: PlanSigner;
}): Promise<{ hash: string }> {
  const who = options.wallet instanceof Keypair ? options.wallet.publicKey() : options.wallet.account;
  const { hash } = await callContract(
    options.network,
    options.purse,
    options.payer,
    'enroll',
    [address(who), u64(options.account)],
    options.wallet,
    refused,
  );
  return { hash };
}

/** Ends it: the purse moves nothing for account `account` any more. Signed by the wallet that enrolled. */
export async function leavePurse(options: {
  network: Network;
  purse: string;
  payer: Keypair;
  account: bigint;
  wallet: PlanSigner;
}): Promise<{ hash: string }> {
  const who = options.wallet instanceof Keypair ? options.wallet.publicKey() : options.wallet.account;
  const { hash } = await callContract(
    options.network,
    options.purse,
    options.payer,
    'leave',
    [address(who), u64(options.account)],
    options.wallet,
    refused,
  );
  return { hash };
}

/**
 * Charges `amount` under a subscription, taking from the subscriber's
 * wallet what the account is short of, in one transaction. Signed by the
 * owner of the merchant account, as a charge in Berth is. `moved` is what
 * left the wallet.
 */
export async function chargeFromWallet(options: {
  network: Network;
  purse: string;
  /** The owner of the merchant account. Pays the fee too. */
  merchant: Keypair;
  subscriber: bigint;
  number: number;
  amount: bigint;
}): Promise<{ hash: string; moved: bigint }> {
  const { hash, returned } = await callContract(
    options.network,
    options.purse,
    options.merchant,
    'fund_and_charge',
    [u64(options.subscriber), u32(options.number), i128(options.amount)],
    options.merchant,
    refused,
  );
  return { hash, moved: amountOf(returned) };
}

/**
 * Moves into the subscriber's account what a charge of `amount` is short
 * of and charges nothing. Signed by the owner of the merchant account. For
 * a merchant whose charge has to be a transaction of its own;
 * `chargeFromWallet` does both in one.
 */
export async function fundFromWallet(options: {
  network: Network;
  purse: string;
  merchant: Keypair;
  subscriber: bigint;
  number: number;
  amount: bigint;
}): Promise<{ hash: string; moved: bigint }> {
  const { hash, returned } = await callContract(
    options.network,
    options.purse,
    options.merchant,
    'fund',
    [u64(options.subscriber), u32(options.number), i128(options.amount)],
    options.merchant,
    refused,
  );
  return { hash, moved: amountOf(returned) };
}

/**
 * Bills a subscription through its plan contract, taking the price from
 * the subscriber's wallet in the same transaction. Any funded key can send
 * it; nobody's signature is asked. When the plan would not bill, nothing
 * leaves the wallet and the plan's refusal is thrown as `FixedPlanError`.
 */
export async function billFromWallet(options: {
  network: Network;
  purse: string;
  plan: string;
  payer: Keypair;
  subscriber: bigint;
  number: number;
}): Promise<{ hash: string; moved: bigint }> {
  const { hash, returned } = await callContract(
    options.network,
    options.purse,
    options.payer,
    'fund_and_bill',
    [address(options.plan), u64(options.subscriber), u32(options.number)],
    undefined,
    refused,
  );
  return { hash, moved: amountOf(returned) };
}

/** What a subscriber does about a purse with a wallet. */
export type PurseCall =
  /** Lets the purse take up to `amount` of `token` from the signing wallet until ledger `until`. Zero ends it. */
  | { call: 'purse_approve'; purse: string; token: string; amount: bigint; until: number }
  /** Names the signing wallet as the one that backs account `account`. */
  | { call: 'purse_enroll'; purse: string; account: bigint }
  /** The purse moves nothing for account `account` any more. */
  | { call: 'purse_leave'; purse: string; account: bigint };

/**
 * Builds a subscriber's call for a wallet to sign, as `buildCall` does for
 * Berth's own: simulated first, refused in words when it would be refused,
 * and with `WrongSignerError` when the call needs another address than the
 * one that signs. Returns the unsigned transaction. `purseAllowanceUntil`
 * gives a ledger for `until`.
 */
export async function buildPurseCall(
  options: { network: Network; from: string; validFor?: number; onlyCode?: string[] },
  what: PurseCall,
): Promise<string> {
  const { network, from } = options;
  const server = rpcServer(network);
  const [contract, name, args] =
    what.call === 'purse_approve'
      ? ([
          what.token,
          'approve',
          [address(from), address(what.purse), i128(what.amount), u32(what.amount === 0n ? 0 : what.until)],
        ] as const)
      : ([
          what.purse,
          what.call === 'purse_enroll' ? 'enroll' : 'leave',
          [address(from), u64(what.account)],
        ] as const);
  let source: Account;
  try {
    source = await server.getAccount(from);
  } catch {
    throw new NotSentError(
      `the signing account could not be read from ${network.name}: it may never have held XLM. Nothing was sent`,
    );
  }
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: network.networkPassphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: name, args: [...args] }))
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
  // A Stellar asset's token contract is part of the network and runs no code of its own, so an allowance on it passes.
  if (options.onlyCode) allowOnlyCode(built, options.onlyCode);
  return built;
}
