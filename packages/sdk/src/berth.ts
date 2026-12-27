import {
  GuardianSignatureError,
  guardianKeyHash,
  guardianMessage,
  upgradePayload,
  type GuardianAction,
  type GuardianProof,
} from './guardian.js';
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
import { AssembledTransaction as ContractCall, basicNodeSigner } from '@stellar/stellar-sdk/contract';
import type { AssembledTransaction } from '@stellar/stellar-sdk/contract';
import {
  Client,
  InvoiceStatus,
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
import { billingOf, readBilling, type Billing, type BillingRead, type BillingReads } from './billing.js';
import { claimHash } from './claims.js';
import { scanDeposits, toClaim, toEventRef } from './deposits.js';
import { readDue, type At, type Due, type DueReads } from './due.js';
import {
  TransactionFailedError,
  BerthError,
  NotSentError,
  OutcomeUnknownError,
  contractErrorCode,
  errorName,
  errorText,
  isServerAnswer,
  rethrow,
  tokenRefusal,
  FeeTooHighError,
} from './errors.js';
import { depositAddress, dropAddress, invoiceId, isInvoiceId } from './ids.js';
import { purseErrorOf } from './purse.js';
import { allowsHttp, isNetworkError, rpcServer, INCLUSION_FEE, type Network } from './networks.js';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface BerthOptions {
  contractId: string;
  network: Network;
  /** Signs and pays for transactions. Not needed for reading. */
  signer?: Keypair;
  /**
   * The most one call may pay the network, in stroops (ten-millionths of an
   * XLM). A call that would cost more is not sent and fails with
   * `FeeTooHighError`. Omit for no limit.
   */
  maxFee?: bigint;
  /**
   * A purse contract of this deployment (contracts/purse). With it `bill`
   * charges a subscriber whose account holds too little from their wallet,
   * when the wallet enrolled with the purse and allows it enough.
   */
  purse?: string;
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

/** What `Berth.bill` did. */
export interface Billed {
  /** Where the subscription stood when it was read, before any charge. */
  before: Billing;
  /** What was charged now. Zero when nothing was due or could be taken. */
  charged: bigint;
  /** The charge, when there was one. */
  hash?: string;
}

/** Thrown inside `bill` to leave a write that has nothing to send. */
class NothingDue extends Error {}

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
  readonly maxFee?: bigint;
  readonly purse?: string;
  private readonly client: Client;
  private readonly clientOptions: ConstructorParameters<typeof Client>[0];

  constructor(options: BerthOptions) {
    this.contractId = options.contractId;
    this.network = options.network;
    this.signer = options.signer;
    if (options.maxFee !== undefined && options.maxFee <= 0n) {
      throw new Error('maxFee must be more than zero');
    }
    this.maxFee = options.maxFee;
    this.purse = options.purse;
    this.clientOptions = {
      contractId: options.contractId,
      rpcUrl: options.network.rpcUrl,
      allowHttp: allowsHttp(options.network),
      server: rpcServer(options.network),
      networkPassphrase: options.network.networkPassphrase,
      ...(options.signer
        ? {
            publicKey: options.signer.publicKey(),
            ...basicNodeSigner(options.signer, options.network.networkPassphrase),
            signTransaction: markingSigner(options.signer, options.network.networkPassphrase),
          }
        : {}),
    };
    this.client = biddingClient(new Client(this.clientOptions));
  }

  /** The same deployment, signing with another key. */
  as(signer: Keypair): Berth {
    return new Berth({ ...this.options(), signer });
  }

  /** The same deployment and key, with a limit on what one call may pay the network. See `maxFee`. */
  withMaxFee(maxFee: bigint | undefined): Berth {
    return new Berth({ ...this.options(), maxFee });
  }

  /** The same deployment and key, charging from subscribers' wallets through this purse where they allow it. */
  withPurse(purse: string | undefined): Berth {
    return new Berth({ ...this.options(), purse });
  }

  private options(): BerthOptions {
    return {
      contractId: this.contractId,
      network: this.network,
      signer: this.signer,
      maxFee: this.maxFee,
      purse: this.purse,
    };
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
    return this.write(() => this.client.deposit({ from: this.me(), to, token, amount }), {
      moves: 'in',
      // Error 13 is the contract's own when the invoice does not exist.
      own: async (code) => code === '13' && isInvoiceId(to) && (await this.invoice(to)) === undefined,
    });
  }

  /** Sends from an account to any address, muxed addresses included. */
  withdraw(id: bigint, token: string, to: string, amount: bigint): Promise<Sent<void>> {
    return this.write(() => this.client.withdraw({ id, token, to, amount }), { moves: 'out' });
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
    return this.write(() => this.client.refund_invoice({ invoice, to, amount }), {
      moves: 'out',
      // Errors 13 and 14 are the contract's own for an invoice that is missing or still open.
      own: async (code) => {
        if (code !== '13' && code !== '14') return false;
        const state = await this.invoice(invoice);
        return code === '13' ? state === undefined : state?.status === InvoiceStatus.Open;
      },
    });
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

  /**
   * The accounts `owner` owns, newest first. The contract keeps no list by
   * owner, so this reads accounts one by one from the newest back, at most
   * `newest` of them: enough for a page that has just opened one, not a
   * substitute for an index on a deployment with many accounts.
   */
  async accountsOf(owner: string, newest = 400): Promise<bigint[]> {
    const count = await this.accountCount();
    const first = count > BigInt(newest) ? count - BigInt(newest) + 1n : 1n;
    const found: bigint[] = [];
    for (let top = count; top >= first; top -= 20n) {
      const low = top - 19n > first ? top - 19n : first;
      const ids = Array.from({ length: Number(top - low) + 1 }, (_, i) => top - BigInt(i));
      const accounts = await Promise.all(ids.map((id) => this.account(id)));
      accounts.forEach((account, i) => {
        if (account?.owner === owner) found.push(ids[i]!);
      });
    }
    return found;
  }

  // ---- billing -------------------------------------------------------------

  /** Every subscription the account has agreed to, with its number. */
  async subscriptions(payer: bigint): Promise<{ number: number; subscription: Subscription }[]> {
    const count = await this.subscriptionCount(payer);
    const read = await Promise.all(Array.from({ length: count }, (_, i) => this.subscription(payer, i + 1)));
    return read.flatMap((subscription, i) => (subscription ? [{ number: i + 1, subscription }] : []));
  }

  /** The close time of the newest ledger the server has, Unix seconds. The contract's clock. */
  async ledgerTime(): Promise<bigint> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const latest = await rpcServer(this.network).getLatestLedger();
        const time = (latest as { closeTime?: string | number }).closeTime;
        if (time === undefined || !/^\d+$/.test(String(time))) {
          throw new Error('the server did not say when its newest ledger closed');
        }
        return BigInt(time);
      } catch (error) {
        if (attempt < READ_ATTEMPTS && (isNetworkError(error) || isServerAnswer(error))) {
          await pause(400 * attempt);
          continue;
        }
        rethrow(error);
      }
    }
  }

  /**
   * Where a subscription stands for `price` right now: paid for the current
   * period, due, short of money, or ended. Reads only, needs no key. A
   * merchant's server can decide on this alone whether a customer is paid
   * up; there is no other record to keep.
   */
  async billing(payer: bigint, number: number, price: bigint): Promise<Billing | undefined> {
    const [subscription, account, now] = await Promise.all([
      this.subscription(payer, number),
      this.account(payer),
      this.ledgerTime(),
    ]);
    if (!subscription) return undefined;
    const balance = await this.balance(payer, subscription.token);
    return billingOf(subscription, price, now, { account, balance });
  }

  /** The reads `bill` decides on, each with the ledger it was answered from. */
  billingReads(payer: bigint, number: number): BillingReads {
    const me = this.me();
    const server = rpcServer(this.network);
    return {
      sequence: async () => {
        const found = await sequenceAt(server, me);
        if (!found) throw new Error(`the signing account ${me} does not exist on this network`);
        return found;
      },
      subscription: async () => {
        const read = await this.readAt(() => this.client.subscription({ payer, number }));
        return { value: read.value ?? undefined, ledger: read.ledger };
      },
      account: async () => {
        const read = await this.readAt(() => this.client.account({ id: payer }));
        return { value: read.value ?? undefined, ledger: read.ledger };
      },
      balance: (token) => this.readAt(() => this.client.balance({ id: payer, token })),
      clock: () => this.ledgerTime(),
    };
  }

  /**
   * Charges what `price` still asks for the current period of a
   * subscription, and nothing when the period is paid, the money is not
   * there or the subscription has ended. Signed by the merchant's owner.
   *
   * It can be called as often as one likes, by a timer or after a crash:
   * a period is charged once. The ledger is the only record of what was
   * charged, and `readBilling` explains why two programs billing with the
   * same key cannot both charge a period.
   *
   * Returns where the subscription stood before the call, what was
   * charged, and the transaction when there was one.
   */
  async bill(payer: bigint, number: number, price: bigint): Promise<Billed> {
    if (price <= 0n) throw new Error('a price must be more than zero');
    const reads = this.billingReads(payer, number);
    let before: BillingRead | undefined;
    try {
      const sent = await this.write(async () => {
        for (let round = 1; ; round += 1) {
          before = await readBilling(reads, price);
          const { state, due } = before.billing;
          if (state !== 'due' && !(state === 'short' && this.purse)) throw new NothingDue();
          // An account that holds too little is charged through the purse,
          // which takes the rest from the wallet in the same transaction.
          const assembled =
            state === 'due'
              ? await this.client.charge({ payer, number, amount: due })
              : ((await this.chargeFromWallet(payer, number, due)) as
                  Awaited<ReturnType<Client['charge']>> | undefined);
          if (!assembled) throw new NothingDue();
          // The transaction must carry the number that was read before the
          // subscription was. A newer one means the key was used in between,
          // and what was read about the subscription may be from before that.
          const built = (assembled as { built?: { sequence: string } }).built;
          if (built && BigInt(built.sequence) === before.sequence + 1n) return assembled;
          if (round >= 4) {
            throw new NotSentError(
              'the key that charges was used by another program at the same moment, several times over. Nothing was sent; try again',
            );
          }
        }
      });
      return { before: before!.billing, charged: before!.billing.due, hash: sent.hash };
    } catch (error) {
      if (error instanceof NothingDue && before) return { before: before.billing, charged: 0n };
      throw error;
    }
  }

  /**
   * The purse's `fund_and_charge` for this charge, simulated. Undefined
   * when the purse would refuse it: the wallet has not enrolled, allows too
   * little or holds too little, and the subscription simply stays short.
   */
  private async chargeFromWallet(
    payer: bigint,
    number: number,
    amount: bigint,
  ): Promise<AssembledTransaction<void> | undefined> {
    const assembled = await ContractCall.build({
      ...this.clientOptions,
      contractId: this.purse!,
      method: 'fund_and_charge',
      args: [
        nativeToScVal(payer, { type: 'u64' }),
        nativeToScVal(number, { type: 'u32' }),
        nativeToScVal(amount, { type: 'i128' }),
      ],
      // `bill` reports what was charged, which it knows; what left the wallet is not passed on.
      parseResultXdr: () => undefined,
    });
    const simulation = assembled.simulation;
    if (simulation && rpc.Api.isSimulationError(simulation)) {
      if (purseErrorOf(new Error(simulation.error))) return undefined;
      rethrow(new Error(simulation.error));
    }
    return assembled;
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
      atDrop: drop ? (token) => this.readAt(() => this.client.collectable({ id, token })) : undefined,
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

  // ---- guardian key ------------------------------------------------------

  /** The guardian key by its hash, its delay and the number its next message carries; undefined when none is set. */
  async guardian(): Promise<GuardianState | undefined> {
    const info = await this.read(() => this.client.guardian());
    if (!info) return undefined;
    return {
      keyHash: Buffer.from(info.key_hash).toString('hex'),
      delayLedgers: info.delay_ledgers,
      nonce: info.nonce,
    };
  }

  /** The change of admin the guardian has started, if one is under way. */
  async recovery(): Promise<RecoveryState | undefined> {
    const found = await this.read(() => this.client.recovery());
    return found ? { newAdmin: found.new_admin, readyLedger: found.ready_ledger } : undefined;
  }

  /**
   * The bytes the guardian has to sign now for an action: built here, with
   * the number the contract expects next read from the contract.
   */
  async guardianMessage(action: GuardianAction, payload: Uint8Array): Promise<Uint8Array> {
    const state = await this.guardian();
    return guardianMessage({
      networkPassphrase: this.network.networkPassphrase,
      contractId: this.contractId,
      action,
      nonce: state?.nonce ?? 0,
      payload,
    });
  }

  /**
   * Sets, replaces or removes (`null`) the guardian key. `key` is the
   * public key; the contract is given, and keeps, only its hash. Signed by
   * the admin; when a key is already set, `proof` is that key's word on
   * `setGuardianPayload(key, delayLedgers)`.
   */
  setGuardian(key: Uint8Array | null, delayLedgers: number, proof?: GuardianProof): Promise<Sent<void>> {
    const keyHash = key ? Buffer.from(guardianKeyHash(key), 'hex') : undefined;
    return guarded(
      this.write(() =>
        this.client.set_guardian({ key_hash: keyHash, delay_ledgers: delayLedgers, proof: proofArg(proof) }),
      ).then(done),
    );
  }

  /**
   * Replaces the contract's code with uploaded code. Signed by the admin;
   * when a guardian is set, `proof` is its word on
   * `upgradePayload(wasmHash)`.
   */
  upgrade(wasmHash: string | Uint8Array, proof?: GuardianProof): Promise<Sent<void>> {
    const code = Buffer.from(upgradePayload(wasmHash));
    return guarded(
      this.write(() => this.client.upgrade({ wasm_hash: code, proof: proofArg(proof) })).then(done),
    );
  }

  /**
   * Starts moving the admin role to `newAdmin` on the guardian's word on
   * `recoverPayload(newAdmin)`. Any account can send it. Gives the first
   * ledger in which `finishRecovery` goes through.
   */
  startRecovery(newAdmin: string, proof: GuardianProof): Promise<Sent<number>> {
    return guarded(
      this.write(() => this.client.start_recovery({ new_admin: newAdmin, proof: proofArg(proof)! })),
    );
  }

  /** Completes a recovery whose delay has passed. Any account can send it. */
  finishRecovery(): Promise<Sent<void>> {
    return this.write(() => this.client.finish_recovery()).then(done);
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
  private async write<T>(
    make: () => Promise<AssembledTransaction<T>>,
    /**
     * For a call that moves the token: which way, and whether a number is
     * the contract's own error for this call rather than the token's.
     */
    token?: { moves: 'in' | 'out'; own?: (code: string) => Promise<boolean> },
  ): Promise<Sent<Unwrapped<T>>> {
    this.me();
    let busy = 0;
    let unpriced = 0;
    for (let attempt = 1; ; attempt += 1) {
      try {
        let assembled: AssembledTransaction<T>;
        try {
          assembled = await make();
        } catch (error) {
          // The server was too busy to price the call ("preflight queue
          // full"). Nothing is signed yet, so it is simply asked again.
          if (isServerAnswer(error) && (unpriced += 1) <= BUSY_ATTEMPTS) {
            await pause(1000 * unpriced);
            attempt -= 1;
            continue;
          }
          throw error;
        }
        if (this.maxFee !== undefined) {
          // What the transaction offers to pay: the network's charge for what
          // the call reads, writes and keeps, as the simulation priced it.
          const asked = (assembled as { built?: { fee?: string } }).built?.fee;
          // A limit that cannot be checked is not passed: nothing is sent.
          if (asked === undefined)
            throw new NotSentError(
              'the fee of this call could not be read, so its limit could not be checked. Nothing was sent',
            );
          const fee = BigInt(asked);
          if (fee > this.maxFee) throw new FeeTooHighError(fee, this.maxFee);
        }
        const watch = dropWatcher(this.network, assembled);
        let sent: Awaited<ReturnType<typeof assembled.signAndSend>>;
        try {
          sent = await assembled.signAndSend({ watcher: watch });
        } catch (error) {
          if (error instanceof Dropped) throw error;
          // A send that was not answered at all may have arrived: the
          // transaction is signed and nothing says the network refused it.
          const unanswered = !watch.hash();
          if (unanswered && (notTaken(error) || !watch.adopt())) throw error;
          // The transaction is in a queue, or may be, and the wait for it
          // broke: the send or a read of its status failed, or the SDK
          // stopped waiting. That says nothing about the transaction, which
          // may be applied any moment. Reporting a failure here would have
          // the caller do it again and get it twice, so the same
          // transaction is followed to its end.
          let seen: rpc.Api.GetTransactionResponse;
          try {
            seen = await watch.follow(unanswered);
          } catch (gone) {
            // It ran out, and the network may never have had it: not a
            // collision with another transaction, so not made again here.
            if (unanswered && gone instanceof Dropped && !gone.outrun) {
              throw new NotSentError(
                'the network did not take the transaction before it ran out. Nothing changed; try again',
              );
            }
            throw gone;
          }
          if (seen.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
            throw new TransactionFailedError(watch.hash(), String(seen.status));
          }
          const parse = (assembled.options as { parseResultXdr: (value: unknown) => T }).parseResultXdr;
          return { value: unwrap(parse(seen.returnValue)), hash: watch.hash() };
        }
        const hash = sent.sendTransactionResponse?.hash ?? '';
        const status = sent.getTransactionResponse?.status;
        if (status !== rpc.Api.GetTransactionStatus.SUCCESS) {
          throw new TransactionFailedError(hash, String(status ?? 'unknown'));
        }
        return { value: unwrap(sent.result), hash };
      } catch (error) {
        if (error instanceof FeeTooHighError) throw error;
        if (error instanceof TransactionFailedError && attempt < WRITE_ATTEMPTS) continue;
        if (error instanceof Dropped) {
          // Proven never to be applied, so sending the call again cannot do it twice.
          if (attempt < REFUSED_ATTEMPTS) continue;
          throw new NotSentError(
            'the transaction was pushed aside by other transactions of the same key and was not applied. Nothing changed; try again',
          );
        }
        // The network did not take the transaction at all. It is in no
        // queue, so nothing can come of it, and the call is built and sent
        // again: a busy network a few seconds later, a refusal (another
        // transaction of the same key went through first) straight away.
        const refused = notTaken(error);
        if (refused) {
          if (refused.busy ? (busy += 1) <= BUSY_ATTEMPTS : attempt < REFUSED_ATTEMPTS) {
            if (refused.busy) await pause(2000);
            continue;
          }
          throw new NotSentError(refused.text);
        }
        if (token) {
          // The token numbers its errors as the contract does; said as the token's where it is.
          const code = contractErrorCode(error);
          const words = tokenRefusal(code, token.moves);
          if (code && words && !(await token.own?.(code).catch(() => true))) throw new Error(words);
        }
        rethrow(error);
      }
    }
  }
}

/**
 * Signs calls for `signer`, and first marks each one so that no other call
 * is the same transaction, however alike the two are.
 *
 * A transaction is its account, its sequence number and its content. Two
 * programs that make the very same call with one key in the same moment
 * would build one and the same transaction: the ledger applies it once and
 * both are told it succeeded, for example with the same new invoice. The
 * mark is the time the transaction is valid from: a random moment in the
 * past, which every ledger satisfies and which is part of what is signed.
 * (A memo would be the usual place; the network refuses one on a contract
 * call.) With it they are two transactions. One gets in, the other is pushed
 * aside, noticed, and made again, and each program gets a result of its own.
 * Nothing the contract sees and nothing that was simulated changes.
 */
function markingSigner(signer: Keypair, networkPassphrase: string) {
  return async (unsigned: string) => {
    const tx = TransactionBuilder.fromXDR(unsigned, networkPassphrase);
    if ('innerTransaction' in tx || !tx.timeBounds) {
      tx.sign(signer);
      return { signedTxXdr: tx.toXDR(), signerAddress: signer.publicKey() };
    }
    const mark = 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % MARKS);
    // A copy keeps what a contract call declares it reads and pays for only when told to.
    const ext = (
      tx.toEnvelope() as unknown as { value?: { tx?: { ext?: { type?: string; value?: unknown } } } }
    ).value?.tx?.ext;
    const marked = TransactionBuilder.cloneFrom(tx, {
      timebounds: { minTime: mark, maxTime: tx.timeBounds.maxTime },
      ...(ext?.type === 'sorobanData' ? { sorobanData: ext.value as xdr.SorobanTransactionData } : {}),
    }).build();
    // Only the time it is valid from may differ; anything else and the copy is not used.
    if (
      marked.fee !== tx.fee ||
      marked.sequence !== tx.sequence ||
      marked.operations.length !== tx.operations.length
    ) {
      tx.sign(signer);
      return { signedTxXdr: tx.toXDR(), signerAddress: signer.publicKey() };
    }
    marked.sign(signer);
    return { signedTxXdr: marked.toXDR(), signerAddress: signer.publicKey() };
  };
}

