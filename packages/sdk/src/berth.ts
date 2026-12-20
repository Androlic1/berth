import { Buffer } from 'buffer';
import {
  Account,
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { basicNodeSigner } from '@stellar/stellar-sdk/contract';
import type { AssembledTransaction } from '@stellar/stellar-sdk/contract';
import {
  Client,
  type Account as BerthAccount,
  type AttestOutcome,
  type Claim,
  type Config,
  type EventRef,
  type Invoice,
  type Receipt,
  type Rule,
  type Subscription,
} from './bindings.js';
import { claimHash } from './claims.js';
import { scanDeposits, toClaim, toEventRef } from './deposits.js';
import { readDue, type At, type Due, type DueReads } from './due.js';
import {
  TransactionFailedError,
  BerthError,
  errorName,
  errorText,
  isServerAnswer,
  rethrow,
} from './errors.js';
import { depositAddress, dropAddress, invoiceId } from './ids.js';
import { isNetworkError, rpcServer, type Network } from './networks.js';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface BerthOptions {
  contractId: string;
  network: Network;
  /** Signs and pays for transactions. Not needed for reading. */
  signer?: Keypair;
}

/** The outcome of a transaction that changed the contract. */
export interface Sent<T> {
  value: T;
  hash: string;
}

export interface NewInvoice {
  /** Account that is paid. */
  merchant: bigint;
  token: string;
  amount: bigint;
  /** Unix time after which the invoice no longer settles. Omit for none. */
  expiresAt?: bigint;
  /** Free text, e.g. an order number. */
  memo?: string;
  /**
   * Keep nothing the invoice did not ask for: send overpayments and late
   * payments straight back to their sender.
   */
  refundExcess?: boolean;
}

/** What an account does with money the moment it comes in. */
export interface NewRule {
  /** Parts of every incoming amount that go to other accounts, in percent. */
  shares?: { to: bigint; percent: number }[];
  /** Address outside the contract that receives what is left. */
  forward?: string;
}

/** The bounds a subscriber sets. */
export interface NewSubscription {
  /** Account that pays. The signer must own it. */
  payer: bigint;
  /** Account that is paid, and whose owner charges. */
  merchant: bigint;
  token: string;
  /** Most that can be charged within one period. */
  limit: bigint;
  /** Length of a period in seconds. */
  periodSeconds: number;
  /** Most that can ever be charged. Omit for no such cap. */
  maxTotal?: bigint;
  /** Unix time after which nothing can be charged. Omit for none. */
  expiresAt?: bigint;
}

/**
 * A Berth deployment. Reading needs no key. Writing signs with the
 * `signer` given at construction, which must be the address the contract
 * expects to authorize the call: the owner for account calls, an attester
 * for `attest`, the admin for administration.
 */
const SINCE = new Map<string, Promise<number>>();

export class Berth {
  readonly contractId: string;
  readonly network: Network;
  readonly signer?: Keypair;
  private readonly client: Client;

  constructor(options: BerthOptions) {
    this.contractId = options.contractId;
    this.network = options.network;
    this.signer = options.signer;
    this.client = new Client({
      contractId: options.contractId,
      rpcUrl: options.network.rpcUrl,
      server: rpcServer(options.network),
      networkPassphrase: options.network.networkPassphrase,
      ...(options.signer
        ? {
            publicKey: options.signer.publicKey(),
            ...basicNodeSigner(options.signer, options.network.networkPassphrase),
          }
        : {}),
    });
  }

  /** The same deployment, signing with another key. */
  as(signer: Keypair): Berth {
    return new Berth({ contractId: this.contractId, network: this.network, signer });
  }

  /** The deposit address of an account or invoice. */
  addressOf(id: bigint): string {
    return depositAddress(this.contractId, id);
  }

  // ---- reading -----------------------------------------------------------

  admin = () => this.read(() => this.client.admin());
  config = () => this.read(() => this.client.config());
  attesters = () => this.read(() => this.client.attesters());
  paused = () => this.read(() => this.client.paused());
  accountCount = () => this.read(() => this.client.account_count());
  /** How many invoices the account has created, numbered from 1. */
  invoiceCount = (account: bigint) => this.read(() => this.client.invoice_count({ account }));

  async account(id: bigint): Promise<BerthAccount | undefined> {
    return (await this.read(() => this.client.account({ id }))) ?? undefined;
  }

  balance(id: bigint, token: string): Promise<bigint> {
    return this.read(() => this.client.balance({ id, token }));
  }

  allowance(id: bigint, spender: string, token: string): Promise<bigint> {
    return this.read(() => this.client.allowance({ id, spender, token }));
  }

  async invoice(invoice: bigint): Promise<Invoice | undefined> {
    return (await this.read(() => this.client.invoice({ invoice }))) ?? undefined;
  }

  async receipt(event: EventRef): Promise<Receipt | undefined> {
    return (await this.read(() => this.client.receipt({ event }))) ?? undefined;
  }

  /** The claim's hash as the contract computes it, hex encoded. */
  async claimHash(claim: Claim): Promise<string> {
    return Buffer.from(await this.read(() => this.client.claim_hash({ claim }))).toString('hex');
  }

  /** Whether the admin rejected the claim with this hash (hex). */
  isRejected(claimHash: string): Promise<boolean> {
    return this.read(() => this.client.is_rejected({ claim_hash: Buffer.from(claimHash, 'hex') }));
  }

  approvals(claim: Claim): Promise<string[]> {
    return this.read(() => this.client.approvals({ claim }));
  }

  /** Everything the contract owes in `token`. */
  liabilities(token: string): Promise<bigint> {
    return this.read(() => this.client.liabilities({ token }));
  }

  /** The same, with the ledger it was read from: to set beside a balance read from that same ledger. */
  liabilitiesAt(token: string): Promise<At<bigint>> {
    return this.readAt(() => this.client.liabilities({ token }));
  }

  /** Tokens held beyond what is owed: deposits not credited yet. */
  surplus(token: string): Promise<bigint> {
    return this.read(() => this.client.surplus({ token }));
  }

  // ---- accounts ----------------------------------------------------------

  /** Opens an account. The owner defaults to the signer. */
  openAccount(owner?: string): Promise<Sent<bigint>> {
    return this.write(() => this.client.open_account({ owner: owner ?? this.me() }));
  }

  setOwner(id: bigint, newOwner: string): Promise<Sent<void>> {
    return this.write(() => this.client.set_owner({ id, new_owner: newOwner }));
  }

  /** Deposits through the contract. Credited in the same transaction. */
  deposit(to: bigint, token: string, amount: bigint): Promise<Sent<bigint>> {
    return this.write(() => this.client.deposit({ from: this.me(), to, token, amount }));
  }

  /** Sends from an account to any address, muxed addresses included. */
  withdraw(id: bigint, token: string, to: string, amount: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.withdraw({ id, token, to, amount }));
  }

  /** Moves a balance to another account or to an invoice. */
  transfer(from: bigint, to: bigint, token: string, amount: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.transfer({ from, to, token, amount }));
  }

  approve(
    id: bigint,
    spender: string,
    token: string,
    amount: bigint,
    expirationLedger: number,
  ): Promise<Sent<void>> {
    return this.write(() =>
      this.client.approve({ id, spender, token, amount, expiration_ledger: expirationLedger }),
    );
  }

  /** Moves a balance using an allowance given to the signer. */
  transferFrom(from: bigint, to: bigint, token: string, amount: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.transfer_from({ spender: this.me(), from, to, token, amount }));
  }

  // ---- invoices ----------------------------------------------------------

  /** Creates an invoice and returns its id and deposit address. */
  async createInvoice(invoice: NewInvoice): Promise<Sent<{ id: bigint; address: string }>> {
    const sent = await this.write(() =>
      this.client.create_invoice({
        merchant: invoice.merchant,
        token: invoice.token,
        amount: invoice.amount,
        expires_at: invoice.expiresAt ?? 0n,
        memo: invoice.memo ?? '',
        refund_excess: invoice.refundExcess ?? false,
      }),
    );
    return { hash: sent.hash, value: { id: sent.value, address: this.addressOf(sent.value) } };
  }

  cancelInvoice(invoice: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.cancel_invoice({ invoice }));
  }

  refundInvoice(invoice: bigint, to: string, amount: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.refund_invoice({ invoice, to, amount }));
  }

  /** Moves a closed invoice's escrow to the merchant. Returns the net amount. */
  sweepInvoice(invoice: bigint): Promise<Sent<bigint>> {
    return this.write(() => this.client.sweep_invoice({ invoice }));
  }

  /** The id of an account's invoice by its number, starting at 1. */
  invoiceId(account: bigint, number: bigint): bigint {
    return invoiceId(account, number);
  }

  // ---- rules ---------------------------------------------------------------

  /** The account's rule for incoming money, if it has one. */
  async rule(id: bigint): Promise<Rule | undefined> {
    return (await this.read(() => this.client.rule({ id }))) ?? undefined;
  }

  /**
   * Makes the account split its income, forward it out of the contract,
   * or both. Replaces any earlier rule. Signed by the account owner.
   */
  setRule(id: bigint, rule: NewRule): Promise<Sent<void>> {
    const shares = (rule.shares ?? []).map(({ to, percent }) => ({ to, bps: Math.round(percent * 100) }));
    return this.write(() => this.client.set_rule({ id, rule: { shares, forward: rule.forward } }));
  }

  clearRule(id: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.clear_rule({ id }));
  }

  // ---- subscriptions -------------------------------------------------------

  /** How many subscriptions the account has agreed to, numbered from 1. */
  subscriptionCount(payer: bigint): Promise<number> {
    return this.read(() => this.client.subscription_count({ payer }));
  }

  async subscription(payer: bigint, number: number): Promise<Subscription | undefined> {
    return (await this.read(() => this.client.subscription({ payer, number }))) ?? undefined;
  }

  /** What the merchant could charge right now: the limits left, capped by the payer's balance. */
  chargeable(payer: bigint, number: number): Promise<bigint> {
    return this.read(() => this.client.chargeable({ payer, number }));
  }

  /**
   * Lets a merchant account take up to a limit per period from the payer's
   * balance without a new signature each time. Signed by the payer's owner.
   * Returns the subscription's number within the paying account.
   */
  subscribe(subscription: NewSubscription): Promise<Sent<number>> {
    return this.write(() =>
      this.client.subscribe({
        payer: subscription.payer,
        terms: {
          merchant: subscription.merchant,
          token: subscription.token,
          limit: subscription.limit,
          period: BigInt(subscription.periodSeconds),
          max_total: subscription.maxTotal ?? 0n,
          expires_at: subscription.expiresAt ?? 0n,
        },
      }),
    );
  }

  /** Takes an amount under a subscription. Signed by the merchant's owner. */
  charge(payer: bigint, number: number, amount: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.charge({ payer, number, amount }));
  }

  /** Ends a subscription. Signed by the payer's or the merchant's owner. */
  cancelSubscription(payer: bigint, number: number): Promise<Sent<void>> {
    return this.write(() => this.client.cancel_subscription({ caller: this.me(), payer, number }));
  }

  // ---- drop addresses ----------------------------------------------------

  /**
   * The drop address of an account or invoice, worked out locally. A plain
   * transfer to it is credited by `collect` with no attester involved.
   */
  dropAddress(id: bigint): string {
    return dropAddress(this.contractId, id, this.network.networkPassphrase);
  }

  /** The drop address as the contract itself reports it. Equal to `dropAddress`. */
  dropAddressOnLedger(id: bigint): Promise<string> {
    return this.read(() => this.client.drop_address({ id }));
  }

  /** What is waiting at the drop address of `id` in `token`. */
  collectable(id: bigint, token: string): Promise<bigint> {
    return this.read(() => this.client.collectable({ id, token }));
  }

  /**
   * Brings in what was sent to the drop address of `id` and credits it.
   * Anyone may sign this: the money can only go to the id the address
   * belongs to. Returns the amount credited.
   */
  collect(id: bigint, token: string): Promise<Sent<bigint>> {
    return this.write(() => this.client.collect({ to: id, token }));
  }

  /**
   * What is left to pay on an invoice right now, counting money that is
   * already on its way to it: waiting at its drop address, or sent to its
   * W address and not credited yet. Ask this right before sending a
   * payment; what a page showed some seconds ago may have been paid since.
   * See `readDue` for how the separate reads are kept consistent.
   *
   * Pass `drop` when it is already known whether drop addresses are on.
   */
  async due(id: bigint, options: { drop?: boolean } = {}): Promise<Due> {
    const drop = options.drop ?? (await this.dropCode()) !== undefined;
    return readDue(this.dueReads(id, drop));
  }

  /** The reads `due` is made of, each with the ledger it was answered from. */
  dueReads(id: bigint, drop: boolean): DueReads {
    return {
      invoice: async () => {
        const read = await this.readAt(() => this.client.invoice({ invoice: id }));
        return { value: read.value ?? undefined, ledger: read.ledger };
      },
      deposits: async () => {
        const scan = await scanDeposits({
          rpcUrl: this.network.rpcUrl,
          contractId: this.contractId,
          startLedger: await this.since(),
        });
        return { value: scan.deposits.filter((deposit) => deposit.id === id), ledger: scan.latestLedger };
      },
      atDrop: (token) =>
        drop
          ? this.readAt(() => this.client.collectable({ id, token }))
          : Promise.resolve({ value: 0n, ledger: 0 }),
      receipt: async (deposit) => {
        const read = await this.readAt(() => this.client.receipt({ event: toEventRef(deposit.event) }));
        return { value: read.value ?? undefined, ledger: read.ledger };
      },
      rejected: (deposit) =>
        this.readAt(() =>
          this.client.is_rejected({ claim_hash: Buffer.from(claimHash(toClaim(deposit)), 'hex') }),
        ),
    };
  }

  /** The code hash drops run, or undefined while drop addresses are off. */
  async dropCode(): Promise<string | undefined> {
    try {
      const code = await this.read(() => this.client.drop_code());
      return code ? Buffer.from(code).toString('hex') : undefined;
    } catch (error) {
      // A deployment from before drop addresses has no such function. For
      // it they are simply off.
      if (isMissingFunction(error)) return undefined;
      throw error;
    }
  }

  /**
   * The ledger this contract was deployed in. Nothing about it can be older,
   * so every scan of its history starts here instead of at the first ledger
   * the RPC still keeps. It never changes, so it is read once.
   */
  since(): Promise<number> {
    const key = `${this.network.rpcUrl}|${this.contractId}`;
    let known = SINCE.get(key);
    if (!known) {
      known = this.read(() => this.client.since()).then(
        // Code upgraded from before the contract kept this answers 0, which
        // no scan can start from.
        (ledger) => Math.max(1, Number(ledger)),
        (error: unknown) => {
          SINCE.delete(key);
          // A deployment from before the contract kept this: scan from the start.
          if (isMissingFunction(error)) return 1;
          throw error;
        },
      );
      SINCE.set(key, known);
    }
    return known;
  }

  /** Turns drop addresses on. Signed by the admin, once. */
  setDropCode(wasmHash: string): Promise<Sent<void>> {
    return this.write(() => this.client.set_drop_code({ wasm_hash: Buffer.from(wasmHash, 'hex') }));
  }

  // ---- attesting ---------------------------------------------------------

  /** Reports a deposit. The signer must be an attester. */
  attest(claim: Claim): Promise<Sent<AttestOutcome>> {
    return this.write(() => this.client.attest({ attester: this.me(), claim }));
  }

  /** Credits a pending receipt after its challenge window. Anyone may. */
  finalize(event: EventRef): Promise<Sent<void>> {
    return this.write(() => this.client.finalize({ event }));
  }

  // ---- administration ----------------------------------------------------

  reject(event: EventRef): Promise<Sent<void>> {
    return this.write(() => this.client.reject({ event }));
  }

  /** Undoes a rejection, so attesters can report the claim again. */
  reinstate(claimHash: string): Promise<Sent<void>> {
    return this.write(() => this.client.reinstate({ claim_hash: Buffer.from(claimHash, 'hex') }));
  }

  setConfig(config: Config): Promise<Sent<void>> {
    return this.write(() => this.client.set_config({ config }));
  }

  setAttesters(attesters: string[], threshold: number): Promise<Sent<void>> {
    return this.write(() => this.client.set_attesters({ attesters, threshold }));
  }

  setPaused(paused: boolean): Promise<Sent<void>> {
    return this.write(() => this.client.set_paused({ paused })).then(done);
  }

  proposeAdmin(newAdmin: string): Promise<Sent<void>> {
    return this.write(() => this.client.propose_admin({ new_admin: newAdmin })).then(done);
  }

  acceptAdmin(): Promise<Sent<void>> {
    return this.write(() => this.client.accept_admin());
  }

  // ---- plumbing ----------------------------------------------------------

  private me(): string {
    if (!this.signer) throw new Error('this call needs a signer');
    return this.signer.publicKey();
  }

  /**
   * Reads through a simulation. A read changes nothing, so when the
   * connection fails or times out it is simply asked again.
   */
  private async read<T>(make: () => Promise<AssembledTransaction<T>>): Promise<Unwrapped<T>> {
    return (await this.readAt(make)).value;
  }

  /** A read, together with the ledger the server answered it from. */
  private async readAt<T>(make: () => Promise<AssembledTransaction<T>>): Promise<At<Unwrapped<T>>> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const assembled = await make();
        const ledger = (assembled.simulation as { latestLedger?: number } | undefined)?.latestLedger;
        return { value: unwrap(assembled.result), ledger: ledger ?? 0 };
      } catch (error) {
        if (attempt < READ_ATTEMPTS) {
          if (isNetworkError(error)) continue;
          // A server too busy to answer says so itself; a moment later it can.
          if (isServerAnswer(error)) {
            await pause(400 * attempt);
            continue;
          }
        }
        rethrow(error);
      }
    }
  }

  /**
   * Simulates, signs and sends a call, and waits for the ledger to apply it.
   *
   * A transaction can pass simulation and still fail when it is applied,
   * because another transaction changed what it touches in the meantime:
   * two accounts opened in the same ledger, or two attesters reporting the
   * same deposit. A failed transaction changes nothing, so the call is
   * simulated again against the new state and sent again, a few times.
   */
  private async write<T>(make: () => Promise<AssembledTransaction<T>>): Promise<Sent<Unwrapped<T>>> {
    this.me();
    for (let attempt = 1; ; attempt += 1) {
      try {
        const sent = await (await make()).signAndSend();
        const hash = sent.sendTransactionResponse?.hash ?? '';
        const status = sent.getTransactionResponse?.status;
        if (status !== rpc.Api.GetTransactionStatus.SUCCESS) {
          throw new TransactionFailedError(hash, String(status ?? 'unknown'));
        }
        return { value: unwrap(sent.result), hash };
      } catch (error) {
        if (error instanceof TransactionFailedError && attempt < WRITE_ATTEMPTS) continue;
        rethrow(error);
      }
    }
  }
}

