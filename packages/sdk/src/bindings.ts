// Generated from the contract by `npm run bindings`. Do not edit by hand.
/* eslint-disable */
import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  ClientOptions as ContractClientOptions,
  MethodOptions,
  Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";






/**
 * What an account does with money the moment it comes in. The shares are
 * paid first, each from the whole incoming amount; what is left is sent to
 * `forward` if that is set, and stays in the account otherwise.
 */
export interface Rule {
  forward: Option<string>;
  shares: Array<Share>;
}


/**
 * What an attester reports: this event moved `amount` of `token` to the
 * contract with muxed id `id`.
 */
export interface Claim {
  amount: i128;
  event: EventRef;
  /**
 * The address the event names as the sender, or none for a mint. It is
 * where an invoice that returns excess payments sends them.
 */
from: Option<string>;
  id: u64;
  token: string;
}


/**
 * One part of a split: `bps` basis points of every incoming amount go to
 * account `to`.
 */
export interface Share {
  bps: u32;
  to: u64;
}


/**
 * What a subscriber agrees to. Every bound is the subscriber's.
 */
export interface Terms {
  /**
 * Unix time after which nothing can be charged. 0 never expires.
 */
expires_at: u64;
  /**
 * Most that can be charged within one period.
 */
limit: i128;
  /**
 * Most that can ever be charged. 0 sets no such cap.
 */
max_total: i128;
  /**
 * Account that is paid, and whose owner charges.
 */
merchant: u64;
  /**
 * Length of a period in seconds.
 */
period: u64;
  token: string;
}


/**
 * Deployment settings. Changed only by the admin.
 */
export interface Config {
  /**
 * Account that receives the fees.
 */
fee_account: u64;
  /**
 * Fee taken from settled invoices, in basis points.
 */
fee_bps: u32;
  /**
 * Challenge window in ledgers between reaching the threshold and the
 * credit becoming spendable. 0 credits at once.
 */
maturity_ledgers: u32;
  /**
 * When false, only the admin opens accounts.
 */
open_registration: boolean;
  /**
 * How many distinct attesters must report the same deposit before it
 * is credited.
 */
threshold: u32;
}


/**
 * A pooled account. Its deposit address is the contract address muxed
 * with the account id.
 */
export interface Account {
  created_ledger: u32;
  /**
 * How many times the account has changed owner. Permissions an owner
 * gave carry this number and die when it moves on, so they stay dead
 * even if the account later returns to the same address.
 */
handovers: u32;
  owner: string;
}


/**
 * A payment request with its own deposit address.
 */
export interface Invoice {
  /**
 * Amount due.
 */
amount: i128;
  created_at: u64;
  /**
 * Held by the invoice: a partial payment while open, afterwards
 * overpayments and late payments. Refundable or sweepable.
 */
escrow: i128;
  /**
 * Unix time after which the invoice no longer settles. 0 never expires.
 */
expires_at: u64;
  /**
 * Free text for the merchant, e.g. an order number.
 */
memo: string;
  /**
 * Account that is paid.
 */
merchant: u64;
  /**
 * Everything ever received for this invoice.
 */
received: i128;
  /**
 * When true, money the invoice did not ask for goes straight back to
 * whoever sent it: the part above the amount due, and any payment that
 * arrives after the invoice is paid, cancelled or expired.
 */
refund_excess: boolean;
  status: InvoiceStatus;
  token: string;
}


/**
 * The accepted claim for a ledger event. Kept forever, so the same event
 * is never credited twice.
 */
export interface Receipt {
  amount: i128;
  claim_hash: Buffer;
  id: u64;
  /**
 * The sender the claim named.
 */
payer: Option<string>;
  /**
 * First ledger at which a pending receipt can be finalized.
 */
ready_ledger: u32;
  status: ReceiptStatus;
  token: string;
}


/**
 * Position of one event on the ledger. It identifies a deposit uniquely.
 */
export interface EventRef {
  event_index: u32;
  ledger: u32;
  op_index: u32;
  tx_hash: Buffer;
}


/**
 * A change of admin started by the guardian key.
 */
export interface Recovery {
  new_admin: string;
  /**
 * The first ledger in which it can be finished.
 */
ready_ledger: u32;
}


/**
 * What `guardian` answers.
 */
export interface GuardianInfo {
  delay_ledgers: u32;
  /**
 * SHA-256 of the key.
 */
key_hash: Buffer;
  /**
 * The number the next message of the guardian key has to carry.
 */
nonce: u32;
}


/**
 * A standing permission from one account to another: the merchant may
 * take up to `limit` per period, without a new signature each time, and
 * never more than `max_total` in all.
 */
export interface Subscription {
  active: boolean;
  charged_in_period: i128;
  charged_total: i128;
  /**
 * Unix time after which nothing can be charged. 0 never expires.
 */
expires_at: u64;
  /**
 * The paying account's `handovers` when it was agreed.
 */
handovers: u32;
  /**
 * Most that can be charged within one period.
 */
limit: i128;
  /**
 * Most that can ever be charged. 0 sets no such cap.
 */
max_total: i128;
  /**
 * Account that is paid, and whose owner charges.
 */
merchant: u64;
  /**
 * The owner who agreed to it. A subscription ends when the paying
 * account changes hands.
 */
owner: string;
  /**
 * Length of a period in seconds.
 */
period: u64;
  /**
 * Start of the period the counters below belong to.
 */
period_start: u64;
  token: string;
}

/**
 * Result of `attest`.
 */
export enum AttestOutcome {
  Recorded = 0,
  Pending = 1,
  Credited = 2,
}


/**
 * The guardian's word on one action: its key and its signature over the
 * message for that action.
 */
export interface GuardianProof {
  key: Buffer;
  signature: Buffer;
}

export enum InvoiceStatus {
  Open = 0,
  Paid = 1,
  Expired = 2,
  Cancelled = 3,
}

export enum ReceiptStatus {
  Pending = 0,
  Credited = 1,
}

/**
 * Every way a Berth call can fail. The numbers are part of the public
 * interface and never change meaning between versions.
 */
export const Errors = {
  /**
   * The contract is paused by its admin.
   */
  1: {message:"Paused"},
  /**
   * An amount was zero or negative.
   */
  2: {message:"InvalidAmount"},
  /**
   * The configuration is not acceptable (threshold, fee, attester list).
   */
  3: {message:"InvalidConfig"},
  /**
   * No account with this id.
   */
  4: {message:"AccountNotFound"},
  /**
   * The account does not hold enough of the token.
   */
  5: {message:"InsufficientBalance"},
  /**
   * The caller is not on the attester list.
   */
  6: {message:"NotAttester"},
  /**
   * A different claim was already accepted for the same ledger event.
   */
  7: {message:"ConflictingReceipt"},
  /**
   * The claim was vetoed during its challenge window.
   */
  8: {message:"ClaimRejected"},
  /**
   * Crediting the claim would make liabilities exceed the tokens held.
   */
  9: {message:"NotBacked"},
  /**
   * No receipt for this ledger event.
   */
  10: {message:"ReceiptNotFound"},
  /**
   * The receipt is not waiting in the challenge window.
   */
  11: {message:"ReceiptNotPending"},
  /**
   * The challenge window has not passed yet.
   */
  12: {message:"NotMature"},
  /**
   * No invoice with this id.
   */
  13: {message:"InvoiceNotFound"},
  /**
   * The invoice is still open, so its escrow cannot be moved.
   */
  14: {message:"InvoiceOpen"},
  /**
   * The invoice is not open any more.
   */
  15: {message:"InvoiceClosed"},
  /**
   * The invoice does not hold that much in escrow.
   */
  16: {message:"InsufficientEscrow"},
  /**
   * The allowance is missing, expired or too small.
   */
  17: {message:"AllowanceExceeded"},
  /**
   * Only the admin opens accounts on this deployment.
   */
  18: {message:"RegistrationClosed"},
  /**
   * There is no admin handover waiting to be accepted.
   */
  19: {message:"NoPendingAdmin"},
  /**
   * The claim refers to a ledger that has not closed yet.
   */
  20: {message:"EventFromFuture"},
  /**
   * The id is not valid for this operation (an account id where an
   * invoice id is needed, or the other way round).
   */
  21: {message:"InvalidId"},
  /**
   * The invoice expiry is not in the future.
   */
  22: {message:"InvalidExpiry"},
  /**
   * The invoice is denominated in a different token.
   */
  23: {message:"WrongToken"},
  /**
   * The claim was not rejected, so there is nothing to reinstate.
   */
  24: {message:"ClaimNotRejected"},
  /**
   * No ids are left: the account limit is reached, or this account has
   * used all its invoice numbers.
   */
  25: {message:"OutOfIds"},
  /**
   * The rule is empty, shares more than everything, or names a target
   * that cannot be paid.
   */
  26: {message:"InvalidRule"},
  /**
   * There is no such subscription.
   */
  27: {message:"SubscriptionNotFound"},
  /**
   * The subscription was cancelled, has expired, or the paying account
   * has changed owner.
   */
  28: {message:"SubscriptionEnded"},
  /**
   * The charge is above what the subscriber allowed for this period or
   * in total.
   */
  29: {message:"LimitExceeded"},
  /**
   * The caller is neither the subscriber nor the merchant.
   */
  30: {message:"NotParty"},
  /**
   * Drop addresses are not turned on for this contract.
   */
  31: {message:"DropsNotEnabled"},
  /**
   * Nothing is waiting at that drop address.
   */
  32: {message:"NothingToCollect"},
  /**
   * The drop code is already set and cannot be changed.
   */
  33: {message:"DropsAlreadyEnabled"},
  /**
   * No guardian key is set.
   */
  34: {message:"GuardianNotSet"},
  /**
   * A guardian key is set, so this call needs its signature too.
   */
  35: {message:"GuardianSignatureNeeded"},
  /**
   * No recovery has been started.
   */
  36: {message:"NoRecovery"},
  /**
   * The recovery cannot be finished yet: its delay has not passed.
   */
  37: {message:"RecoveryNotReady"},
  /**
   * The key that came with a guardian signature is not the guardian key.
   */
  38: {message:"WrongGuardianKey"}
}





