/** How many different marks there are: every second up to September 2020, long past for any ledger. */
const MARKS = 1_600_000_000;

/**
 * Seconds without any answer from the server, after a send that was not
 * answered either, before the outcome is reported as unknown.
 */
const SILENCE = 30;

/** A transaction that was sent and is proven never to be applied. */
class Dropped extends Error {
  constructor(
    readonly hash: string,
    /** Its sequence number was used by another transaction; otherwise its time ran out. */
    readonly outrun: boolean,
  ) {
    super(`transaction ${hash} was not applied and cannot be any more`);
    this.name = 'Dropped';
  }
}

/** The sequence number of an account, with the ledger the server read it from. */
async function sequenceAt(server: rpc.Server, address: string): Promise<At<bigint> | undefined> {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }),
  );
  const found = await server.getLedgerEntries(key);
  const data = found.entries[0]?.val as unknown as
    { type?: string; value?: { seqNum?: { toString(): string } } } | undefined;
  if (data?.type !== 'account' || data.value?.seqNum === undefined) return undefined;
  return { value: BigInt(data.value.seqNum.toString()), ledger: found.latestLedger };
}

/**
 * Tells when a transaction that was sent can never be applied.
 *
 * A transaction a server took into its queue is not yet in a ledger. When
 * another transaction of the same account gets in first, this one is
 * dropped without a word, and waiting for it means waiting until its time
 * runs out. Two things prove it gone. Its account's sequence number has
 * reached its own while no ledger up to and past that point holds it: the
 * number is spent, and a transaction is valid for one number only. Or a ledger closed
 * after its time bound without it. Either has to be seen twice, in answers
 * that say the transaction is unknown, so one answer taken in the middle of
 * the server's writes does not decide it.
 */