/** How many times a read is asked before a failing connection is reported. */
const READ_ATTEMPTS = 3;

/** How many times a call is sent before a failure on the ledger is reported. */
const WRITE_ATTEMPTS = 8;

type Unwrapped<T> = T extends { unwrap(): infer U } ? U : T;

const done = (sent: Sent<unknown>): Sent<void> => ({ value: undefined, hash: sent.hash });

/** Bindings wrap fallible results; a contract error becomes an exception. */
function unwrap<T>(result: T): Unwrapped<T> {
  const r = result as unknown as {
    isErr?: () => boolean;
    unwrap?: () => unknown;
    unwrapErr?: () => { message?: string };
  };
  if (r && typeof r.isErr === 'function' && typeof r.unwrap === 'function') {
    if (r.isErr()) {
      const message = r.unwrapErr?.().message ?? '';
      const code = Number(/#?(\d+)/.exec(message)?.[1] ?? 0);
      throw new BerthError(code, code ? errorName(code) : message);
    }
    return r.unwrap() as Unwrapped<T>;
  }
  return result as Unwrapped<T>;
}

// ---- helpers that do not need the contract ------------------------------

/**
 * Builds the transfer any wallet makes to pay a deposit address: one call
 * to the token's `transfer`, simulated and ready to sign. Nothing in it
 * knows about Berth. Returns the transaction as base64 XDR, for a wallet
 * that holds the key (Freighter, a hardware signer) to sign.
 */
export async function buildPayment(options: {
  network: Network;
  /** The paying `G...` address. */
  from: string;
  token: string;
  /** A `W...` deposit address, or any other address the token accepts. */
  to: string;
  amount: bigint;
  /** Seconds the signer has to sign and send it. Two minutes unless given. */
  validFor?: number;
}): Promise<string> {
  const { network } = options;
  const server = rpcServer(network);
  try {
    const source = await payingAccount(server, options.from);
    const call = new Contract(options.token).call(
      'transfer',
      new Address(options.from).toScVal(),
      new Address(options.to).toScVal(),
      nativeToScVal(options.amount, { type: 'i128' }),
    );
    const tx = new TransactionBuilder(source, {
      fee: '1000000',
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(call)
      .setTimeout(options.validFor ?? 120)
      .build();
    return (await prepared(server, tx)).toXDR();
  } catch (error) {
    throw transferRefused(error, network);
  }
}

/**
 * The paying account with its sequence number.
 *
 * The Stellar SDK answers "account not found" for any failure of this
 * lookup, a dropped connection included. Told that, a payer would go and
 * fund an account that is funded. So on that answer the ledger is asked
 * directly whether the account is there: an empty answer is a real "no";
 * anything else was a failed read, and the lookup is made once more.
 */
async function payingAccount(server: rpc.Server, address: string): Promise<Account> {
  try {
    return await server.getAccount(address);
  } catch (missing) {
    const key = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }),
    );
    let found: Awaited<ReturnType<rpc.Server['getLedgerEntries']>>;
    try {
      found = await server.getLedgerEntries(key);
    } catch (error) {
      throw new Error(
        `the paying account could not be read from the ledger just now (${errorText(error)}). Nothing was paid; try again in a moment`,
      );
    }
    if (found.entries.length === 0) throw missing;
    try {
      return await server.getAccount(address);
    } catch {
      // The ledger has the account; it is the lookup that keeps failing.
      throw new Error(
        'the paying account could not be read from the ledger just now. Nothing was paid; try again in a moment',
      );
    }
  }
}