export interface Client {
  /**
   * Construct and simulate a rule transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The account's rule for incoming money, if it has one.
   */
  rule: ({id}: {id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Rule>>>

  /**
   * Construct and simulate a admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  admin: (options?: MethodOptions) => Promise<AssembledTransaction<string>>

  /**
   * Construct and simulate a since transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The ledger this contract was deployed in. Nothing about it happened
   * earlier, so a reader of its history starts here.
   */
  since: (options?: MethodOptions) => Promise<AssembledTransaction<u32>>

  /**
   * Construct and simulate a attest transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Reports a transfer event that paid this contract through a muxed
   * address. Signed by an attester.
   * 
   * The claim is credited once `threshold` distinct attesters have
   * reported exactly the same claim, provided the contract holds enough
   * of the token to back it. With a challenge window the credit waits
   * as a pending receipt until `finalize`.
   * 
   * Reporting a claim twice is harmless: the call returns the current
   * state of the claim and changes nothing.
   */
  attest: ({attester, claim}: {attester: string, claim: Claim}, options?: MethodOptions) => Promise<AssembledTransaction<Result<AttestOutcome>>>

  /**
   * Construct and simulate a charge transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Takes `amount` under a subscription and credits it to the merchant
   * as income. Signed by the merchant's owner. Fails without changing
   * anything when the amount is above what the subscriber allowed for
   * this period or in total, or above the payer's balance.
   */
  charge: ({payer, number, amount}: {payer: u64, number: u32, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a config transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  config: (options?: MethodOptions) => Promise<AssembledTransaction<Config>>

  /**
   * Construct and simulate a paused transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  paused: (options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a reject transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Vetoes a pending receipt. Signed by the admin. The reserved amount
   * is released and this exact claim is refused from now on, while a
   * correct claim for the same event can still be attested. A veto made
   * by mistake is undone with `reinstate`.
   */
  reject: ({event}: {event: EventRef}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a account transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  account: ({id}: {id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Account>>>

  /**
   * Construct and simulate a approve transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lets `spender` move up to `amount` of `token` out of account `id`
   * with `transfer_from`, until `expiration_ledger`. Signed by the
   * account owner. Replaces any earlier allowance; an amount of 0
   * revokes it.
   */
  approve: ({id, spender, token, amount, expiration_ledger}: {id: u64, spender: string, token: string, amount: i128, expiration_ledger: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a balance transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  balance: ({id, token}: {id: u64, token: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a collect transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Brings in what was sent to the drop address of `to` and credits it,
   * exactly as much as arrived. Anyone may call it and nobody has to be
   * trusted: the money can only go to this contract, and only for the
   * id its address was derived from. Returns the amount credited.
   * 
   * A drop address behaves like the W address of the same id with the
   * attesters taken out. What the id names is decided when the money is
   * collected. Money for an id that names nothing then, or in a token an
   * invoice is not denominated in, is credited to the house account and
   * published as `unmatched`, where the admin can send it on.
   * 
   * The first collection for an id creates its drop, which the caller
   * pays for.
   */
  collect: ({to, token}: {to: u64, token: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a deposit transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves `amount` of `token` from `from` into the contract and credits
   * the account or invoice `to` in the same transaction. Returns the
   * amount credited, which is what the contract actually received.
   */
  deposit: ({from, to, token, amount}: {from: string, to: u64, token: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a invoice transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The invoice as stored, except that an open invoice past its expiry
   * is reported as expired.
   */
  invoice: ({invoice}: {invoice: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Invoice>>>

  /**
   * Construct and simulate a receipt transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  receipt: ({event}: {event: EventRef}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Receipt>>>

  /**
   * Construct and simulate a surplus transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Tokens the contract holds beyond what it owes: deposits that are
   * not attested yet, or tokens sent without an id.
   */
  surplus: ({token}: {token: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a upgrade transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Replaces the contract code. Signed by the admin, and by the guardian
   * key as well when one is set: the code holds everyone's money, so a
   * stolen admin key alone must not be able to replace it.
   */
  upgrade: ({wasm_hash, proof}: {wasm_hash: Buffer, proof: Option<GuardianProof>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a finalize transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Credits a pending receipt whose challenge window has passed. Anyone
   * may call this.
   */
  finalize: ({event}: {event: EventRef}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a guardian transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The guardian key, by its hash, with its delay and the number its next
   * message has to carry. None when no key is set.
   */
  guardian: (options?: MethodOptions) => Promise<AssembledTransaction<Option<GuardianInfo>>>

  /**
   * Construct and simulate a recovery transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The recovery under way, if any.
   */
  recovery: (options?: MethodOptions) => Promise<AssembledTransaction<Option<Recovery>>>

  /**
   * Construct and simulate a set_rule transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Tells account `id` what to do with money the moment it comes in:
   * pay shares of it to other accounts, send the rest to an address
   * outside the contract, or both. Signed by the account owner.
   * Replaces any earlier rule.
   * 
   * A rule acts on income: deposits to the account's address, invoice
   * proceeds and subscription charges. It does not act on transfers
   * between accounts or on shares received from another account's rule.
   * If the token refuses the outgoing transfer, the money stays in the
   * account and the deposit is still credited.
   */
  set_rule: ({id, rule}: {id: u64, rule: Rule}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a transfer transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves `amount` from account `from` to the account or invoice `to`
   * inside the contract. Signed by the owner of `from`.
   */
  transfer: ({from, to, token, amount}: {from: u64, to: u64, token: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a withdraw transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sends `amount` of `token` from account `id` to any address. Signed
   * by the account owner. `to` may be a muxed address, for example an
   * exchange deposit address or another Berth deposit address.
   */
  withdraw: ({id, token, to, amount}: {id: u64, token: string, to: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a allowance transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  allowance: ({id, spender, token}: {id: u64, spender: string, token: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Attesters that have reported this claim so far. Empty once the
   * claim has a receipt.
   */
  approvals: ({claim}: {claim: Claim}, options?: MethodOptions) => Promise<AssembledTransaction<Array<string>>>

  /**
   * Construct and simulate a attesters transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  attesters: (options?: MethodOptions) => Promise<AssembledTransaction<Array<string>>>

  /**
   * Construct and simulate a drop_code transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The code hash drops run, if drop addresses are on.
   */
  drop_code: (options?: MethodOptions) => Promise<AssembledTransaction<Option<Buffer>>>

  /**
   * Construct and simulate a reinstate transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lifts the rejection of a claim, so attesters can report it again.
   * Signed by the admin. Nothing is credited by this call: the claim
   * has to reach the threshold and pass the challenge window anew.
   */
  reinstate: ({claim_hash}: {claim_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_owner transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Hands the account to a new owner. Signed by the current owner.
   */
  set_owner: ({id, new_owner}: {id: u64, new_owner: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a subscribe transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lets the owner of account `terms.merchant` take up to `terms.limit`
   * of `terms.token` from account `payer` in every `terms.period`
   * seconds, without a new signature each time. Signed by the payer's
   * owner, who sets every bound: the amount per period, `max_total` for
   * everything ever charged (0 for no such cap) and `expires_at` as a
   * Unix time (0 for none). Returns the subscription's number within
   * the paying account.
   * 
   * The first period starts now. What is not charged in a period does
   * not carry over to the next.
   */
  subscribe: ({payer, terms}: {payer: u64, terms: Terms}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u32>>>

  /**
   * Construct and simulate a chargeable transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * How much the merchant could charge under the subscription right
   * now: what the subscriber's limits leave, capped by the payer's
   * balance. 0 when the subscription has ended.
   */
  chargeable: ({payer, number}: {payer: u64, number: u32}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a claim_hash transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The hash that identifies a claim in events and receipts.
   */
  claim_hash: ({claim}: {claim: Claim}, options?: MethodOptions) => Promise<AssembledTransaction<Buffer>>

  /**
   * Construct and simulate a clear_rule transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Removes the account's rule. Signed by the account owner.
   */
  clear_rule: ({id}: {id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a invoice_id transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The id of an account's invoice by its number, whether or not it
   * exists yet.
   */
  invoice_id: ({account, number}: {account: u64, number: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a set_config transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Replaces the configuration. Signed by the admin.
   */
  set_config: ({config}: {config: Config}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_paused transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Stops or resumes everything except administration. Signed by the
   * admin.
   */
  set_paused: ({paused}: {paused: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<null>>

  /**
   * Construct and simulate a collectable transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * What is waiting at the drop address of `id` in `token`.
   */
  collectable: ({id, token}: {id: u64, token: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a is_rejected transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Whether the admin rejected the claim with this hash.
   */
  is_rejected: ({claim_hash}: {claim_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a liabilities transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Everything the contract owes in `token`.
   */
  liabilities: ({token}: {token: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a accept_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Completes an admin handover. Signed by the proposed admin.
   */
  accept_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a drop_address transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The drop address of an account or invoice: a contract address of
   * its own, known before anything exists there. A plain transfer to it
   * needs no attester. The token holds the money at that address until
   * `collect` brings it in.
   */
  drop_address: ({id}: {id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<string>>

  /**
   * Construct and simulate a open_account transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Opens an account for `owner` and returns its id. The deposit address
   * is this contract's address muxed with the id.
   * 
   * With open registration the owner signs. Otherwise the admin signs
   * and the owner does not have to.
   */
  open_account: ({owner}: {owner: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a set_guardian transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets, replaces or removes the guardian key: an ML-DSA-65 key that
   * has to sign beside the admin for the code to be replaced, and that
   * can move the admin role after `delay_ledgers`. The key is named by
   * its SHA-256, which is all the contract keeps of it. Signed by the
   * admin. When a key is already set, the change needs that key's
   * signature as well, so the admin key alone cannot take the guard
   * away. Any recovery under way ends.
   */
  set_guardian: ({key_hash, delay_ledgers, proof}: {key_hash: Option<Buffer>, delay_ledgers: u32, proof: Option<GuardianProof>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a subscription transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  subscription: ({payer, number}: {payer: u64, number: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Option<Subscription>>>

  /**
   * Construct and simulate a account_count transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Number of accounts opened so far.
   */
  account_count: (options?: MethodOptions) => Promise<AssembledTransaction<u64>>

  /**
   * Construct and simulate a invoice_count transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Number of invoices the account has created. Its invoices are
   * numbered from 1 to this, and `invoice_id` gives their ids.
   */
  invoice_count: ({account}: {account: u64}, options?: MethodOptions) => Promise<AssembledTransaction<u64>>

  /**
   * Construct and simulate a pending_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  pending_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a propose_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Names the next admin. Signed by the admin. Nothing changes until
   * the named address calls `accept_admin`.
   */
  propose_admin: ({new_admin}: {new_admin: string}, options?: MethodOptions) => Promise<AssembledTransaction<null>>

  /**
   * Construct and simulate a set_attesters transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Replaces the attester list and the threshold together, so the two
   * can never disagree. Signed by the admin.
   */
  set_attesters: ({attesters, threshold}: {attesters: Array<string>, threshold: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_drop_code transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Turns drop addresses on by naming the code every drop runs: the
   * hash of the uploaded `berth-drop` contract. Signed by the admin.
   * It can be set once; drops already paid into must keep working.
   */
  set_drop_code: ({wasm_hash}: {wasm_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a sweep_invoice transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves the whole escrow of a closed invoice to the merchant's
   * balance, minus the fee. Signed by the merchant's owner. This is how
   * a merchant accepts a late payment or keeps an overpayment.
   */
  sweep_invoice: ({invoice}: {invoice: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a transfer_from transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves `amount` from account `from` to the account or invoice `to`
   * using an allowance. Signed by the spender. The destination is the
   * spender's choice, so an allowance is a right to take up to that
   * amount: give one only to an address you would let withdraw it. An
   * allowance stops working when the account changes owner.
   */
  transfer_from: ({spender, from, to, token, amount}: {spender: string, from: u64, to: u64, token: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a cancel_invoice transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Closes an open invoice. Signed by the merchant's owner. Whatever
   * was paid so far stays in escrow and can be refunded or swept.
   */
  cancel_invoice: ({invoice}: {invoice: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_invoice transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates an invoice paid to account `merchant` and returns its id.
   * Signed by the merchant's owner. The invoice's deposit address is
   * this contract's address muxed with the returned id. `expires_at` is
   * a Unix time, or 0 for an invoice that never expires.
   * 
   * With `refund_excess` the invoice keeps nothing it did not ask for:
   * the part of a payment above the amount due, and any payment that
   * arrives once the invoice is paid, cancelled or expired, goes back
   * to its sender in the same transaction that credits it. Use it only
   * where senders can receive a plain transfer; a payment sent from an
   * exchange would return to the exchange, not to its customer.
   */
  create_invoice: ({merchant, token, amount, expires_at, memo, refund_excess}: {merchant: u64, token: string, amount: i128, expires_at: u64, memo: string, refund_excess: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a refund_invoice transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sends `amount` from the escrow of a closed invoice to any address,
   * typically back to the payer. Signed by the merchant's owner.
   */
  refund_invoice: ({invoice, to, amount}: {invoice: u64, to: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a start_recovery transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Starts moving the admin role to `new_admin`, on the word of the
   * guardian key alone. Anyone may send it: the signature is what
   * counts. The move can be finished once the guardian's delay has
   * passed, and returns the first ledger in which it can. A recovery
   * already under way is replaced.
   * 
   * The admin cannot cancel it. An owner who holds both keys ends it by
   * replacing the guardian key, which needs both.
   */
  start_recovery: ({new_admin, proof}: {new_admin: string, proof: GuardianProof}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u32>>>

  /**
   * Construct and simulate a finish_recovery transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Completes a recovery whose delay has passed. Anyone may send it.
   */
  finish_recovery: (options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a guardian_message transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The exact bytes the guardian key signs for an action now, with the
   * context `berth`. A signer builds the same bytes itself; this is here
   * so that it can check them.
   */
  guardian_message: ({action, payload}: {action: u32, payload: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Buffer>>

  /**
   * Construct and simulate a subscription_count transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Number of subscriptions the account has agreed to, numbered from 1.
   */
  subscription_count: ({payer}: {payer: u64}, options?: MethodOptions) => Promise<AssembledTransaction<u32>>

  /**
   * Construct and simulate a cancel_subscription transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Ends a subscription for good. Signed by `caller`, who must be the
   * owner of the paying account or of the merchant account.
   */
  cancel_subscription: ({caller, payer, number}: {caller: string, payer: u64, number: u32}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {admin, attesters, config}: {admin: string, attesters: Array<string>, config: Config},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({admin, attesters, config}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAADVUaGUgYWNjb3VudCdzIHJ1bGUgZm9yIGluY29taW5nIG1vbmV5LCBpZiBpdCBoYXMgb25lLgAAAAAAAARydWxlAAAAAQAAAAAAAAACaWQAAAAAAAYAAAABAAAD6AAAB9AAAAAEUnVsZQ==",
        "AAAAAAAAAAAAAAAFYWRtaW4AAAAAAAAAAAAAAQAAABM=",
        "AAAAAAAAAHRUaGUgbGVkZ2VyIHRoaXMgY29udHJhY3Qgd2FzIGRlcGxveWVkIGluLiBOb3RoaW5nIGFib3V0IGl0IGhhcHBlbmVkCmVhcmxpZXIsIHNvIGEgcmVhZGVyIG9mIGl0cyBoaXN0b3J5IHN0YXJ0cyBoZXJlLgAAAAVzaW5jZQAAAAAAAAAAAAABAAAABA==",
        "AAAAAAAAAbhSZXBvcnRzIGEgdHJhbnNmZXIgZXZlbnQgdGhhdCBwYWlkIHRoaXMgY29udHJhY3QgdGhyb3VnaCBhIG11eGVkCmFkZHJlc3MuIFNpZ25lZCBieSBhbiBhdHRlc3Rlci4KClRoZSBjbGFpbSBpcyBjcmVkaXRlZCBvbmNlIGB0aHJlc2hvbGRgIGRpc3RpbmN0IGF0dGVzdGVycyBoYXZlCnJlcG9ydGVkIGV4YWN0bHkgdGhlIHNhbWUgY2xhaW0sIHByb3ZpZGVkIHRoZSBjb250cmFjdCBob2xkcyBlbm91Z2gKb2YgdGhlIHRva2VuIHRvIGJhY2sgaXQuIFdpdGggYSBjaGFsbGVuZ2Ugd2luZG93IHRoZSBjcmVkaXQgd2FpdHMKYXMgYSBwZW5kaW5nIHJlY2VpcHQgdW50aWwgYGZpbmFsaXplYC4KClJlcG9ydGluZyBhIGNsYWltIHR3aWNlIGlzIGhhcm1sZXNzOiB0aGUgY2FsbCByZXR1cm5zIHRoZSBjdXJyZW50CnN0YXRlIG9mIHRoZSBjbGFpbSBhbmQgY2hhbmdlcyBub3RoaW5nLgAAAAZhdHRlc3QAAAAAAAIAAAAAAAAACGF0dGVzdGVyAAAAEwAAAAAAAAAFY2xhaW0AAAAAAAfQAAAABUNsYWltAAAAAAAAAQAAA+kAAAfQAAAADUF0dGVzdE91dGNvbWUAAAAAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAP1UYWtlcyBgYW1vdW50YCB1bmRlciBhIHN1YnNjcmlwdGlvbiBhbmQgY3JlZGl0cyBpdCB0byB0aGUgbWVyY2hhbnQKYXMgaW5jb21lLiBTaWduZWQgYnkgdGhlIG1lcmNoYW50J3Mgb3duZXIuIEZhaWxzIHdpdGhvdXQgY2hhbmdpbmcKYW55dGhpbmcgd2hlbiB0aGUgYW1vdW50IGlzIGFib3ZlIHdoYXQgdGhlIHN1YnNjcmliZXIgYWxsb3dlZCBmb3IKdGhpcyBwZXJpb2Qgb3IgaW4gdG90YWwsIG9yIGFib3ZlIHRoZSBwYXllcidzIGJhbGFuY2UuAAAAAAAABmNoYXJnZQAAAAAAAwAAAAAAAAAFcGF5ZXIAAAAAAAAGAAAAAAAAAAZudW1iZXIAAAAAAAQAAAAAAAAABmFtb3VudAAAAAAACwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAAAAAAAGY29uZmlnAAAAAAAAAAAAAQAAB9AAAAAGQ29uZmlnAAA=",
        "AAAAAAAAAAAAAAAGcGF1c2VkAAAAAAAAAAAAAQAAAAE=",
        "AAAAAAAAAO5WZXRvZXMgYSBwZW5kaW5nIHJlY2VpcHQuIFNpZ25lZCBieSB0aGUgYWRtaW4uIFRoZSByZXNlcnZlZCBhbW91bnQKaXMgcmVsZWFzZWQgYW5kIHRoaXMgZXhhY3QgY2xhaW0gaXMgcmVmdXNlZCBmcm9tIG5vdyBvbiwgd2hpbGUgYQpjb3JyZWN0IGNsYWltIGZvciB0aGUgc2FtZSBldmVudCBjYW4gc3RpbGwgYmUgYXR0ZXN0ZWQuIEEgdmV0byBtYWRlCmJ5IG1pc3Rha2UgaXMgdW5kb25lIHdpdGggYHJlaW5zdGF0ZWAuAAAAAAAGcmVqZWN0AAAAAAABAAAAAAAAAAVldmVudAAAAAAAB9AAAAAIRXZlbnRSZWYAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAHYWNjb3VudAAAAAABAAAAAAAAAAJpZAAAAAAABgAAAAEAAAPoAAAH0AAAAAdBY2NvdW50AA==",
        "AAAAAAAAAMpMZXRzIGBzcGVuZGVyYCBtb3ZlIHVwIHRvIGBhbW91bnRgIG9mIGB0b2tlbmAgb3V0IG9mIGFjY291bnQgYGlkYAp3aXRoIGB0cmFuc2Zlcl9mcm9tYCwgdW50aWwgYGV4cGlyYXRpb25fbGVkZ2VyYC4gU2lnbmVkIGJ5IHRoZQphY2NvdW50IG93bmVyLiBSZXBsYWNlcyBhbnkgZWFybGllciBhbGxvd2FuY2U7IGFuIGFtb3VudCBvZiAwCnJldm9rZXMgaXQuAAAAAAAHYXBwcm92ZQAAAAAFAAAAAAAAAAJpZAAAAAAABgAAAAAAAAAHc3BlbmRlcgAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAARZXhwaXJhdGlvbl9sZWRnZXIAAAAAAAAEAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAHYmFsYW5jZQAAAAACAAAAAAAAAAJpZAAAAAAABgAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAp5CcmluZ3MgaW4gd2hhdCB3YXMgc2VudCB0byB0aGUgZHJvcCBhZGRyZXNzIG9mIGB0b2AgYW5kIGNyZWRpdHMgaXQsCmV4YWN0bHkgYXMgbXVjaCBhcyBhcnJpdmVkLiBBbnlvbmUgbWF5IGNhbGwgaXQgYW5kIG5vYm9keSBoYXMgdG8gYmUKdHJ1c3RlZDogdGhlIG1vbmV5IGNhbiBvbmx5IGdvIHRvIHRoaXMgY29udHJhY3QsIGFuZCBvbmx5IGZvciB0aGUKaWQgaXRzIGFkZHJlc3Mgd2FzIGRlcml2ZWQgZnJvbS4gUmV0dXJucyB0aGUgYW1vdW50IGNyZWRpdGVkLgoKQSBkcm9wIGFkZHJlc3MgYmVoYXZlcyBsaWtlIHRoZSBXIGFkZHJlc3Mgb2YgdGhlIHNhbWUgaWQgd2l0aCB0aGUKYXR0ZXN0ZXJzIHRha2VuIG91dC4gV2hhdCB0aGUgaWQgbmFtZXMgaXMgZGVjaWRlZCB3aGVuIHRoZSBtb25leSBpcwpjb2xsZWN0ZWQuIE1vbmV5IGZvciBhbiBpZCB0aGF0IG5hbWVzIG5vdGhpbmcgdGhlbiwgb3IgaW4gYSB0b2tlbiBhbgppbnZvaWNlIGlzIG5vdCBkZW5vbWluYXRlZCBpbiwgaXMgY3JlZGl0ZWQgdG8gdGhlIGhvdXNlIGFjY291bnQgYW5kCnB1Ymxpc2hlZCBhcyBgdW5tYXRjaGVkYCwgd2hlcmUgdGhlIGFkbWluIGNhbiBzZW5kIGl0IG9uLgoKVGhlIGZpcnN0IGNvbGxlY3Rpb24gZm9yIGFuIGlkIGNyZWF0ZXMgaXRzIGRyb3AsIHdoaWNoIHRoZSBjYWxsZXIKcGF5cyBmb3IuAAAAAAAHY29sbGVjdAAAAAACAAAAAAAAAAJ0bwAAAAAABgAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAA+kAAAALAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAMNNb3ZlcyBgYW1vdW50YCBvZiBgdG9rZW5gIGZyb20gYGZyb21gIGludG8gdGhlIGNvbnRyYWN0IGFuZCBjcmVkaXRzCnRoZSBhY2NvdW50IG9yIGludm9pY2UgYHRvYCBpbiB0aGUgc2FtZSB0cmFuc2FjdGlvbi4gUmV0dXJucyB0aGUKYW1vdW50IGNyZWRpdGVkLCB3aGljaCBpcyB3aGF0IHRoZSBjb250cmFjdCBhY3R1YWxseSByZWNlaXZlZC4AAAAAB2RlcG9zaXQAAAAABAAAAAAAAAAEZnJvbQAAABMAAAAAAAAAAnRvAAAAAAAGAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAEAAAPpAAAACwAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAFpUaGUgaW52b2ljZSBhcyBzdG9yZWQsIGV4Y2VwdCB0aGF0IGFuIG9wZW4gaW52b2ljZSBwYXN0IGl0cyBleHBpcnkKaXMgcmVwb3J0ZWQgYXMgZXhwaXJlZC4AAAAAAAdpbnZvaWNlAAAAAAEAAAAAAAAAB2ludm9pY2UAAAAABgAAAAEAAAPoAAAH0AAAAAdJbnZvaWNlAA==",
        "AAAAAAAAAAAAAAAHcmVjZWlwdAAAAAABAAAAAAAAAAVldmVudAAAAAAAB9AAAAAIRXZlbnRSZWYAAAABAAAD6AAAB9AAAAAHUmVjZWlwdAA=",
        "AAAAAAAAAHBUb2tlbnMgdGhlIGNvbnRyYWN0IGhvbGRzIGJleW9uZCB3aGF0IGl0IG93ZXM6IGRlcG9zaXRzIHRoYXQgYXJlCm5vdCBhdHRlc3RlZCB5ZXQsIG9yIHRva2VucyBzZW50IHdpdGhvdXQgYW4gaWQuAAAAB3N1cnBsdXMAAAAAAQAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAL5SZXBsYWNlcyB0aGUgY29udHJhY3QgY29kZS4gU2lnbmVkIGJ5IHRoZSBhZG1pbiwgYW5kIGJ5IHRoZSBndWFyZGlhbgprZXkgYXMgd2VsbCB3aGVuIG9uZSBpcyBzZXQ6IHRoZSBjb2RlIGhvbGRzIGV2ZXJ5b25lJ3MgbW9uZXksIHNvIGEKc3RvbGVuIGFkbWluIGtleSBhbG9uZSBtdXN0IG5vdCBiZSBhYmxlIHRvIHJlcGxhY2UgaXQuAAAAAAAHdXBncmFkZQAAAAACAAAAAAAAAAl3YXNtX2hhc2gAAAAAAAPuAAAAIAAAAAAAAAAFcHJvb2YAAAAAAAPoAAAH0AAAAA1HdWFyZGlhblByb29mAAAAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAFJDcmVkaXRzIGEgcGVuZGluZyByZWNlaXB0IHdob3NlIGNoYWxsZW5nZSB3aW5kb3cgaGFzIHBhc3NlZC4gQW55b25lCm1heSBjYWxsIHRoaXMuAAAAAAAIZmluYWxpemUAAAABAAAAAAAAAAVldmVudAAAAAAAB9AAAAAIRXZlbnRSZWYAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAHRUaGUgZ3VhcmRpYW4ga2V5LCBieSBpdHMgaGFzaCwgd2l0aCBpdHMgZGVsYXkgYW5kIHRoZSBudW1iZXIgaXRzIG5leHQKbWVzc2FnZSBoYXMgdG8gY2FycnkuIE5vbmUgd2hlbiBubyBrZXkgaXMgc2V0LgAAAAhndWFyZGlhbgAAAAAAAAABAAAD6AAAB9AAAAAMR3VhcmRpYW5JbmZv",
        "AAAAAAAAAB9UaGUgcmVjb3ZlcnkgdW5kZXIgd2F5LCBpZiBhbnkuAAAAAAhyZWNvdmVyeQAAAAAAAAABAAAD6AAAB9AAAAAIUmVjb3Zlcnk=",
        "AAAAAAAAAgxUZWxscyBhY2NvdW50IGBpZGAgd2hhdCB0byBkbyB3aXRoIG1vbmV5IHRoZSBtb21lbnQgaXQgY29tZXMgaW46CnBheSBzaGFyZXMgb2YgaXQgdG8gb3RoZXIgYWNjb3VudHMsIHNlbmQgdGhlIHJlc3QgdG8gYW4gYWRkcmVzcwpvdXRzaWRlIHRoZSBjb250cmFjdCwgb3IgYm90aC4gU2lnbmVkIGJ5IHRoZSBhY2NvdW50IG93bmVyLgpSZXBsYWNlcyBhbnkgZWFybGllciBydWxlLgoKQSBydWxlIGFjdHMgb24gaW5jb21lOiBkZXBvc2l0cyB0byB0aGUgYWNjb3VudCdzIGFkZHJlc3MsIGludm9pY2UKcHJvY2VlZHMgYW5kIHN1YnNjcmlwdGlvbiBjaGFyZ2VzLiBJdCBkb2VzIG5vdCBhY3Qgb24gdHJhbnNmZXJzCmJldHdlZW4gYWNjb3VudHMgb3Igb24gc2hhcmVzIHJlY2VpdmVkIGZyb20gYW5vdGhlciBhY2NvdW50J3MgcnVsZS4KSWYgdGhlIHRva2VuIHJlZnVzZXMgdGhlIG91dGdvaW5nIHRyYW5zZmVyLCB0aGUgbW9uZXkgc3RheXMgaW4gdGhlCmFjY291bnQgYW5kIHRoZSBkZXBvc2l0IGlzIHN0aWxsIGNyZWRpdGVkLgAAAAhzZXRfcnVsZQAAAAIAAAAAAAAAAmlkAAAAAAAGAAAAAAAAAARydWxlAAAH0AAAAARSdWxlAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAHVNb3ZlcyBgYW1vdW50YCBmcm9tIGFjY291bnQgYGZyb21gIHRvIHRoZSBhY2NvdW50IG9yIGludm9pY2UgYHRvYAppbnNpZGUgdGhlIGNvbnRyYWN0LiBTaWduZWQgYnkgdGhlIG93bmVyIG9mIGBmcm9tYC4AAAAAAAAIdHJhbnNmZXIAAAAEAAAAAAAAAARmcm9tAAAABgAAAAAAAAACdG8AAAAAAAYAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAL9TZW5kcyBgYW1vdW50YCBvZiBgdG9rZW5gIGZyb20gYWNjb3VudCBgaWRgIHRvIGFueSBhZGRyZXNzLiBTaWduZWQKYnkgdGhlIGFjY291bnQgb3duZXIuIGB0b2AgbWF5IGJlIGEgbXV4ZWQgYWRkcmVzcywgZm9yIGV4YW1wbGUgYW4KZXhjaGFuZ2UgZGVwb3NpdCBhZGRyZXNzIG9yIGFub3RoZXIgQmVydGggZGVwb3NpdCBhZGRyZXNzLgAAAAAId2l0aGRyYXcAAAAEAAAAAAAAAAJpZAAAAAAABgAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAJ0bwAAAAAAFAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAJYWxsb3dhbmNlAAAAAAAAAwAAAAAAAAACaWQAAAAAAAYAAAAAAAAAB3NwZW5kZXIAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAAFNBdHRlc3RlcnMgdGhhdCBoYXZlIHJlcG9ydGVkIHRoaXMgY2xhaW0gc28gZmFyLiBFbXB0eSBvbmNlIHRoZQpjbGFpbSBoYXMgYSByZWNlaXB0LgAAAAAJYXBwcm92YWxzAAAAAAAAAQAAAAAAAAAFY2xhaW0AAAAAAAfQAAAABUNsYWltAAAAAAAAAQAAA+oAAAAT",
        "AAAAAAAAAAAAAAAJYXR0ZXN0ZXJzAAAAAAAAAAAAAAEAAAPqAAAAEw==",
        "AAAAAAAAADJUaGUgY29kZSBoYXNoIGRyb3BzIHJ1biwgaWYgZHJvcCBhZGRyZXNzZXMgYXJlIG9uLgAAAAAACWRyb3BfY29kZQAAAAAAAAAAAAABAAAD6AAAA+4AAAAg",
        "AAAAAAAAAMFMaWZ0cyB0aGUgcmVqZWN0aW9uIG9mIGEgY2xhaW0sIHNvIGF0dGVzdGVycyBjYW4gcmVwb3J0IGl0IGFnYWluLgpTaWduZWQgYnkgdGhlIGFkbWluLiBOb3RoaW5nIGlzIGNyZWRpdGVkIGJ5IHRoaXMgY2FsbDogdGhlIGNsYWltCmhhcyB0byByZWFjaCB0aGUgdGhyZXNob2xkIGFuZCBwYXNzIHRoZSBjaGFsbGVuZ2Ugd2luZG93IGFuZXcuAAAAAAAACXJlaW5zdGF0ZQAAAAAAAAEAAAAAAAAACmNsYWltX2hhc2gAAAAAA+4AAAAgAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAD5IYW5kcyB0aGUgYWNjb3VudCB0byBhIG5ldyBvd25lci4gU2lnbmVkIGJ5IHRoZSBjdXJyZW50IG93bmVyLgAAAAAACXNldF9vd25lcgAAAAAAAAIAAAAAAAAAAmlkAAAAAAAGAAAAAAAAAAluZXdfb3duZXIAAAAAAAATAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAf1MZXRzIHRoZSBvd25lciBvZiBhY2NvdW50IGB0ZXJtcy5tZXJjaGFudGAgdGFrZSB1cCB0byBgdGVybXMubGltaXRgCm9mIGB0ZXJtcy50b2tlbmAgZnJvbSBhY2NvdW50IGBwYXllcmAgaW4gZXZlcnkgYHRlcm1zLnBlcmlvZGAKc2Vjb25kcywgd2l0aG91dCBhIG5ldyBzaWduYXR1cmUgZWFjaCB0aW1lLiBTaWduZWQgYnkgdGhlIHBheWVyJ3MKb3duZXIsIHdobyBzZXRzIGV2ZXJ5IGJvdW5kOiB0aGUgYW1vdW50IHBlciBwZXJpb2QsIGBtYXhfdG90YWxgIGZvcgpldmVyeXRoaW5nIGV2ZXIgY2hhcmdlZCAoMCBmb3Igbm8gc3VjaCBjYXApIGFuZCBgZXhwaXJlc19hdGAgYXMgYQpVbml4IHRpbWUgKDAgZm9yIG5vbmUpLiBSZXR1cm5zIHRoZSBzdWJzY3JpcHRpb24ncyBudW1iZXIgd2l0aGluCnRoZSBwYXlpbmcgYWNjb3VudC4KClRoZSBmaXJzdCBwZXJpb2Qgc3RhcnRzIG5vdy4gV2hhdCBpcyBub3QgY2hhcmdlZCBpbiBhIHBlcmlvZCBkb2VzCm5vdCBjYXJyeSBvdmVyIHRvIHRoZSBuZXh0LgAAAAAAAAlzdWJzY3JpYmUAAAAAAAACAAAAAAAAAAVwYXllcgAAAAAAAAYAAAAAAAAABXRlcm1zAAAAAAAH0AAAAAVUZXJtcwAAAAAAAAEAAAPpAAAABAAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAKpIb3cgbXVjaCB0aGUgbWVyY2hhbnQgY291bGQgY2hhcmdlIHVuZGVyIHRoZSBzdWJzY3JpcHRpb24gcmlnaHQKbm93OiB3aGF0IHRoZSBzdWJzY3JpYmVyJ3MgbGltaXRzIGxlYXZlLCBjYXBwZWQgYnkgdGhlIHBheWVyJ3MKYmFsYW5jZS4gMCB3aGVuIHRoZSBzdWJzY3JpcHRpb24gaGFzIGVuZGVkLgAAAAAACmNoYXJnZWFibGUAAAAAAAIAAAAAAAAABXBheWVyAAAAAAAABgAAAAAAAAAGbnVtYmVyAAAAAAAEAAAAAQAAAAs=",
        "AAAAAAAAADhUaGUgaGFzaCB0aGF0IGlkZW50aWZpZXMgYSBjbGFpbSBpbiBldmVudHMgYW5kIHJlY2VpcHRzLgAAAApjbGFpbV9oYXNoAAAAAAABAAAAAAAAAAVjbGFpbQAAAAAAB9AAAAAFQ2xhaW0AAAAAAAABAAAD7gAAACA=",
        "AAAAAAAAADhSZW1vdmVzIHRoZSBhY2NvdW50J3MgcnVsZS4gU2lnbmVkIGJ5IHRoZSBhY2NvdW50IG93bmVyLgAAAApjbGVhcl9ydWxlAAAAAAABAAAAAAAAAAJpZAAAAAAABgAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAEtUaGUgaWQgb2YgYW4gYWNjb3VudCdzIGludm9pY2UgYnkgaXRzIG51bWJlciwgd2hldGhlciBvciBub3QgaXQKZXhpc3RzIHlldC4AAAAACmludm9pY2VfaWQAAAAAAAIAAAAAAAAAB2FjY291bnQAAAAABgAAAAAAAAAGbnVtYmVyAAAAAAAGAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAADBSZXBsYWNlcyB0aGUgY29uZmlndXJhdGlvbi4gU2lnbmVkIGJ5IHRoZSBhZG1pbi4AAAAKc2V0X2NvbmZpZwAAAAAAAQAAAAAAAAAGY29uZmlnAAAAAAfQAAAABkNvbmZpZwAAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAEdTdG9wcyBvciByZXN1bWVzIGV2ZXJ5dGhpbmcgZXhjZXB0IGFkbWluaXN0cmF0aW9uLiBTaWduZWQgYnkgdGhlCmFkbWluLgAAAAAKc2V0X3BhdXNlZAAAAAAAAQAAAAAAAAAGcGF1c2VkAAAAAAABAAAAAA==",
        "AAAAAAAAADdXaGF0IGlzIHdhaXRpbmcgYXQgdGhlIGRyb3AgYWRkcmVzcyBvZiBgaWRgIGluIGB0b2tlbmAuAAAAAAtjb2xsZWN0YWJsZQAAAAACAAAAAAAAAAJpZAAAAAAABgAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAs=",
        "AAAAAAAAADRXaGV0aGVyIHRoZSBhZG1pbiByZWplY3RlZCB0aGUgY2xhaW0gd2l0aCB0aGlzIGhhc2guAAAAC2lzX3JlamVjdGVkAAAAAAEAAAAAAAAACmNsYWltX2hhc2gAAAAAA+4AAAAgAAAAAQAAAAE=",
        "AAAAAAAAAChFdmVyeXRoaW5nIHRoZSBjb250cmFjdCBvd2VzIGluIGB0b2tlbmAuAAAAC2xpYWJpbGl0aWVzAAAAAAEAAAAAAAAABXRva2VuAAAAAAAAEwAAAAEAAAAL",
        "AAAAAAAAADpDb21wbGV0ZXMgYW4gYWRtaW4gaGFuZG92ZXIuIFNpZ25lZCBieSB0aGUgcHJvcG9zZWQgYWRtaW4uAAAAAAAMYWNjZXB0X2FkbWluAAAAAAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAN9UaGUgZHJvcCBhZGRyZXNzIG9mIGFuIGFjY291bnQgb3IgaW52b2ljZTogYSBjb250cmFjdCBhZGRyZXNzIG9mCml0cyBvd24sIGtub3duIGJlZm9yZSBhbnl0aGluZyBleGlzdHMgdGhlcmUuIEEgcGxhaW4gdHJhbnNmZXIgdG8gaXQKbmVlZHMgbm8gYXR0ZXN0ZXIuIFRoZSB0b2tlbiBob2xkcyB0aGUgbW9uZXkgYXQgdGhhdCBhZGRyZXNzIHVudGlsCmBjb2xsZWN0YCBicmluZ3MgaXQgaW4uAAAAAAxkcm9wX2FkZHJlc3MAAAABAAAAAAAAAAJpZAAAAAAABgAAAAEAAAAT",
        "AAAAAAAAANVPcGVucyBhbiBhY2NvdW50IGZvciBgb3duZXJgIGFuZCByZXR1cm5zIGl0cyBpZC4gVGhlIGRlcG9zaXQgYWRkcmVzcwppcyB0aGlzIGNvbnRyYWN0J3MgYWRkcmVzcyBtdXhlZCB3aXRoIHRoZSBpZC4KCldpdGggb3BlbiByZWdpc3RyYXRpb24gdGhlIG93bmVyIHNpZ25zLiBPdGhlcndpc2UgdGhlIGFkbWluIHNpZ25zCmFuZCB0aGUgb3duZXIgZG9lcyBub3QgaGF2ZSB0by4AAAAAAAAMb3Blbl9hY2NvdW50AAAAAQAAAAAAAAAFb3duZXIAAAAAAAATAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAapTZXRzLCByZXBsYWNlcyBvciByZW1vdmVzIHRoZSBndWFyZGlhbiBrZXk6IGFuIE1MLURTQS02NSBrZXkgdGhhdApoYXMgdG8gc2lnbiBiZXNpZGUgdGhlIGFkbWluIGZvciB0aGUgY29kZSB0byBiZSByZXBsYWNlZCwgYW5kIHRoYXQKY2FuIG1vdmUgdGhlIGFkbWluIHJvbGUgYWZ0ZXIgYGRlbGF5X2xlZGdlcnNgLiBUaGUga2V5IGlzIG5hbWVkIGJ5Cml0cyBTSEEtMjU2LCB3aGljaCBpcyBhbGwgdGhlIGNvbnRyYWN0IGtlZXBzIG9mIGl0LiBTaWduZWQgYnkgdGhlCmFkbWluLiBXaGVuIGEga2V5IGlzIGFscmVhZHkgc2V0LCB0aGUgY2hhbmdlIG5lZWRzIHRoYXQga2V5J3MKc2lnbmF0dXJlIGFzIHdlbGwsIHNvIHRoZSBhZG1pbiBrZXkgYWxvbmUgY2Fubm90IHRha2UgdGhlIGd1YXJkCmF3YXkuIEFueSByZWNvdmVyeSB1bmRlciB3YXkgZW5kcy4AAAAAAAxzZXRfZ3VhcmRpYW4AAAADAAAAAAAAAAhrZXlfaGFzaAAAA+gAAAPuAAAAIAAAAAAAAAANZGVsYXlfbGVkZ2VycwAAAAAAAAQAAAAAAAAABXByb29mAAAAAAAD6AAAB9AAAAANR3VhcmRpYW5Qcm9vZgAAAAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAAAAAAAMc3Vic2NyaXB0aW9uAAAAAgAAAAAAAAAFcGF5ZXIAAAAAAAAGAAAAAAAAAAZudW1iZXIAAAAAAAQAAAABAAAD6AAAB9AAAAAMU3Vic2NyaXB0aW9u",
        "AAAAAAAAAE5TZXRzIHRoZSBhZG1pbiwgdGhlIGF0dGVzdGVycyBhbmQgdGhlIGNvbmZpZ3VyYXRpb24uIFJ1bnMgb25jZSwgYXQKZGVwbG95bWVudC4AAAAAAA1fX2NvbnN0cnVjdG9yAAAAAAAAAwAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAAAAAAlhdHRlc3RlcnMAAAAAAAPqAAAAEwAAAAAAAAAGY29uZmlnAAAAAAfQAAAABkNvbmZpZwAAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAACFOdW1iZXIgb2YgYWNjb3VudHMgb3BlbmVkIHNvIGZhci4AAAAAAAANYWNjb3VudF9jb3VudAAAAAAAAAAAAAABAAAABg==",
        "AAAAAAAAAHdOdW1iZXIgb2YgaW52b2ljZXMgdGhlIGFjY291bnQgaGFzIGNyZWF0ZWQuIEl0cyBpbnZvaWNlcyBhcmUKbnVtYmVyZWQgZnJvbSAxIHRvIHRoaXMsIGFuZCBgaW52b2ljZV9pZGAgZ2l2ZXMgdGhlaXIgaWRzLgAAAAANaW52b2ljZV9jb3VudAAAAAAAAAEAAAAAAAAAB2FjY291bnQAAAAABgAAAAEAAAAG",
        "AAAAAAAAAAAAAAANcGVuZGluZ19hZG1pbgAAAAAAAAAAAAABAAAD6AAAABM=",
        "AAAAAAAAAGhOYW1lcyB0aGUgbmV4dCBhZG1pbi4gU2lnbmVkIGJ5IHRoZSBhZG1pbi4gTm90aGluZyBjaGFuZ2VzIHVudGlsCnRoZSBuYW1lZCBhZGRyZXNzIGNhbGxzIGBhY2NlcHRfYWRtaW5gLgAAAA1wcm9wb3NlX2FkbWluAAAAAAAAAQAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAAA=",
        "AAAAAAAAAGpSZXBsYWNlcyB0aGUgYXR0ZXN0ZXIgbGlzdCBhbmQgdGhlIHRocmVzaG9sZCB0b2dldGhlciwgc28gdGhlIHR3bwpjYW4gbmV2ZXIgZGlzYWdyZWUuIFNpZ25lZCBieSB0aGUgYWRtaW4uAAAAAAANc2V0X2F0dGVzdGVycwAAAAAAAAIAAAAAAAAACWF0dGVzdGVycwAAAAAAA+oAAAATAAAAAAAAAAl0aHJlc2hvbGQAAAAAAAAEAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAL9UdXJucyBkcm9wIGFkZHJlc3NlcyBvbiBieSBuYW1pbmcgdGhlIGNvZGUgZXZlcnkgZHJvcCBydW5zOiB0aGUKaGFzaCBvZiB0aGUgdXBsb2FkZWQgYGJlcnRoLWRyb3BgIGNvbnRyYWN0LiBTaWduZWQgYnkgdGhlIGFkbWluLgpJdCBjYW4gYmUgc2V0IG9uY2U7IGRyb3BzIGFscmVhZHkgcGFpZCBpbnRvIG11c3Qga2VlcCB3b3JraW5nLgAAAAANc2V0X2Ryb3BfY29kZQAAAAAAAAEAAAAAAAAACXdhc21faGFzaAAAAAAAA+4AAAAgAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAALtNb3ZlcyB0aGUgd2hvbGUgZXNjcm93IG9mIGEgY2xvc2VkIGludm9pY2UgdG8gdGhlIG1lcmNoYW50J3MKYmFsYW5jZSwgbWludXMgdGhlIGZlZS4gU2lnbmVkIGJ5IHRoZSBtZXJjaGFudCdzIG93bmVyLiBUaGlzIGlzIGhvdwphIG1lcmNoYW50IGFjY2VwdHMgYSBsYXRlIHBheW1lbnQgb3Iga2VlcHMgYW4gb3ZlcnBheW1lbnQuAAAAAA1zd2VlcF9pbnZvaWNlAAAAAAAAAQAAAAAAAAAHaW52b2ljZQAAAAAGAAAAAQAAA+kAAAALAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAT1Nb3ZlcyBgYW1vdW50YCBmcm9tIGFjY291bnQgYGZyb21gIHRvIHRoZSBhY2NvdW50IG9yIGludm9pY2UgYHRvYAp1c2luZyBhbiBhbGxvd2FuY2UuIFNpZ25lZCBieSB0aGUgc3BlbmRlci4gVGhlIGRlc3RpbmF0aW9uIGlzIHRoZQpzcGVuZGVyJ3MgY2hvaWNlLCBzbyBhbiBhbGxvd2FuY2UgaXMgYSByaWdodCB0byB0YWtlIHVwIHRvIHRoYXQKYW1vdW50OiBnaXZlIG9uZSBvbmx5IHRvIGFuIGFkZHJlc3MgeW91IHdvdWxkIGxldCB3aXRoZHJhdyBpdC4gQW4KYWxsb3dhbmNlIHN0b3BzIHdvcmtpbmcgd2hlbiB0aGUgYWNjb3VudCBjaGFuZ2VzIG93bmVyLgAAAAAAAA10cmFuc2Zlcl9mcm9tAAAAAAAABQAAAAAAAAAHc3BlbmRlcgAAAAATAAAAAAAAAARmcm9tAAAABgAAAAAAAAACdG8AAAAAAAYAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAH5DbG9zZXMgYW4gb3BlbiBpbnZvaWNlLiBTaWduZWQgYnkgdGhlIG1lcmNoYW50J3Mgb3duZXIuIFdoYXRldmVyCndhcyBwYWlkIHNvIGZhciBzdGF5cyBpbiBlc2Nyb3cgYW5kIGNhbiBiZSByZWZ1bmRlZCBvciBzd2VwdC4AAAAAAA5jYW5jZWxfaW52b2ljZQAAAAAAAQAAAAAAAAAHaW52b2ljZQAAAAAGAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAoRDcmVhdGVzIGFuIGludm9pY2UgcGFpZCB0byBhY2NvdW50IGBtZXJjaGFudGAgYW5kIHJldHVybnMgaXRzIGlkLgpTaWduZWQgYnkgdGhlIG1lcmNoYW50J3Mgb3duZXIuIFRoZSBpbnZvaWNlJ3MgZGVwb3NpdCBhZGRyZXNzIGlzCnRoaXMgY29udHJhY3QncyBhZGRyZXNzIG11eGVkIHdpdGggdGhlIHJldHVybmVkIGlkLiBgZXhwaXJlc19hdGAgaXMKYSBVbml4IHRpbWUsIG9yIDAgZm9yIGFuIGludm9pY2UgdGhhdCBuZXZlciBleHBpcmVzLgoKV2l0aCBgcmVmdW5kX2V4Y2Vzc2AgdGhlIGludm9pY2Uga2VlcHMgbm90aGluZyBpdCBkaWQgbm90IGFzayBmb3I6CnRoZSBwYXJ0IG9mIGEgcGF5bWVudCBhYm92ZSB0aGUgYW1vdW50IGR1ZSwgYW5kIGFueSBwYXltZW50IHRoYXQKYXJyaXZlcyBvbmNlIHRoZSBpbnZvaWNlIGlzIHBhaWQsIGNhbmNlbGxlZCBvciBleHBpcmVkLCBnb2VzIGJhY2sKdG8gaXRzIHNlbmRlciBpbiB0aGUgc2FtZSB0cmFuc2FjdGlvbiB0aGF0IGNyZWRpdHMgaXQuIFVzZSBpdCBvbmx5CndoZXJlIHNlbmRlcnMgY2FuIHJlY2VpdmUgYSBwbGFpbiB0cmFuc2ZlcjsgYSBwYXltZW50IHNlbnQgZnJvbSBhbgpleGNoYW5nZSB3b3VsZCByZXR1cm4gdG8gdGhlIGV4Y2hhbmdlLCBub3QgdG8gaXRzIGN1c3RvbWVyLgAAAA5jcmVhdGVfaW52b2ljZQAAAAAABgAAAAAAAAAIbWVyY2hhbnQAAAAGAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAKZXhwaXJlc19hdAAAAAAABgAAAAAAAAAEbWVtbwAAABAAAAAAAAAADXJlZnVuZF9leGNlc3MAAAAAAAABAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAH9TZW5kcyBgYW1vdW50YCBmcm9tIHRoZSBlc2Nyb3cgb2YgYSBjbG9zZWQgaW52b2ljZSB0byBhbnkgYWRkcmVzcywKdHlwaWNhbGx5IGJhY2sgdG8gdGhlIHBheWVyLiBTaWduZWQgYnkgdGhlIG1lcmNoYW50J3Mgb3duZXIuAAAAAA5yZWZ1bmRfaW52b2ljZQAAAAAAAwAAAAAAAAAHaW52b2ljZQAAAAAGAAAAAAAAAAJ0bwAAAAAAFAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAY9TdGFydHMgbW92aW5nIHRoZSBhZG1pbiByb2xlIHRvIGBuZXdfYWRtaW5gLCBvbiB0aGUgd29yZCBvZiB0aGUKZ3VhcmRpYW4ga2V5IGFsb25lLiBBbnlvbmUgbWF5IHNlbmQgaXQ6IHRoZSBzaWduYXR1cmUgaXMgd2hhdApjb3VudHMuIFRoZSBtb3ZlIGNhbiBiZSBmaW5pc2hlZCBvbmNlIHRoZSBndWFyZGlhbidzIGRlbGF5IGhhcwpwYXNzZWQsIGFuZCByZXR1cm5zIHRoZSBmaXJzdCBsZWRnZXIgaW4gd2hpY2ggaXQgY2FuLiBBIHJlY292ZXJ5CmFscmVhZHkgdW5kZXIgd2F5IGlzIHJlcGxhY2VkLgoKVGhlIGFkbWluIGNhbm5vdCBjYW5jZWwgaXQuIEFuIG93bmVyIHdobyBob2xkcyBib3RoIGtleXMgZW5kcyBpdCBieQpyZXBsYWNpbmcgdGhlIGd1YXJkaWFuIGtleSwgd2hpY2ggbmVlZHMgYm90aC4AAAAADnN0YXJ0X3JlY292ZXJ5AAAAAAACAAAAAAAAAAluZXdfYWRtaW4AAAAAAAATAAAAAAAAAAVwcm9vZgAAAAAAB9AAAAANR3VhcmRpYW5Qcm9vZgAAAAAAAAEAAAPpAAAABAAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAEBDb21wbGV0ZXMgYSByZWNvdmVyeSB3aG9zZSBkZWxheSBoYXMgcGFzc2VkLiBBbnlvbmUgbWF5IHNlbmQgaXQuAAAAD2ZpbmlzaF9yZWNvdmVyeQAAAAAAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAKJUaGUgZXhhY3QgYnl0ZXMgdGhlIGd1YXJkaWFuIGtleSBzaWducyBmb3IgYW4gYWN0aW9uIG5vdywgd2l0aCB0aGUKY29udGV4dCBgYmVydGhgLiBBIHNpZ25lciBidWlsZHMgdGhlIHNhbWUgYnl0ZXMgaXRzZWxmOyB0aGlzIGlzIGhlcmUKc28gdGhhdCBpdCBjYW4gY2hlY2sgdGhlbS4AAAAAABBndWFyZGlhbl9tZXNzYWdlAAAAAgAAAAAAAAAGYWN0aW9uAAAAAAAEAAAAAAAAAAdwYXlsb2FkAAAAAA4AAAABAAAADg==",
        "AAAAAAAAAENOdW1iZXIgb2Ygc3Vic2NyaXB0aW9ucyB0aGUgYWNjb3VudCBoYXMgYWdyZWVkIHRvLCBudW1iZXJlZCBmcm9tIDEuAAAAABJzdWJzY3JpcHRpb25fY291bnQAAAAAAAEAAAAAAAAABXBheWVyAAAAAAAABgAAAAEAAAAE",
        "AAAAAAAAAHlFbmRzIGEgc3Vic2NyaXB0aW9uIGZvciBnb29kLiBTaWduZWQgYnkgYGNhbGxlcmAsIHdobyBtdXN0IGJlIHRoZQpvd25lciBvZiB0aGUgcGF5aW5nIGFjY291bnQgb3Igb2YgdGhlIG1lcmNoYW50IGFjY291bnQuAAAAAAAAE2NhbmNlbF9zdWJzY3JpcHRpb24AAAAAAwAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAVwYXllcgAAAAAAAAYAAAAAAAAABm51bWJlcgAAAAAABAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAQAAAM1XaGF0IGFuIGFjY291bnQgZG9lcyB3aXRoIG1vbmV5IHRoZSBtb21lbnQgaXQgY29tZXMgaW4uIFRoZSBzaGFyZXMgYXJlCnBhaWQgZmlyc3QsIGVhY2ggZnJvbSB0aGUgd2hvbGUgaW5jb21pbmcgYW1vdW50OyB3aGF0IGlzIGxlZnQgaXMgc2VudCB0bwpgZm9yd2FyZGAgaWYgdGhhdCBpcyBzZXQsIGFuZCBzdGF5cyBpbiB0aGUgYWNjb3VudCBvdGhlcndpc2UuAAAAAAAAAAAAAARSdWxlAAAAAgAAAAAAAAAHZm9yd2FyZAAAAAPoAAAAEwAAAAAAAAAGc2hhcmVzAAAAAAPqAAAH0AAAAAVTaGFyZQAAAA==",
        "AAAAAQAAAGJXaGF0IGFuIGF0dGVzdGVyIHJlcG9ydHM6IHRoaXMgZXZlbnQgbW92ZWQgYGFtb3VudGAgb2YgYHRva2VuYCB0byB0aGUKY29udHJhY3Qgd2l0aCBtdXhlZCBpZCBgaWRgLgAAAAAAAAAAAAVDbGFpbQAAAAAAAAUAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAFZXZlbnQAAAAAAAfQAAAACEV2ZW50UmVmAAAAflRoZSBhZGRyZXNzIHRoZSBldmVudCBuYW1lcyBhcyB0aGUgc2VuZGVyLCBvciBub25lIGZvciBhIG1pbnQuIEl0IGlzCndoZXJlIGFuIGludm9pY2UgdGhhdCByZXR1cm5zIGV4Y2VzcyBwYXltZW50cyBzZW5kcyB0aGVtLgAAAAAABGZyb20AAAPoAAAAEwAAAAAAAAACaWQAAAAAAAYAAAAAAAAABXRva2VuAAAAAAAAEw==",
        "AAAAAQAAAFRPbmUgcGFydCBvZiBhIHNwbGl0OiBgYnBzYCBiYXNpcyBwb2ludHMgb2YgZXZlcnkgaW5jb21pbmcgYW1vdW50IGdvIHRvCmFjY291bnQgYHRvYC4AAAAAAAAABVNoYXJlAAAAAAAAAgAAAAAAAAADYnBzAAAAAAQAAAAAAAAAAnRvAAAAAAAG",
        "AAAAAQAAAD1XaGF0IGEgc3Vic2NyaWJlciBhZ3JlZXMgdG8uIEV2ZXJ5IGJvdW5kIGlzIHRoZSBzdWJzY3JpYmVyJ3MuAAAAAAAAAAAAAAVUZXJtcwAAAAAAAAYAAAA+VW5peCB0aW1lIGFmdGVyIHdoaWNoIG5vdGhpbmcgY2FuIGJlIGNoYXJnZWQuIDAgbmV2ZXIgZXhwaXJlcy4AAAAAAApleHBpcmVzX2F0AAAAAAAGAAAAK01vc3QgdGhhdCBjYW4gYmUgY2hhcmdlZCB3aXRoaW4gb25lIHBlcmlvZC4AAAAABWxpbWl0AAAAAAAACwAAADJNb3N0IHRoYXQgY2FuIGV2ZXIgYmUgY2hhcmdlZC4gMCBzZXRzIG5vIHN1Y2ggY2FwLgAAAAAACW1heF90b3RhbAAAAAAAAAsAAAAuQWNjb3VudCB0aGF0IGlzIHBhaWQsIGFuZCB3aG9zZSBvd25lciBjaGFyZ2VzLgAAAAAACG1lcmNoYW50AAAABgAAAB5MZW5ndGggb2YgYSBwZXJpb2QgaW4gc2Vjb25kcy4AAAAAAAZwZXJpb2QAAAAAAAYAAAAAAAAABXRva2VuAAAAAAAAEw==",
        "AAAAAQAAAC9EZXBsb3ltZW50IHNldHRpbmdzLiBDaGFuZ2VkIG9ubHkgYnkgdGhlIGFkbWluLgAAAAAAAAAABkNvbmZpZwAAAAAABQAAAB9BY2NvdW50IHRoYXQgcmVjZWl2ZXMgdGhlIGZlZXMuAAAAAAtmZWVfYWNjb3VudAAAAAAGAAAAMUZlZSB0YWtlbiBmcm9tIHNldHRsZWQgaW52b2ljZXMsIGluIGJhc2lzIHBvaW50cy4AAAAAAAAHZmVlX2JwcwAAAAAEAAAAcENoYWxsZW5nZSB3aW5kb3cgaW4gbGVkZ2VycyBiZXR3ZWVuIHJlYWNoaW5nIHRoZSB0aHJlc2hvbGQgYW5kIHRoZQpjcmVkaXQgYmVjb21pbmcgc3BlbmRhYmxlLiAwIGNyZWRpdHMgYXQgb25jZS4AAAAQbWF0dXJpdHlfbGVkZ2VycwAAAAQAAAAqV2hlbiBmYWxzZSwgb25seSB0aGUgYWRtaW4gb3BlbnMgYWNjb3VudHMuAAAAAAARb3Blbl9yZWdpc3RyYXRpb24AAAAAAAABAAAAT0hvdyBtYW55IGRpc3RpbmN0IGF0dGVzdGVycyBtdXN0IHJlcG9ydCB0aGUgc2FtZSBkZXBvc2l0IGJlZm9yZSBpdAppcyBjcmVkaXRlZC4AAAAACXRocmVzaG9sZAAAAAAAAAQ=",
        "AAAAAQAAAFhBIHBvb2xlZCBhY2NvdW50LiBJdHMgZGVwb3NpdCBhZGRyZXNzIGlzIHRoZSBjb250cmFjdCBhZGRyZXNzIG11eGVkCndpdGggdGhlIGFjY291bnQgaWQuAAAAAAAAAAdBY2NvdW50AAAAAAMAAAAAAAAADmNyZWF0ZWRfbGVkZ2VyAAAAAAAEAAAAvEhvdyBtYW55IHRpbWVzIHRoZSBhY2NvdW50IGhhcyBjaGFuZ2VkIG93bmVyLiBQZXJtaXNzaW9ucyBhbiBvd25lcgpnYXZlIGNhcnJ5IHRoaXMgbnVtYmVyIGFuZCBkaWUgd2hlbiBpdCBtb3ZlcyBvbiwgc28gdGhleSBzdGF5IGRlYWQKZXZlbiBpZiB0aGUgYWNjb3VudCBsYXRlciByZXR1cm5zIHRvIHRoZSBzYW1lIGFkZHJlc3MuAAAACWhhbmRvdmVycwAAAAAAAAQAAAAAAAAABW93bmVyAAAAAAAAEw==",
        "AAAAAQAAAC9BIHBheW1lbnQgcmVxdWVzdCB3aXRoIGl0cyBvd24gZGVwb3NpdCBhZGRyZXNzLgAAAAAAAAAAB0ludm9pY2UAAAAACgAAAAtBbW91bnQgZHVlLgAAAAAGYW1vdW50AAAAAAALAAAAAAAAAApjcmVhdGVkX2F0AAAAAAAGAAAAdkhlbGQgYnkgdGhlIGludm9pY2U6IGEgcGFydGlhbCBwYXltZW50IHdoaWxlIG9wZW4sIGFmdGVyd2FyZHMKb3ZlcnBheW1lbnRzIGFuZCBsYXRlIHBheW1lbnRzLiBSZWZ1bmRhYmxlIG9yIHN3ZWVwYWJsZS4AAAAAAAZlc2Nyb3cAAAAAAAsAAABFVW5peCB0aW1lIGFmdGVyIHdoaWNoIHRoZSBpbnZvaWNlIG5vIGxvbmdlciBzZXR0bGVzLiAwIG5ldmVyIGV4cGlyZXMuAAAAAAAACmV4cGlyZXNfYXQAAAAAAAYAAAAxRnJlZSB0ZXh0IGZvciB0aGUgbWVyY2hhbnQsIGUuZy4gYW4gb3JkZXIgbnVtYmVyLgAAAAAAAARtZW1vAAAAEAAAABVBY2NvdW50IHRoYXQgaXMgcGFpZC4AAAAAAAAIbWVyY2hhbnQAAAAGAAAAKkV2ZXJ5dGhpbmcgZXZlciByZWNlaXZlZCBmb3IgdGhpcyBpbnZvaWNlLgAAAAAACHJlY2VpdmVkAAAACwAAAMBXaGVuIHRydWUsIG1vbmV5IHRoZSBpbnZvaWNlIGRpZCBub3QgYXNrIGZvciBnb2VzIHN0cmFpZ2h0IGJhY2sgdG8Kd2hvZXZlciBzZW50IGl0OiB0aGUgcGFydCBhYm92ZSB0aGUgYW1vdW50IGR1ZSwgYW5kIGFueSBwYXltZW50IHRoYXQKYXJyaXZlcyBhZnRlciB0aGUgaW52b2ljZSBpcyBwYWlkLCBjYW5jZWxsZWQgb3IgZXhwaXJlZC4AAAANcmVmdW5kX2V4Y2VzcwAAAAAAAAEAAAAAAAAABnN0YXR1cwAAAAAH0AAAAA1JbnZvaWNlU3RhdHVzAAAAAAAAAAAAAAV0b2tlbgAAAAAAABM=",
        "AAAAAQAAAF9UaGUgYWNjZXB0ZWQgY2xhaW0gZm9yIGEgbGVkZ2VyIGV2ZW50LiBLZXB0IGZvcmV2ZXIsIHNvIHRoZSBzYW1lIGV2ZW50CmlzIG5ldmVyIGNyZWRpdGVkIHR3aWNlLgAAAAAAAAAAB1JlY2VpcHQAAAAABwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAApjbGFpbV9oYXNoAAAAAAPuAAAAIAAAAAAAAAACaWQAAAAAAAYAAAAbVGhlIHNlbmRlciB0aGUgY2xhaW0gbmFtZWQuAAAAAAVwYXllcgAAAAAAA+gAAAATAAAAOUZpcnN0IGxlZGdlciBhdCB3aGljaCBhIHBlbmRpbmcgcmVjZWlwdCBjYW4gYmUgZmluYWxpemVkLgAAAAAAAAxyZWFkeV9sZWRnZXIAAAAEAAAAAAAAAAZzdGF0dXMAAAAAB9AAAAANUmVjZWlwdFN0YXR1cwAAAAAAAAAAAAAFdG9rZW4AAAAAAAAT",
        "AAAAAQAAAEZQb3NpdGlvbiBvZiBvbmUgZXZlbnQgb24gdGhlIGxlZGdlci4gSXQgaWRlbnRpZmllcyBhIGRlcG9zaXQgdW5pcXVlbHkuAAAAAAAAAAAACEV2ZW50UmVmAAAABAAAAAAAAAALZXZlbnRfaW5kZXgAAAAABAAAAAAAAAAGbGVkZ2VyAAAAAAAEAAAAAAAAAAhvcF9pbmRleAAAAAQAAAAAAAAAB3R4X2hhc2gAAAAD7gAAACA=",
        "AAAAAQAAAC5BIGNoYW5nZSBvZiBhZG1pbiBzdGFydGVkIGJ5IHRoZSBndWFyZGlhbiBrZXkuAAAAAAAAAAAACFJlY292ZXJ5AAAAAgAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAC1UaGUgZmlyc3QgbGVkZ2VyIGluIHdoaWNoIGl0IGNhbiBiZSBmaW5pc2hlZC4AAAAAAAAMcmVhZHlfbGVkZ2VyAAAABA==",
        "AAAAAQAAABhXaGF0IGBndWFyZGlhbmAgYW5zd2Vycy4AAAAAAAAADEd1YXJkaWFuSW5mbwAAAAMAAAAAAAAADWRlbGF5X2xlZGdlcnMAAAAAAAAEAAAAE1NIQS0yNTYgb2YgdGhlIGtleS4AAAAACGtleV9oYXNoAAAD7gAAACAAAAA9VGhlIG51bWJlciB0aGUgbmV4dCBtZXNzYWdlIG9mIHRoZSBndWFyZGlhbiBrZXkgaGFzIHRvIGNhcnJ5LgAAAAAAAAVub25jZQAAAAAAAAQ=",
        "AAAAAQAAAK1BIHN0YW5kaW5nIHBlcm1pc3Npb24gZnJvbSBvbmUgYWNjb3VudCB0byBhbm90aGVyOiB0aGUgbWVyY2hhbnQgbWF5CnRha2UgdXAgdG8gYGxpbWl0YCBwZXIgcGVyaW9kLCB3aXRob3V0IGEgbmV3IHNpZ25hdHVyZSBlYWNoIHRpbWUsIGFuZApuZXZlciBtb3JlIHRoYW4gYG1heF90b3RhbGAgaW4gYWxsLgAAAAAAAAAAAAAMU3Vic2NyaXB0aW9uAAAADAAAAAAAAAAGYWN0aXZlAAAAAAABAAAAAAAAABFjaGFyZ2VkX2luX3BlcmlvZAAAAAAAAAsAAAAAAAAADWNoYXJnZWRfdG90YWwAAAAAAAALAAAAPlVuaXggdGltZSBhZnRlciB3aGljaCBub3RoaW5nIGNhbiBiZSBjaGFyZ2VkLiAwIG5ldmVyIGV4cGlyZXMuAAAAAAAKZXhwaXJlc19hdAAAAAAABgAAADRUaGUgcGF5aW5nIGFjY291bnQncyBgaGFuZG92ZXJzYCB3aGVuIGl0IHdhcyBhZ3JlZWQuAAAACWhhbmRvdmVycwAAAAAAAAQAAAArTW9zdCB0aGF0IGNhbiBiZSBjaGFyZ2VkIHdpdGhpbiBvbmUgcGVyaW9kLgAAAAAFbGltaXQAAAAAAAALAAAAMk1vc3QgdGhhdCBjYW4gZXZlciBiZSBjaGFyZ2VkLiAwIHNldHMgbm8gc3VjaCBjYXAuAAAAAAAJbWF4X3RvdGFsAAAAAAAACwAAAC5BY2NvdW50IHRoYXQgaXMgcGFpZCwgYW5kIHdob3NlIG93bmVyIGNoYXJnZXMuAAAAAAAIbWVyY2hhbnQAAAAGAAAAVlRoZSBvd25lciB3aG8gYWdyZWVkIHRvIGl0LiBBIHN1YnNjcmlwdGlvbiBlbmRzIHdoZW4gdGhlIHBheWluZwphY2NvdW50IGNoYW5nZXMgaGFuZHMuAAAAAAAFb3duZXIAAAAAAAATAAAAHkxlbmd0aCBvZiBhIHBlcmlvZCBpbiBzZWNvbmRzLgAAAAAABnBlcmlvZAAAAAAABgAAADFTdGFydCBvZiB0aGUgcGVyaW9kIHRoZSBjb3VudGVycyBiZWxvdyBiZWxvbmcgdG8uAAAAAAAADHBlcmlvZF9zdGFydAAAAAYAAAAAAAAABXRva2VuAAAAAAAAEw==",
        "AAAAAwAAABNSZXN1bHQgb2YgYGF0dGVzdGAuAAAAAAAAAAANQXR0ZXN0T3V0Y29tZQAAAAAAAAMAAAArUmVjb3JkZWQsIHRoZSB0aHJlc2hvbGQgaXMgbm90IHJlYWNoZWQgeWV0LgAAAAAIUmVjb3JkZWQAAAAAAAAANFRocmVzaG9sZCByZWFjaGVkLCB3YWl0aW5nIGZvciB0aGUgY2hhbGxlbmdlIHdpbmRvdy4AAAAHUGVuZGluZwAAAAABAAAAH1RocmVzaG9sZCByZWFjaGVkIGFuZCBjcmVkaXRlZC4AAAAACENyZWRpdGVkAAAAAg==",
        "AAAAAQAAAF5UaGUgZ3VhcmRpYW4ncyB3b3JkIG9uIG9uZSBhY3Rpb246IGl0cyBrZXkgYW5kIGl0cyBzaWduYXR1cmUgb3ZlciB0aGUKbWVzc2FnZSBmb3IgdGhhdCBhY3Rpb24uAAAAAAAAAAAADUd1YXJkaWFuUHJvb2YAAAAAAAACAAAAAAAAAANrZXkAAAAD7gAAB6AAAAAAAAAACXNpZ25hdHVyZQAAAAAAA+4AAAzt",
        "AAAAAwAAAAAAAAAAAAAADUludm9pY2VTdGF0dXMAAAAAAAAEAAAAAAAAAARPcGVuAAAAAAAAAAAAAAAEUGFpZAAAAAEAAAAAAAAAB0V4cGlyZWQAAAAAAgAAAAAAAAAJQ2FuY2VsbGVkAAAAAAAAAw==",
        "AAAAAwAAAAAAAAAAAAAADVJlY2VpcHRTdGF0dXMAAAAAAAACAAAAX1RoZSB0aHJlc2hvbGQgaXMgcmVhY2hlZCBhbmQgdGhlIGFtb3VudCBpcyByZXNlcnZlZCwgYnV0IHRoZQpjaGFsbGVuZ2Ugd2luZG93IGlzIHN0aWxsIHJ1bm5pbmcuAAAAAAdQZW5kaW5nAAAAAAAAAAAXVGhlIGFtb3VudCBpcyBjcmVkaXRlZC4AAAAACENyZWRpdGVkAAAAAQ==",
        "AAAABAAAAHhFdmVyeSB3YXkgYSBCZXJ0aCBjYWxsIGNhbiBmYWlsLiBUaGUgbnVtYmVycyBhcmUgcGFydCBvZiB0aGUgcHVibGljCmludGVyZmFjZSBhbmQgbmV2ZXIgY2hhbmdlIG1lYW5pbmcgYmV0d2VlbiB2ZXJzaW9ucy4AAAAAAAAABUVycm9yAAAAAAAAJgAAACRUaGUgY29udHJhY3QgaXMgcGF1c2VkIGJ5IGl0cyBhZG1pbi4AAAAGUGF1c2VkAAAAAAABAAAAH0FuIGFtb3VudCB3YXMgemVybyBvciBuZWdhdGl2ZS4AAAAADUludmFsaWRBbW91bnQAAAAAAAACAAAARFRoZSBjb25maWd1cmF0aW9uIGlzIG5vdCBhY2NlcHRhYmxlICh0aHJlc2hvbGQsIGZlZSwgYXR0ZXN0ZXIgbGlzdCkuAAAADUludmFsaWRDb25maWcAAAAAAAADAAAAGE5vIGFjY291bnQgd2l0aCB0aGlzIGlkLgAAAA9BY2NvdW50Tm90Rm91bmQAAAAABAAAAC5UaGUgYWNjb3VudCBkb2VzIG5vdCBob2xkIGVub3VnaCBvZiB0aGUgdG9rZW4uAAAAAAATSW5zdWZmaWNpZW50QmFsYW5jZQAAAAAFAAAAJ1RoZSBjYWxsZXIgaXMgbm90IG9uIHRoZSBhdHRlc3RlciBsaXN0LgAAAAALTm90QXR0ZXN0ZXIAAAAABgAAAEFBIGRpZmZlcmVudCBjbGFpbSB3YXMgYWxyZWFkeSBhY2NlcHRlZCBmb3IgdGhlIHNhbWUgbGVkZ2VyIGV2ZW50LgAAAAAAABJDb25mbGljdGluZ1JlY2VpcHQAAAAAAAcAAAAxVGhlIGNsYWltIHdhcyB2ZXRvZWQgZHVyaW5nIGl0cyBjaGFsbGVuZ2Ugd2luZG93LgAAAAAAAA1DbGFpbVJlamVjdGVkAAAAAAAACAAAAEJDcmVkaXRpbmcgdGhlIGNsYWltIHdvdWxkIG1ha2UgbGlhYmlsaXRpZXMgZXhjZWVkIHRoZSB0b2tlbnMgaGVsZC4AAAAAAAlOb3RCYWNrZWQAAAAAAAAJAAAAIU5vIHJlY2VpcHQgZm9yIHRoaXMgbGVkZ2VyIGV2ZW50LgAAAAAAAA9SZWNlaXB0Tm90Rm91bmQAAAAACgAAADNUaGUgcmVjZWlwdCBpcyBub3Qgd2FpdGluZyBpbiB0aGUgY2hhbGxlbmdlIHdpbmRvdy4AAAAAEVJlY2VpcHROb3RQZW5kaW5nAAAAAAAACwAAAChUaGUgY2hhbGxlbmdlIHdpbmRvdyBoYXMgbm90IHBhc3NlZCB5ZXQuAAAACU5vdE1hdHVyZQAAAAAAAAwAAAAYTm8gaW52b2ljZSB3aXRoIHRoaXMgaWQuAAAAD0ludm9pY2VOb3RGb3VuZAAAAAANAAAAOVRoZSBpbnZvaWNlIGlzIHN0aWxsIG9wZW4sIHNvIGl0cyBlc2Nyb3cgY2Fubm90IGJlIG1vdmVkLgAAAAAAAAtJbnZvaWNlT3BlbgAAAAAOAAAAIVRoZSBpbnZvaWNlIGlzIG5vdCBvcGVuIGFueSBtb3JlLgAAAAAAAA1JbnZvaWNlQ2xvc2VkAAAAAAAADwAAAC5UaGUgaW52b2ljZSBkb2VzIG5vdCBob2xkIHRoYXQgbXVjaCBpbiBlc2Nyb3cuAAAAAAASSW5zdWZmaWNpZW50RXNjcm93AAAAAAAQAAAAL1RoZSBhbGxvd2FuY2UgaXMgbWlzc2luZywgZXhwaXJlZCBvciB0b28gc21hbGwuAAAAABFBbGxvd2FuY2VFeGNlZWRlZAAAAAAAABEAAAAxT25seSB0aGUgYWRtaW4gb3BlbnMgYWNjb3VudHMgb24gdGhpcyBkZXBsb3ltZW50LgAAAAAAABJSZWdpc3RyYXRpb25DbG9zZWQAAAAAABIAAAAyVGhlcmUgaXMgbm8gYWRtaW4gaGFuZG92ZXIgd2FpdGluZyB0byBiZSBhY2NlcHRlZC4AAAAAAA5Ob1BlbmRpbmdBZG1pbgAAAAAAEwAAADVUaGUgY2xhaW0gcmVmZXJzIHRvIGEgbGVkZ2VyIHRoYXQgaGFzIG5vdCBjbG9zZWQgeWV0LgAAAAAAAA9FdmVudEZyb21GdXR1cmUAAAAAFAAAAG1UaGUgaWQgaXMgbm90IHZhbGlkIGZvciB0aGlzIG9wZXJhdGlvbiAoYW4gYWNjb3VudCBpZCB3aGVyZSBhbgppbnZvaWNlIGlkIGlzIG5lZWRlZCwgb3IgdGhlIG90aGVyIHdheSByb3VuZCkuAAAAAAAACUludmFsaWRJZAAAAAAAABUAAAAoVGhlIGludm9pY2UgZXhwaXJ5IGlzIG5vdCBpbiB0aGUgZnV0dXJlLgAAAA1JbnZhbGlkRXhwaXJ5AAAAAAAAFgAAADBUaGUgaW52b2ljZSBpcyBkZW5vbWluYXRlZCBpbiBhIGRpZmZlcmVudCB0b2tlbi4AAAAKV3JvbmdUb2tlbgAAAAAAFwAAAD1UaGUgY2xhaW0gd2FzIG5vdCByZWplY3RlZCwgc28gdGhlcmUgaXMgbm90aGluZyB0byByZWluc3RhdGUuAAAAAAAAEENsYWltTm90UmVqZWN0ZWQAAAAYAAAAYE5vIGlkcyBhcmUgbGVmdDogdGhlIGFjY291bnQgbGltaXQgaXMgcmVhY2hlZCwgb3IgdGhpcyBhY2NvdW50IGhhcwp1c2VkIGFsbCBpdHMgaW52b2ljZSBudW1iZXJzLgAAAAhPdXRPZklkcwAAABkAAABWVGhlIHJ1bGUgaXMgZW1wdHksIHNoYXJlcyBtb3JlIHRoYW4gZXZlcnl0aGluZywgb3IgbmFtZXMgYSB0YXJnZXQKdGhhdCBjYW5ub3QgYmUgcGFpZC4AAAAAAAtJbnZhbGlkUnVsZQAAAAAaAAAAHlRoZXJlIGlzIG5vIHN1Y2ggc3Vic2NyaXB0aW9uLgAAAAAAFFN1YnNjcmlwdGlvbk5vdEZvdW5kAAAAGwAAAFVUaGUgc3Vic2NyaXB0aW9uIHdhcyBjYW5jZWxsZWQsIGhhcyBleHBpcmVkLCBvciB0aGUgcGF5aW5nIGFjY291bnQKaGFzIGNoYW5nZWQgb3duZXIuAAAAAAAAEVN1YnNjcmlwdGlvbkVuZGVkAAAAAAAAHAAAAExUaGUgY2hhcmdlIGlzIGFib3ZlIHdoYXQgdGhlIHN1YnNjcmliZXIgYWxsb3dlZCBmb3IgdGhpcyBwZXJpb2Qgb3IKaW4gdG90YWwuAAAADUxpbWl0RXhjZWVkZWQAAAAAAAAdAAAANlRoZSBjYWxsZXIgaXMgbmVpdGhlciB0aGUgc3Vic2NyaWJlciBub3IgdGhlIG1lcmNoYW50LgAAAAAACE5vdFBhcnR5AAAAHgAAADNEcm9wIGFkZHJlc3NlcyBhcmUgbm90IHR1cm5lZCBvbiBmb3IgdGhpcyBjb250cmFjdC4AAAAAD0Ryb3BzTm90RW5hYmxlZAAAAAAfAAAAKE5vdGhpbmcgaXMgd2FpdGluZyBhdCB0aGF0IGRyb3AgYWRkcmVzcy4AAAAQTm90aGluZ1RvQ29sbGVjdAAAACAAAAAzVGhlIGRyb3AgY29kZSBpcyBhbHJlYWR5IHNldCBhbmQgY2Fubm90IGJlIGNoYW5nZWQuAAAAABNEcm9wc0FscmVhZHlFbmFibGVkAAAAACEAAAAXTm8gZ3VhcmRpYW4ga2V5IGlzIHNldC4AAAAADkd1YXJkaWFuTm90U2V0AAAAAAAiAAAAPEEgZ3VhcmRpYW4ga2V5IGlzIHNldCwgc28gdGhpcyBjYWxsIG5lZWRzIGl0cyBzaWduYXR1cmUgdG9vLgAAABdHdWFyZGlhblNpZ25hdHVyZU5lZWRlZAAAAAAjAAAAHU5vIHJlY292ZXJ5IGhhcyBiZWVuIHN0YXJ0ZWQuAAAAAAAACk5vUmVjb3ZlcnkAAAAAACQAAAA+VGhlIHJlY292ZXJ5IGNhbm5vdCBiZSBmaW5pc2hlZCB5ZXQ6IGl0cyBkZWxheSBoYXMgbm90IHBhc3NlZC4AAAAAABBSZWNvdmVyeU5vdFJlYWR5AAAAJQAAAERUaGUga2V5IHRoYXQgY2FtZSB3aXRoIGEgZ3VhcmRpYW4gc2lnbmF0dXJlIGlzIG5vdCB0aGUgZ3VhcmRpYW4ga2V5LgAAABBXcm9uZ0d1YXJkaWFuS2V5AAAAJg==",
        "AAAABQAAAAAAAAAAAAAAB1J1bGVTZXQAAAAAAQAAAAhydWxlX3NldAAAAAMAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAGc2hhcmVzAAAAAAAEAAAAAAAAAAAAAAAHZm9yd2FyZAAAAAPoAAAAEwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAACEFwcHJvdmVkAAAAAQAAAAhhcHByb3ZlZAAAAAUAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAHc3BlbmRlcgAAAAATAAAAAQAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAAAAAARZXhwaXJhdGlvbl9sZWRnZXIAAAAAAAAEAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAACEF0dGVzdGVkAAAAAQAAAAhhdHRlc3RlZAAAAAMAAAAAAAAACmNsYWltX2hhc2gAAAAAA+4AAAAgAAAAAQAAAAAAAAAIYXR0ZXN0ZXIAAAATAAAAAQAAAAAAAAAJYXBwcm92YWxzAAAAAAAABAAAAAAAAAAC",
        "AAAABQAAAMlBIGJhbGFuY2Ugd2VudCB1cC4gYHNvdXJjZWAgc2F5cyB3aHk6IDAgZGlyZWN0IGRlcG9zaXQsIDEgYXR0ZXN0ZWQKZGVwb3NpdCwgMiBpbnRlcm5hbCB0cmFuc2ZlciwgMyBpbnZvaWNlIHNldHRsZW1lbnQsIDQgZmVlLCA1IHNoYXJlIG9mIGEKc3BsaXQsIDYgc3Vic2NyaXB0aW9uIGNoYXJnZSwgNyBleGNlc3MgcmV0dXJuZWQgYnkgYW4gaW52b2ljZS4AAAAAAAAAAAAACENyZWRpdGVkAAAAAQAAAAhjcmVkaXRlZAAAAAQAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAAAAAAGc291cmNlAAAAAAAEAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAACFVwZ3JhZGVkAAAAAQAAAAh1cGdyYWRlZAAAAAEAAAAAAAAACXdhc21faGFzaAAAAAAAA+4AAAAgAAAAAAAAAAI=",
        "AAAABQAAAMRgZGVwb3NpdGAgbW92ZWQgdG9rZW5zIGludG8gdGhlIGNvbnRyYWN0IGFuZCBjcmVkaXRlZCB0aGVtIGluIHRoZSBzYW1lCmNhbGwuIE9mZi1jaGFpbiByZWFkZXJzIHVzZSBpdCB0byB0ZWxsIHRoYXQgdHJhbnNmZXIgZnJvbSBvbmUgdGhhdApzdGlsbCBuZWVkcyBhbiBhdHRlc3RhdGlvbiwgd2hhdGV2ZXIgdGhlIGRlcG9zaXQgcGFpZCBmb3IuAAAAAAAAAAlEZXBvc2l0ZWQAAAAAAAABAAAACWRlcG9zaXRlZAAAAAAAAAQAAAAAAAAAAnRvAAAAAAAGAAAAAQAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAAAAAAEZnJvbQAAABMAAAAAAAAAAg==",
        "AAAABQAAAERBIHJ1bGUgc2VudCB3aGF0IHdhcyBsZWZ0IG9mIGFuIGluY29taW5nIGFtb3VudCBvdXQgb2YgdGhlIGNvbnRyYWN0LgAAAAAAAAAJRm9yd2FyZGVkAAAAAAAAAQAAAAlmb3J3YXJkZWQAAAAAAAAEAAAAAAAAAAJpZAAAAAAABgAAAAEAAAAAAAAABXRva2VuAAAAAAAAEwAAAAEAAAAAAAAAAnRvAAAAAAATAAAAAAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAD1BIGRlcG9zaXQgY291bGQgbm90IGJlIG1hdGNoZWQgYW5kIHdlbnQgdG8gdGhlIGhvdXNlIGFjY291bnQuAAAAAAAAAAAAAAlVbm1hdGNoZWQAAAAAAAABAAAACXVubWF0Y2hlZAAAAAAAAAMAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAACVdpdGhkcmF3bgAAAAAAAAEAAAAJd2l0aGRyYXduAAAAAAAABAAAAAAAAAACaWQAAAAAAAYAAAABAAAAAAAAAAV0b2tlbgAAAAAAABMAAAABAAAAAAAAAAJ0bwAAAAAAEwAAAAAAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAAClN1YnNjcmliZWQAAAAAAAEAAAAKc3Vic2NyaWJlZAAAAAAACAAAAAAAAAAFcGF5ZXIAAAAAAAAGAAAAAQAAAAAAAAAGbnVtYmVyAAAAAAAEAAAAAQAAAAAAAAAIbWVyY2hhbnQAAAAGAAAAAAAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAAAAAAFbGltaXQAAAAAAAALAAAAAAAAAAAAAAAGcGVyaW9kAAAAAAAGAAAAAAAAAAAAAAAJbWF4X3RvdGFsAAAAAAAACwAAAAAAAAAAAAAACmV4cGlyZXNfYXQAAAAAAAYAAAAAAAAAAg==",
        "AAAABQAAADhEcm9wIGFkZHJlc3NlcyB3ZXJlIHR1cm5lZCBvbjogdGhlIGNvZGUgZXZlcnkgZHJvcCBydW5zLgAAAAAAAAALRHJvcENvZGVTZXQAAAAAAQAAAA1kcm9wX2NvZGVfc2V0AAAAAAAAAQAAAAAAAAAJd2FzbV9oYXNoAAAAAAAD7gAAACAAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAC0ludm9pY2VQYWlkAAAAAAEAAAAMaW52b2ljZV9wYWlkAAAABAAAAAAAAAAHaW52b2ljZQAAAAAGAAAAAQAAAAAAAAAIbWVyY2hhbnQAAAAGAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAAAAAADZmVlAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAC1J1bGVDbGVhcmVkAAAAAAEAAAAMcnVsZV9jbGVhcmVkAAAAAQAAAAAAAAACaWQAAAAAAAYAAAABAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAC1RyYW5zZmVycmVkAAAAAAEAAAALdHJhbnNmZXJyZWQAAAAABAAAAAAAAAAEZnJvbQAAAAYAAAABAAAAAAAAAAJ0bwAAAAAABgAAAAEAAAAAAAAABXRva2VuAAAAAAAAEwAAAAEAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADEFkbWluQ2hhbmdlZAAAAAEAAAANYWRtaW5fY2hhbmdlZAAAAAAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADEludm9pY2VTd2VwdAAAAAEAAAANaW52b2ljZV9zd2VwdAAAAAAAAAMAAAAAAAAAB2ludm9pY2UAAAAABgAAAAEAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAAAAAAA2ZlZQAAAAALAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAADE93bmVyQ2hhbmdlZAAAAAEAAAANb3duZXJfY2hhbmdlZAAAAAAAAAIAAAAAAAAAAmlkAAAAAAAGAAAAAQAAAAAAAAAFb3duZXIAAAAAAAATAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAADUFjY291bnRPcGVuZWQAAAAAAAABAAAADmFjY291bnRfb3BlbmVkAAAAAAACAAAAAAAAAAJpZAAAAAAABgAAAAEAAAAAAAAABW93bmVyAAAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAEtUaGUgYWRtaW4gbmFtZWQgdGhlIG5leHQgYWRtaW47IG5vdGhpbmcgY2hhbmdlcyB1bnRpbCB0aGF0IGFkZHJlc3MgYWNjZXB0cy4AAAAAAAAAAA1BZG1pblByb3Bvc2VkAAAAAAAAAQAAAA5hZG1pbl9wcm9wb3NlZAAAAAAAAQAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADUNvbmZpZ0NoYW5nZWQAAAAAAAABAAAADmNvbmZpZ19jaGFuZ2VkAAAAAAAFAAAAAAAAAAl0aHJlc2hvbGQAAAAAAAAEAAAAAAAAAAAAAAAQbWF0dXJpdHlfbGVkZ2VycwAAAAQAAAAAAAAAAAAAABFvcGVuX3JlZ2lzdHJhdGlvbgAAAAAAAAEAAAAAAAAAAAAAAAdmZWVfYnBzAAAAAAQAAAAAAAAAAAAAAAtmZWVfYWNjb3VudAAAAAAGAAAAAAAAAAI=",
        "AAAABQAAAFFUaGUgdG9rZW4gcmVmdXNlZCB0aGUgdHJhbnNmZXIgYSBydWxlIGFza2VkIGZvci4gVGhlIGFtb3VudCBzdGF5cyBpbiB0aGUKYWNjb3VudC4AAAAAAAAAAAAADUZvcndhcmRGYWlsZWQAAAAAAAABAAAADmZvcndhcmRfZmFpbGVkAAAAAAAEAAAAAAAAAAJpZAAAAAAABgAAAAEAAAAAAAAABXRva2VuAAAAAAAAEwAAAAEAAAAAAAAAAnRvAAAAAAATAAAAAAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAGZUaGUgaW52b2ljZSBzdG9wcGVkIGJlaW5nIG9wZW4gd2l0aG91dCBiZWluZyBwYWlkLiBgc3RhdHVzYCBpcyB0aGUgbmV3CnN0YXR1czogMiBleHBpcmVkLCAzIGNhbmNlbGxlZC4AAAAAAAAAAAANSW52b2ljZUNsb3NlZAAAAAAAAAEAAAAOaW52b2ljZV9jbG9zZWQAAAAAAAIAAAAAAAAAB2ludm9pY2UAAAAABgAAAAEAAAAAAAAABnN0YXR1cwAAAAAABAAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADVBhdXNlZENoYW5nZWQAAAAAAAABAAAADnBhdXNlZF9jaGFuZ2VkAAAAAAABAAAAAAAAAAZwYXVzZWQAAAAAAAEAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAADkludm9pY2VDcmVhdGVkAAAAAAABAAAAD2ludm9pY2VfY3JlYXRlZAAAAAAFAAAAAAAAAAdpbnZvaWNlAAAAAAYAAAABAAAAAAAAAAhtZXJjaGFudAAAAAYAAAABAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAAAAAAApleHBpcmVzX2F0AAAAAAAGAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAADkludm9pY2VQYXltZW50AAAAAAABAAAAD2ludm9pY2VfcGF5bWVudAAAAAADAAAAAAAAAAdpbnZvaWNlAAAAAAYAAAABAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAAAAAAAhyZWNlaXZlZAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAADlJlY2VpcHRQZW5kaW5nAAAAAAABAAAAD3JlY2VpcHRfcGVuZGluZwAAAAAFAAAAAAAAAApjbGFpbV9oYXNoAAAAAAPuAAAAIAAAAAEAAAAAAAAAAmlkAAAAAAAGAAAAAAAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAAAAAAMcmVhZHlfbGVkZ2VyAAAABAAAAAAAAAAC",
        "AAAABQAAACpUaGUgYWRtaW4gbGlmdGVkIHRoZSByZWplY3Rpb24gb2YgYSBjbGFpbS4AAAAAAAAAAAAPQ2xhaW1SZWluc3RhdGVkAAAAAAEAAAAQY2xhaW1fcmVpbnN0YXRlZAAAAAEAAAAAAAAACmNsYWltX2hhc2gAAAAAA+4AAAAgAAAAAQAAAAI=",
        "AAAABQAAAH1BIGd1YXJkaWFuIGtleSB3YXMgc2V0LCByZXBsYWNlZCBvciByZW1vdmVkLiBga2V5X2hhc2hgIGlzIHRoZSBTSEEtMjU2Cm9mIHRoZSBuZXcga2V5LCBvciBhbGwgemVyb3Mgd2hlbiB0aGUga2V5IHdhcyByZW1vdmVkLgAAAAAAAAAAAAAPR3VhcmRpYW5DaGFuZ2VkAAAAAAEAAAAQZ3VhcmRpYW5fY2hhbmdlZAAAAAIAAAAAAAAACGtleV9oYXNoAAAD7gAAACAAAAAAAAAAAAAAAA1kZWxheV9sZWRnZXJzAAAAAAAABAAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAAD0ludm9pY2VSZWZ1bmRlZAAAAAABAAAAEGludm9pY2VfcmVmdW5kZWQAAAADAAAAAAAAAAdpbnZvaWNlAAAAAAYAAAABAAAAAAAAAAJ0bwAAAAAAEwAAAAAAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAC",
        "AAAABQAAADtBbiBpbnZvaWNlIHJldHVybmVkIG1vbmV5IGl0IGRpZCBub3QgYXNrIGZvciB0byBpdHMgc2VuZGVyLgAAAAAAAAAAD0ludm9pY2VSZXR1cm5lZAAAAAABAAAAEGludm9pY2VfcmV0dXJuZWQAAAACAAAAAAAAAAdpbnZvaWNlAAAAAAYAAAABAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAD1JlY2VpcHRDcmVkaXRlZAAAAAABAAAAEHJlY2VpcHRfY3JlZGl0ZWQAAAAEAAAAAAAAAApjbGFpbV9oYXNoAAAAAAPuAAAAIAAAAAEAAAAAAAAAAmlkAAAAAAAGAAAAAAAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAAD1JlY2VpcHRSZWplY3RlZAAAAAABAAAAEHJlY2VpcHRfcmVqZWN0ZWQAAAAEAAAAAAAAAApjbGFpbV9oYXNoAAAAAAPuAAAAIAAAAAEAAAAAAAAAAmlkAAAAAAAGAAAAAAAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAABQAAAD5UaGUgZ3VhcmRpYW4ga2V5IHN0YXJ0ZWQgbW92aW5nIHRoZSBhZG1pbiByb2xlIHRvIGBuZXdfYWRtaW5gLgAAAAAAAAAAAA9SZWNvdmVyeVN0YXJ0ZWQAAAAAAQAAABByZWNvdmVyeV9zdGFydGVkAAAAAgAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAAAAAAAAAAAADHJlYWR5X2xlZGdlcgAAAAQAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAEEF0dGVzdGVyc0NoYW5nZWQAAAABAAAAEWF0dGVzdGVyc19jaGFuZ2VkAAAAAAAAAQAAAAAAAAAFY291bnQAAAAAAAAEAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAAE1N1YnNjcmlwdGlvbkNoYXJnZWQAAAAAAQAAABRzdWJzY3JpcHRpb25fY2hhcmdlZAAAAAQAAAAAAAAABXBheWVyAAAAAAAABgAAAAEAAAAAAAAABm51bWJlcgAAAAAABAAAAAEAAAAAAAAACG1lcmNoYW50AAAABgAAAAAAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAAFVN1YnNjcmlwdGlvbkNhbmNlbGxlZAAAAAAAAAEAAAAWc3Vic2NyaXB0aW9uX2NhbmNlbGxlZAAAAAAAAgAAAAAAAAAFcGF5ZXIAAAAAAAAGAAAAAQAAAAAAAAAGbnVtYmVyAAAAAAAEAAAAAQAAAAI=" ]),
      options
    )
  }
  public readonly fromJSON = {
    rule: this.txFromJSON<Option<Rule>>,
        admin: this.txFromJSON<string>,
        since: this.txFromJSON<u32>,
        attest: this.txFromJSON<Result<AttestOutcome>>,
        charge: this.txFromJSON<Result<void>>,
        config: this.txFromJSON<Config>,
        paused: this.txFromJSON<boolean>,
        reject: this.txFromJSON<Result<void>>,
        account: this.txFromJSON<Option<Account>>,
        approve: this.txFromJSON<Result<void>>,
        balance: this.txFromJSON<i128>,
        collect: this.txFromJSON<Result<i128>>,
        deposit: this.txFromJSON<Result<i128>>,
        invoice: this.txFromJSON<Option<Invoice>>,
        receipt: this.txFromJSON<Option<Receipt>>,
        surplus: this.txFromJSON<i128>,
        upgrade: this.txFromJSON<Result<void>>,
        finalize: this.txFromJSON<Result<void>>,
        guardian: this.txFromJSON<Option<GuardianInfo>>,
        recovery: this.txFromJSON<Option<Recovery>>,
        set_rule: this.txFromJSON<Result<void>>,
        transfer: this.txFromJSON<Result<void>>,
        withdraw: this.txFromJSON<Result<void>>,
        allowance: this.txFromJSON<i128>,
        approvals: this.txFromJSON<Array<string>>,
        attesters: this.txFromJSON<Array<string>>,
        drop_code: this.txFromJSON<Option<Buffer>>,
        reinstate: this.txFromJSON<Result<void>>,
        set_owner: this.txFromJSON<Result<void>>,
        subscribe: this.txFromJSON<Result<u32>>,
        chargeable: this.txFromJSON<i128>,
        claim_hash: this.txFromJSON<Buffer>,
        clear_rule: this.txFromJSON<Result<void>>,
        invoice_id: this.txFromJSON<Result<u64>>,
        set_config: this.txFromJSON<Result<void>>,
        set_paused: this.txFromJSON<null>,
        collectable: this.txFromJSON<i128>,
        is_rejected: this.txFromJSON<boolean>,
        liabilities: this.txFromJSON<i128>,
        accept_admin: this.txFromJSON<Result<void>>,
        drop_address: this.txFromJSON<string>,
        open_account: this.txFromJSON<Result<u64>>,
        set_guardian: this.txFromJSON<Result<void>>,
        subscription: this.txFromJSON<Option<Subscription>>,
        account_count: this.txFromJSON<u64>,
        invoice_count: this.txFromJSON<u64>,
        pending_admin: this.txFromJSON<Option<string>>,
        propose_admin: this.txFromJSON<null>,
        set_attesters: this.txFromJSON<Result<void>>,
        set_drop_code: this.txFromJSON<Result<void>>,
        sweep_invoice: this.txFromJSON<Result<i128>>,
        transfer_from: this.txFromJSON<Result<void>>,
        cancel_invoice: this.txFromJSON<Result<void>>,
        create_invoice: this.txFromJSON<Result<u64>>,
        refund_invoice: this.txFromJSON<Result<void>>,
        start_recovery: this.txFromJSON<Result<u32>>,
        finish_recovery: this.txFromJSON<Result<void>>,
        guardian_message: this.txFromJSON<Buffer>,
        subscription_count: this.txFromJSON<u32>,
        cancel_subscription: this.txFromJSON<Result<void>>
  }
}