class DropProof {
  private usedAt: number | undefined;
  private looking = false;
  private seen = 0;

  constructor(
    private readonly server: rpc.Server,
    private readonly source: string,
    private readonly sequence: bigint,
    private readonly expires: number,
  ) {}

  /** Takes one "not found" answer about the transaction; returns the proof once there is one. */
  note(answer: {
    latestLedger: number;
    latestLedgerCloseTime: number | string;
  }): 'outrun' | 'expired' | undefined {
    const expired = this.expires > 0 && Number(answer.latestLedgerCloseTime) > this.expires;
    // A ledger later than the one the spent number was read from: by then the
    // server has had a whole ledger to learn of the transaction, were it applied.
    const outrun = this.usedAt !== undefined && answer.latestLedger > this.usedAt;
    if (expired || outrun) {
      this.seen += 1;
      return this.seen >= 2 ? (outrun ? 'outrun' : 'expired') : undefined;
    }
    if (this.usedAt === undefined && !this.looking) {
      this.looking = true;
      sequenceAt(this.server, this.source)
        .then((now) => {
          if (now && now.value >= this.sequence) this.usedAt = now.ledger;
        })
        // A read that failed says nothing; the next answer asks again.
        .catch(() => {})
        .finally(() => {
          this.looking = false;
        });
    }
    return undefined;
  }
}