/**
 * Simulates a transaction and fits it with what the simulation says it
 * needs. A simulation changes nothing, so when the connection drops or the
 * server answers that it cannot do it just now, it is asked again. A
 * simulation that ran and failed is an answer, and is passed on at once.
 */
async function prepared<T extends Parameters<rpc.Server['prepareTransaction']>[0]>(
  server: rpc.Server,
  tx: T,
): ReturnType<rpc.Server['prepareTransaction']> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await server.prepareTransaction(tx);
    } catch (error) {
      if (attempt >= 3 || !(isNetworkError(error) || isServerAnswer(error))) throw error;
      await pause(500 * attempt);
    }
  }
}

/**
 * Why a transfer could not be prepared, in words a payer can act on. The
 * token contract answers with a bare number; these are the ones a payer
 * meets, as the Stellar asset contract numbers them.
 */
function transferRefused(error: unknown, network: Network): Error {
  const text = errorText(error);
  if (/account not found/i.test(text)) {
    return new Error(
      `the paying account does not exist on ${network.name} yet: it has never held XLM. Fund it and try again`,
    );
  }
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  const known: Record<string, string> = {
    '8': 'the token refused the amount: it is negative',
    '10': 'the paying account does not hold enough of this token',
    '13': 'the paying account has no trustline to this asset. Add the trustline, get some of the asset and try again',
  };
  if (code && known[code]) return new Error(known[code]);
  if (code) return new Error(`the token refused the transfer (its error ${code})`);
  // Not a refusal at all: the server could not be asked. Said as that, so
  // the payer knows the payment itself is fine and can simply be tried again.
  if (isServerAnswer(error) || isNetworkError(error)) {
    return new Error(
      `the payment could not be prepared: the server did not answer properly just now (${text}). Nothing was paid; try again in a moment`,
    );
  }
  return error instanceof Error ? error : new Error(text);
}

