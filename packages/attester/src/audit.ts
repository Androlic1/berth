import { Buffer } from 'buffer';
import {
  ReceiptStatus,
  claimHash,
  scanContractEvents,
  scanDeposits,
  toClaim,
  toEventRef,
  tokenBalance,
  type Deposit,
  type Berth,
} from '@berth/sdk';

/** How the contract treated one deposit found on the ledger. */
export type DepositVerdict =
  /** Credited exactly as the ledger shows it. */
  | 'credited'
  /** Accepted exactly as the ledger shows it, waiting in the challenge window. */
  | 'pending'
  /** Not reported yet. The money is in the contract but nobody is credited. */
  | 'unreported'
  /** The admin refused this deposit. It stays uncredited until reinstated. */
  | 'rejected'
  /** The contract accepted a claim for this event that differs from the ledger. */
  | 'MISMATCH';

export interface AuditedDeposit {
  deposit: Deposit;
  claimHash: string;
  verdict: DepositVerdict;
}

export interface TokenBooks {
  token: string;
  /** What the token contract says the Berth contract holds. */
  held: bigint;
  /** What the Berth contract says it owes. */
  owed: bigint;
  /** held - owed. Negative means the contract owes more than it has. */
  surplus: bigint;
  /** Deposits not credited yet or rejected, which explain a positive surplus. */
  unreported: bigint;
}

export interface AuditReport {
  contractId: string;
  /** Ledgers the audit could see. The RPC keeps about a week of events. */
  fromLedger: number;
  toLedger: number;
  deposits: AuditedDeposit[];
  /** Transfers the contract credited itself through `deposit`. */
  direct: Deposit[];
  /**
   * Receipts the contract accepted in the audited ledgers that match no
   * deposit seen there. Either the deposit is older than the audit can
   * see, or attesters credited something that never arrived.
   */
  unexplained: { claimHash: string; id: bigint; token: string; amount: bigint; txHash: string }[];
  books: TokenBooks[];
  /** True when nothing contradicts the ledger. */
  ok: boolean;
  problems: string[];
}

/**
 * Checks a Berth contract against the ledger without trusting its
 * attesters. Needs no key: everything it reads is public.
 *
 * It answers three questions. Did every deposit get the credit the ledger
 * says it should? Did the contract credit anything the ledger does not
 * show? Does the contract hold at least what it owes?
 */
export async function audit(options: {
  berth: Berth;
  /** Tokens to check the books of. Tokens seen in deposits are added. */
  tokens?: string[];
  startLedger?: number;
  /** Replaces the global `fetch` for event reads, mainly for tests. */
  fetch?: typeof fetch;
  /** Replaces the token balance lookup, mainly for tests. */
  balanceOf?: (token: string, holder: string) => Promise<bigint>;
}): Promise<AuditReport> {
  const { berth } = options;
  const rpcUrl = berth.network.rpcUrl;
  const contractId = berth.contractId;
  const startLedger = options.startLedger ?? (await berth.since());
  const balanceOf =
    options.balanceOf ?? ((token: string, holder: string) => tokenBalance(berth.network, token, holder));

  const scan = await scanDeposits({ rpcUrl, contractId, startLedger, fetch: options.fetch });
  const receipts = await scanContractEvents({
    rpcUrl,
    contractId,
    startLedger,
    fetch: options.fetch,
    names: ['receipt_credited', 'receipt_pending'],
  });

  const problems: string[] = [];
  const deposits: AuditedDeposit[] = [];
  const known = new Set<string>();
  const unreported = new Map<string, bigint>();
  for (const deposit of scan.deposits) {
    const hash = claimHash(toClaim(deposit));
    known.add(hash);
    const receipt = await berth.receipt(toEventRef(deposit.event));
    let verdict: DepositVerdict;
    if (!receipt) {
      verdict = (await berth.isRejected(hash)) ? 'rejected' : 'unreported';
      unreported.set(deposit.token, (unreported.get(deposit.token) ?? 0n) + deposit.amount);
    } else if (Buffer.from(receipt.claim_hash).toString('hex') !== hash) {
      verdict = 'MISMATCH';
      problems.push(
        `transaction ${deposit.event.txHash} paid ${deposit.amount} of ${deposit.token} to id ` +
          `${deposit.id ?? 'none'}, but the contract accepted ${receipt.amount} of ${receipt.token} for id ${receipt.id}`,
      );
    } else {
      verdict = receipt.status === ReceiptStatus.Pending ? 'pending' : 'credited';
    }
    deposits.push({ deposit, claimHash: hash, verdict });
  }

  const unexplained: AuditReport['unexplained'] = [];
  const seen = new Set<string>();
  for (const event of receipts.decoded) {
    const hash = Buffer.from(event.topics[0] as Uint8Array).toString('hex');
    if (known.has(hash) || seen.has(hash)) continue;
    seen.add(hash);
    const data = event.data as { id: bigint; token: string; amount: bigint };
    unexplained.push({
      claimHash: hash,
      id: data.id,
      token: data.token,
      amount: data.amount,
      txHash: event.txHash,
    });
  }
  // A receipt for a deposit older than the events the RPC still has cannot
  // be checked, so it is reported but only counts as a problem when the
  // audit saw the contract's whole life.
  const fromLedger = Math.max(startLedger, scan.oldestLedger);
  if (unexplained.length > 0) {
    problems.push(
      `${unexplained.length} accepted receipt(s) match no deposit between ledgers ${fromLedger} and ${scan.latestLedger}`,
    );
  }

  const tokens = new Set<string>(options.tokens ?? []);
  for (const deposit of [...scan.deposits, ...scan.direct]) tokens.add(deposit.token);
  const books: TokenBooks[] = [];
  for (const token of tokens) {
    const [held, owed] = await Promise.all([balanceOf(token, contractId), berth.liabilities(token)]);
    books.push({ token, held, owed, surplus: held - owed, unreported: unreported.get(token) ?? 0n });
    if (held < owed) {
      problems.push(`the contract owes ${owed} of ${token} but holds only ${held}`);
    }
  }

  return {
    contractId,
    fromLedger,
    toLedger: scan.latestLedger,
    deposits,
    direct: scan.direct,
    unexplained,
    books,
    ok: problems.length === 0,
    problems,
  };
}