/** The account and sequence number a signed transaction spends, and when its time runs out. */
function spends(tx: unknown): { source: string; sequence: bigint; expires: number } | undefined {
  const outer = tx as { innerTransaction?: unknown } | undefined;
  const inner = (outer?.innerTransaction ?? outer) as
    { source?: string; sequence?: string; timeBounds?: { maxTime?: string } } | undefined;
  if (!inner?.source || !inner.sequence) return undefined;
  return {
    source: inner.source,
    sequence: BigInt(inner.sequence),
    expires: Number(inner.timeBounds?.maxTime ?? 0),
  };
}

/**
 * What the Stellar SDK is handed while it waits for a call it sent: it
 * stops the wait as soon as the transaction is proven gone, instead of
 * after the five minutes the SDK would give it.
 */
function dropWatcher(network: Network, assembled: { signed?: unknown }) {
  const server = rpcServer(network);
  let hash = '';
  let expires = 0;
  let proof: DropProof | undefined;
  const note = (answer: rpc.Api.GetTransactionResponse) => {
    if (answer.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return;
    const gone = proof?.note(answer);
    if (gone) throw new Dropped(hash, gone === 'outrun');
  };
  const watchFor = (its: string) => {
    hash = its;
    const spent = spends(assembled.signed);
    if (!spent) return;
    expires = spent.expires;
    proof = new DropProof(server, spent.source, spent.sequence, spent.expires);
  };
  return {
    onSubmitted: (response?: { hash?: string }) => watchFor(response?.hash ?? ''),
    /**
     * Takes up the signed transaction when its send was never answered, so
     * that it can be followed by its own hash. False when nothing was signed.
     */
    adopt: (): boolean => {
      const signed = assembled.signed as { hash?: () => Uint8Array } | undefined;
      if (typeof signed?.hash !== 'function') return false;
      watchFor(Buffer.from(signed.hash()).toString('hex'));
      return hash !== '';
    },
    onProgress: (answer?: rpc.Api.GetTransactionResponse) => {
      if (answer) note(answer);
    },
    /** The hash of the transaction once a server took it into its queue; empty before that. */
    hash: () => hash,
    /**
     * Looks for the transaction until the ledger has applied it, or it is
     * proven gone (`Dropped`). A read that fails is made again. When its
     * time has long run out and no read has worked since, the outcome is
     * not known, and that is what is reported, with the hash to look up.
     */
    follow: async (unanswered = false): Promise<rpc.Api.GetTransactionResponse> => {
      const giveUp = (expires > 0 ? expires * 1000 : Date.now() + 300_000) + 120_000;
      const silence = Date.now() + SILENCE * 1000;
      let heard = false;
      // With a send that was not answered the transaction may be in no
      // queue at all. Handing over the same signed transaction again cannot
      // apply it twice, so that is done until a server answers for it.
      let handOver = unanswered ? 3 : 0;
      for (;;) {
        let answer: rpc.Api.GetTransactionResponse | undefined;
        try {
          answer = await server.getTransaction(hash);
          heard = true;
        } catch {
          // Says nothing about the transaction; asked again.
        }
        if (answer && answer.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return answer;
        if (answer && handOver > 0) {
          handOver -= 1;
          try {
            const again = await server.sendTransaction(
              assembled.signed as Parameters<typeof server.sendTransaction>[0],
            );
            if (again.status !== 'TRY_AGAIN_LATER') handOver = 0;
          } catch {
            // Not answered again; the next round tries once more.
          }
        }
        if (answer) note(answer);
        // No answer to the send and none to any read since: the server
        // cannot be reached, and waiting out the transaction's time would
        // tell nothing more.
        if (Date.now() > giveUp || (unanswered && !heard && Date.now() > silence)) {
          throw new OutcomeUnknownError(hash);
        }
        await pause(1000);
      }
    },
  };
}

/**
 * Reads the Stellar SDK's report of a send the network did not accept. It
 * comes as a sentence followed by the server's answer as JSON.
 */
function notTaken(error: unknown): { busy: boolean; text: string } | undefined {
  const text = error instanceof Error ? error.message : '';
  if (!text.startsWith('Sending the transaction to the network failed')) return undefined;
  if (/"status":\s*"TRY_AGAIN_LATER"/.test(text)) {
    return {
      busy: true,
      text: 'the network is too busy to take the transaction right now. Nothing was sent and nothing changed; try again in a moment',
    };
  }
  if (/"status":\s*"ERROR"/.test(text)) {
    // The result code is printed as `tx_bad_seq`, or `txBadSeq` by older versions.
    const printed = /"(tx_[a-z_]+|tx[A-Z][A-Za-z]+)"/.exec(text)?.[1] ?? '';
    const code = printed.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    const why: Record<string, string> = {
      txBadSeq: ': another transaction of the same key went through first',
      txInsufficientBalance: ': the account does not hold enough XLM for the fee',
      txInsufficientFee: ': its fee is too low right now',
      txNoAccount: ': the signing account does not exist on this network',
    };
    const reason = why[code] ?? (code ? ` (its code: ${code})` : '');
    return {
      busy: false,
      text: `the network refused the transaction${reason}. Nothing was sent and nothing changed`,
    };
  }
  return undefined;
}

/** How many times a call is sent again when the network says it is too busy to take it. */
const BUSY_ATTEMPTS = 5;

/** How many times a call is built and sent before a refusal by the network is reported. */
const REFUSED_ATTEMPTS = 3;

/** How many times a read is asked before a failing connection is reported. */
const READ_ATTEMPTS = 3;

/** How many times a call is sent before a failure on the ledger is reported. */
const WRITE_ATTEMPTS = 8;

type Unwrapped<T> = T extends { unwrap(): infer U } ? U : T;

const done = (sent: Sent<unknown>): Sent<void> => ({ value: undefined, hash: sent.hash });

/**
 * A guardian signature that does not verify stops the call inside the
 * ledger's own check, which answers with a host error and not with one of
 * the contract's. That is said here in words.
 */
async function guarded<T>(sending: Promise<T>): Promise<T> {
  try {
    return await sending;
  } catch (error) {
    if (/Error\(Crypto,/.test(String((error as Error)?.message ?? error))) throw new GuardianSignatureError();
    throw error;
  }
}

/** A proof in the shape the contract call takes. */
function proofArg(proof: GuardianProof | undefined): { key: Buffer; signature: Buffer } | undefined {
  return proof ? { key: Buffer.from(proof.key), signature: Buffer.from(proof.signature) } : undefined;
}

/** The guardian key as the contract reports it. */
export interface GuardianState {
  /** SHA-256 of the public key, in hex. */
  keyHash: string;
  /** How many ledgers a recovery waits before it can be finished. */
  delayLedgers: number;
  /** The number the guardian's next message has to carry. */
  nonce: number;
}

/** A change of admin started by the guardian. */
export interface RecoveryState {
  newAdmin: string;
  /** The first ledger in which it can be finished. */
  readyLedger: number;
}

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
 * that holds the key (Varial, a hardware signer) to sign.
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
    '6': tokenRefusal('6', 'out')!,
    '14': tokenRefusal('14', 'out')!,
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

const BUSY_TOO_LONG =
  'the network was too busy to take the transaction while there was still time to send it. Nothing was paid; start again';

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
  /**
   * `margin`: seconds of validity below which it is not sent at all,
   * `SEND_MARGIN` unless given. `silence`: seconds without any answer from
   * the server, after a send that was not answered either, before the
   * outcome is reported as unknown; thirty unless given.
   */
  options: { margin?: number; silence?: number } = {},
): Promise<string> {
  const server = rpcServer(network);
  const tx = TransactionBuilder.fromXDR(signedXdr, network.networkPassphrase);
  const expires = Number((tx as { timeBounds?: { maxTime?: string } }).timeBounds?.maxTime ?? 0);
  const left = expires > 0 ? expires - Date.now() / 1000 : Infinity;
  // A signer that took too long: sent now it would run out before a ledger
  // takes it, or be refused outright. It is not sent at all, and the
  // answer is immediate instead of a wait for something that will not come.
  const margin = options.margin ?? SEND_MARGIN;
  if (left < margin) throw new Error(TOO_LATE);
  const hash = Buffer.from(tx.hash()).toString('hex');
  // A send with no answer may have arrived all the same. From then on the
  // transaction may be in a queue whatever a later send says, so nothing
  // below reports it as not paid without proof from the ledger.
  let unanswered = false;
  const send = async () => {
    try {
      return await server.sendTransaction(tx);
    } catch {
      unanswered = true;
      return undefined;
    }
  };
  let sent = await send();
  // A busy network asks to be tried again; the transaction is in no queue yet.
  for (let again = 0; sent?.status === 'TRY_AGAIN_LATER' && again < 3; again += 1) {
    await pause(2000);
    // Waiting used up validity. The same floor holds for every try, not only the first.
    if (expires > 0 && expires - Date.now() / 1000 < margin) throw new Error(BUSY_TOO_LONG);
    sent = await send();
  }
  if (!unanswered && sent?.status === 'TRY_AGAIN_LATER') {
    throw new Error(
      'the network is too busy to take the transaction right now. Nothing was paid; try again in a moment',
    );
  }
  if (!unanswered && sent?.status === 'ERROR') {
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
  const spent = spends(tx);
  const proof = spent ? new DropProof(server, spent.source, spent.sequence, expires) : undefined;
  // After a send without an answer the transaction may be in no queue at
  // all. Once a server answers that it does not know it, the same signed
  // transaction is handed over again, a few times: sent twice it still
  // cannot be applied twice.
  let handOver = unanswered && (!sent || sent.status === 'TRY_AGAIN_LATER') ? 3 : 0;
  let heard = sent !== undefined;
  const silence = Date.now() + (options.silence ?? SILENCE) * 1000;
  for (;;) {
    let seen: rpc.Api.GetTransactionResponse | undefined;
    try {
      seen = await server.getTransaction(hash);
      heard = true;
    } catch {
      // A read that failed, for whatever reason, says nothing about the
      // transaction. It was sent, so it is looked for again; stopping here
      // would report a payment as failed that may be on the ledger.
    }
    if (seen?.status === rpc.Api.GetTransactionStatus.SUCCESS) return hash;
    if (seen?.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(
        `transaction ${hash} was taken into a ledger and failed there. Nothing was paid; check the balance and start again`,
      );
    }
    // A ledger that closed after the transaction's time ran out cannot hold
    // it, and neither can any later one; and once another transaction of
    // the same account has used its sequence number, no ledger will take
    // it. The server answering has read that far and does not know the
    // transaction: it was not included.
    const gone = seen?.status === rpc.Api.GetTransactionStatus.NOT_FOUND ? proof?.note(seen) : undefined;
    if (gone === 'expired') {
      throw new Error(
        `transaction ${hash} was not included before it expired; nothing was paid and it can be sent again`,
      );
    }
    if (gone === 'outrun') {
      throw new Error(
        `transaction ${hash} was not included: another transaction of the same account went through first. Nothing was paid; start again`,
      );
    }
    if (
      seen?.status === rpc.Api.GetTransactionStatus.NOT_FOUND &&
      handOver > 0 &&
      (expires === 0 || expires - Date.now() / 1000 >= margin)
    ) {
      handOver -= 1;
      const again = await send();
      if (again && again.status !== 'TRY_AGAIN_LATER') handOver = 0;
    }
    if (unanswered && !heard && Date.now() > silence) {
      throw new Error(
        `transaction ${hash} was sent and no answer came back, to the send or to anything asked since. It may have gone through: look it up before paying again`,
      );
    }
    if (Date.now() > giveUp) {
      throw new Error(
        `transaction ${hash} was sent and the server does not show it yet. It may still go through: look it up before paying again`,
      );
    }
    await pause(1000);
  }
}

/**
 * What a prepared transaction offers to pay the network at most, in stroops
 * (ten-millionths of an XLM): what `buildPayment`, `buildCollect` and
 * `buildCall` return, before or after it is signed. The ledger charges this
 * or a little less. Show it to whoever is about to sign: on a network that
 * holds more than its target of contract data the same call can cost many
 * times what it cost the day before.
 */
export function feeOf(xdr: string, network: Network): bigint {
  const tx = TransactionBuilder.fromXDR(xdr, network.networkPassphrase);
  return BigInt(tx.fee);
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
  /**
   * Called once the transaction is built and signed, right before it is
   * handed to the network. Until then nothing can be on its way.
   */
  sending?: () => void;
  /** The most the payment may pay the network, in stroops. More than that and nothing is sent. */
  maxFee?: bigint;
}): Promise<string> {
  const { network, signer, sending, maxFee, ...payment } = options;
  const built = await buildPayment({ ...payment, network, from: signer.publicKey() });
  if (maxFee !== undefined) {
    const fee = feeOf(built, network);
    if (fee > maxFee) throw new FeeTooHighError(fee, maxFee);
  }
  const tx = TransactionBuilder.fromXDR(built, network.networkPassphrase);
  tx.sign(signer);
  sending?.();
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

/**
 * The same client, with every call offering `INCLUSION_FEE` unless the call
 * names a fee of its own. The client's own default is the network minimum,
 * which a busy ledger refuses.
 */
function biddingClient(client: Client): Client {
  const funcs = client.spec.funcs() as unknown as { name: unknown; inputs: unknown[] }[];
  const inputs = new Map<string, number>(funcs.map((func) => [String(func.name), func.inputs.length]));
  return new Proxy(client, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      const takes = typeof name === 'string' ? inputs.get(name) : undefined;
      if (typeof value !== 'function' || takes === undefined) return value;
      return (...given: unknown[]) => {
        // A method that takes arguments has its options second; one that takes none has them first.
        const at = takes > 0 ? 1 : 0;
        const args = [...given];
        args[at] = { fee: INCLUSION_FEE, ...((args[at] as object | undefined) ?? {}) };
        return (value as (...all: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}