/**
 * Builds the call that collects what waits at the drop address of `id`,
 * simulated and ready to sign. Anyone may send it: `from` only pays the
 * fee and gets nothing for it. Returns the transaction as base64 XDR.
 */
export async function buildCollect(options: {
  network: Network;
  contractId: string;
  /** The `G...` address that pays for the transaction. */
  from: string;
  id: bigint;
  token: string;
  /** Seconds the signer has to sign and send it. Two minutes unless given. */
  validFor?: number;
}): Promise<string> {
  const { network } = options;
  const server = rpcServer(network);
  try {
    const source = await payingAccount(server, options.from);
    const call = new Contract(options.contractId).call(
      'collect',
      nativeToScVal(options.id, { type: 'u64' }),
      new Address(options.token).toScVal(),
    );
    const tx = new TransactionBuilder(source, {
      fee: '10000000',
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(call)
      .setTimeout(options.validFor ?? 120)
      .build();
    return (await prepared(server, tx)).toXDR();
  } catch (error) {
    if (/account not found/i.test(errorText(error))) {
      throw new Error(
        `the account that would pay for the transaction does not exist on ${network.name} yet: it has never held XLM. Fund it and try again`,
      );
    }
    rethrow(error);
  }
}

/** True when a call failed because the deployed code has no such function. */
function isMissingFunction(error: unknown): boolean {
  return /non-existent contract function|MissingValue/.test(errorText(error));
}

const TOO_LATE =
  'the transaction was signed too late to be sent before it expires. Nothing was paid; start again';

/**
 * What to tell the sender when the network refuses a transaction outright,
 * by the network's own code for the refusal (`txBadSeq`, `txTooLate`, ...).
 * Nothing was paid in any of these cases.
 */
export function networkRefusal(code: string): string {
  const known: Record<string, string> = {
    txTooLate: TOO_LATE,
    txTooEarly: 'the network refused the transaction: it is not valid yet. Nothing was paid; start again',
    txBadSeq:
      'the network refused the transaction: another transaction of the same account went through first. Nothing was paid; start again',
    txInsufficientBalance:
      'the network refused the transaction: the account does not hold enough XLM for the fee. Nothing was paid',
    txInsufficientFee:
      'the network refused the transaction: its fee is too low right now. Nothing was paid; try again',
    txNoAccount:
      'the network refused the transaction: the paying account does not exist on this network. Nothing was paid; fund the account, or check that the wallet is on the same network as this page',
    txBadAuth:
      'the network refused the transaction: it is not signed by the paying account, or it was signed for another network. Nothing was paid; check the account and the network chosen in the wallet',
    txBadAuthExtra:
      'the network refused the transaction: it carries a signature it does not need. Nothing was paid; sign it with the paying account only',
    txMalformed:
      'the network refused the transaction as malformed. Nothing was paid; start again, and if it repeats the wallet changed the transaction before signing it',
    txSorobanInvalid:
      'the network refused the transaction: what it declares it will read and pay for no longer fits. Nothing was paid; start again',
    txFailed:
      'the network tried the transaction and it failed. Nothing was paid; check the amount and the balance and start again',
    txInternalError:
      'the network had an internal error with the transaction. Nothing was paid; try again in a moment',
  };
  return (
    known[code] ??
    `the network refused the transaction${code ? ` (its code: ${code})` : ''}. Nothing was paid; start again`
  );
}

/**
 * Seconds a transaction must still be valid for to be worth sending. The
 * network takes a transaction into a ledger that closes before its time
 * runs out, and ledgers close about five seconds apart. Measured on
 * testnet: sent with fifteen seconds or more left it was included every
 * time, with ten it sometimes was not, and with six the network refused it.
 */
export const SEND_MARGIN = 15;

/**
 * Sends a signed transaction and waits for it. Returns its hash.
 *
 * It says "nothing was paid" only when that is known: the network refused
 * the transaction, or a ledger has closed after the transaction's time ran
 * out and the transaction is in none of them. Until one of those is seen
 * it keeps looking; a payer told too early that a payment failed would
 * send it twice.
 */
export async function submitSigned(
  network: Network,
  signedXdr: string,
  /** `margin`: seconds of validity below which it is not sent at all. `SEND_MARGIN` unless given. */
  options: { margin?: number } = {},
): Promise<string> {
  const server = rpcServer(network);
  const tx = TransactionBuilder.fromXDR(signedXdr, network.networkPassphrase);
  const expires = Number((tx as { timeBounds?: { maxTime?: string } }).timeBounds?.maxTime ?? 0);
  const left = expires > 0 ? expires - Date.now() / 1000 : Infinity;
  // A signer that took too long: sent now it would run out before a ledger
  // takes it, or be refused outright. It is not sent at all, and the
  // answer is immediate instead of a wait for something that will not come.
  if (left < (options.margin ?? SEND_MARGIN)) throw new Error(TOO_LATE);
  let sent = await server.sendTransaction(tx);
  // A busy network asks to be tried again; the transaction is in no queue yet.
  for (let again = 0; sent.status === 'TRY_AGAIN_LATER' && again < 3; again += 1) {
    await pause(2000);
    sent = await server.sendTransaction(tx);
  }
  if (sent.status === 'TRY_AGAIN_LATER') {
    throw new Error(
      'the network is too busy to take the transaction right now. Nothing was paid; try again in a moment',
    );
  }
  if (sent.status === 'ERROR') {
    let code = '';
    try {
      // The result is an XDR union; its code is `result.type` in this SDK
      // and `result().switch().name` in older ones.
      const result = (sent.errorResult as unknown as { result?: unknown } | undefined)?.result as
        { type?: string } | (() => { switch: () => { name: string } }) | undefined;
      code = (typeof result === 'function' ? result().switch().name : result?.type) ?? '';
    } catch {
      // The result could not be read; the plain status is reported.
    }
    throw new Error(networkRefusal(code));
  }
  // With no time limit there is nothing to prove a miss by: look for a minute.
  const giveUp = Date.now() + (expires > 0 ? left + 120 : 60) * 1000;
  let closedAfter = 0;
  for (;;) {
    let seen: rpc.Api.GetTransactionResponse | undefined;
    try {
      seen = await server.getTransaction(sent.hash);
    } catch {
      // A read that failed, for whatever reason, says nothing about the
      // transaction. It was sent, so it is looked for again; stopping here
      // would report a payment as failed that may be on the ledger.
    }
    if (seen?.status === rpc.Api.GetTransactionStatus.SUCCESS) return sent.hash;
    if (seen?.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(
        `transaction ${sent.hash} was taken into a ledger and failed there. Nothing was paid; check the balance and start again`,
      );
    }
    // A ledger that closed after the transaction's time ran out cannot hold
    // it, and neither can any later one. The server answering has read that
    // ledger and does not know the transaction: it was not included. Seen
    // twice, so one answer taken between two of the server's writes does
    // not decide it.
    if (seen && expires > 0 && Number(seen.latestLedgerCloseTime) > expires) {
      closedAfter += 1;
      if (closedAfter >= 2) {
        throw new Error(
          `transaction ${sent.hash} was not included before it expired; nothing was paid and it can be sent again`,
        );
      }
    }
    if (Date.now() > giveUp) {
      throw new Error(
        `transaction ${sent.hash} was sent and the server does not show it yet. It may still go through: look it up before paying again`,
      );
    }
    await pause(1000);
  }
}

/**
 * Pays a deposit address with a key held here: `buildPayment`, sign,
 * `submitSigned`. Returns the transaction hash.
 */
export async function payToAddress(options: {
  network: Network;
  signer: Keypair;
  token: string;
  /** A `W...` deposit address, or any other address the token accepts. */
  to: string;
  amount: bigint;
}): Promise<string> {
  const { network, signer } = options;
  const built = await buildPayment({ ...options, from: signer.publicKey() });
  const tx = TransactionBuilder.fromXDR(built, network.networkPassphrase);
  tx.sign(signer);
  return submitSigned(network, tx.toXDR());
}

/** The balance of `holder` in `token`, read from the token contract. */
export async function tokenBalance(network: Network, token: string, holder: string): Promise<bigint> {
  return (await tokenBalanceAt(network, token, holder)).value;
}

/** The balance of `holder` in `token`, with the ledger it was read from. */
export async function tokenBalanceAt(network: Network, token: string, holder: string): Promise<At<bigint>> {
  const server = rpcServer(network);
  // A simulation is never submitted, so its source account does not have
  // to exist.
  const source = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(source, {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(new Contract(token).call('balance', new Address(holder).toScVal()))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`could not read the balance of ${holder} in ${token}`);
  }
  return { value: scValToNative(sim.result.retval) as bigint, ledger: sim.latestLedger ?? 0 };
}

/** Creates and funds an account on a test network. */
export async function fundWithFriendbot(network: Network, publicKey: string): Promise<void> {
  if (!network.friendbotUrl) throw new Error(`${network.name} has no faucet`);
  const response = await fetch(`${network.friendbotUrl}?addr=${publicKey}`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok && response.status !== 400) {
    throw new Error(`friendbot answered ${response.status}`);
  }
}
