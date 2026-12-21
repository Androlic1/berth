import { Buffer } from 'buffer';
import {
  ReceiptStatus,
  HOUSE_ACCOUNT,
  claimHash,
  depositAddress,
  depositNamedBy,
  readTransaction,
  scanContractEvents,
  scanDeposits,
  toClaim,
  toEventRef,
  tokenBalanceAt,
  type Asked,
  type At,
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
   * deposit, although the deposit they name would be among the events the
   * audit read: attesters credited something that never arrived.
   */
  unexplained: UnmatchedReceipt[];
  /**
   * Receipts that name a deposit from before the first ledger the RPC
   * still keeps events of, so there is no event to set them against. Each
   * was looked up in the ledger's archive instead: `matches` when the
   * transaction it names is there and is a transfer of that amount of that
   * token to the address of that id, `unread` when the archive could not
   * say (it was not reachable, or the transfer was made from inside
   * another contract's call). One whose transaction turns out to be
   * something else is not here but among `unexplained`.
   */
  beyond: (UnmatchedReceipt & { archive: 'matches' | 'unread' })[];
  books: TokenBooks[];
  /** True when nothing contradicts the ledger. */
  ok: boolean;
  problems: string[];
}

export interface UnmatchedReceipt {
  claimHash: string;
  id: bigint;
  token: string;
  amount: bigint;
  txHash: string;
}

/**
 * Sets a transaction from the archive against the receipt that names it as
 * its deposit. A deposit made by the payer is one call: `transfer` of the
 * receipt's token, to the address of the receipt's id, of its amount.
 */
function compare(
  transaction: { successful: boolean; asked: Asked[] },
  receipt: UnmatchedReceipt,
  contractId: string,
): 'matches' | 'differs' | 'unread' {
  // A transaction that failed moved nothing.
  if (!transaction.successful) return 'differs';
  const transfers = transaction.asked.filter((one) => one.does === 'call' && one.fn === 'transfer');
  // Not a transfer made directly: the money may have moved inside another
  // contract's call, which the transaction itself does not show.
  if (transfers.length === 0) return 'unread';
  // A transfer to the contract's plain address is credited to the house account.
  const targets =
    receipt.id === HOUSE_ACCOUNT
      ? [contractId, depositAddress(contractId, receipt.id)]
      : [depositAddress(contractId, receipt.id)];
  const has = (args: unknown[], key: string, values: string[]) =>
    args.some((arg) => values.includes(String((arg as Record<string, unknown> | null)?.[key])));
  const same = transfers.some(
    (one) =>
      one.does === 'call' &&
      one.contract === receipt.token &&
      has(one.args, 'address', targets) &&
      has(one.args, 'i128', [receipt.amount.toString()]),
  );
  return same ? 'matches' : 'differs';
}

/** How many more times the books of a token are read to get both sides from one ledger. */
const BOOK_READS = 8;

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
  /**
   * Replaces the token balance lookup, mainly for tests. It may answer with
   * the ledger the balance was read from; the audit then sets it beside
   * liabilities read from that same ledger only.
   */
  balanceOf?: (token: string, holder: string) => Promise<bigint | At<bigint>>;
  /**
   * Replaces the lookup of the deposit that the transaction behind a
   * receipt names, mainly for tests.
   */
  depositOf?: (txHash: string) => Promise<{ ledger: number; txHash: string } | undefined>;
  /** Replaces the lookup of a transaction in the ledger's archive, mainly for tests. */
  archived?: (txHash: string) => Promise<{ successful: boolean; asked: Asked[] } | undefined>;
}): Promise<AuditReport> {
  const { berth } = options;
  const rpcUrl = berth.network.rpcUrl;
  const contractId = berth.contractId;
  const startLedger = options.startLedger ?? (await berth.since());
  // With the ledger each amount was read from. A lookup given from outside
  // may name no ledger; its answer is then taken as it comes.
  const balanceAt = async (token: string, holder: string): Promise<{ value: bigint; ledger?: number }> => {
    if (!options.balanceOf) return tokenBalanceAt(berth.network, token, holder);
    const answer = await options.balanceOf(token, holder);
    return typeof answer === 'bigint' ? { value: answer } : answer;
  };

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

  const unmatched: UnmatchedReceipt[] = [];
  const seen = new Set<string>();
  for (const event of receipts.decoded) {
    // The receipts were read a moment after the deposits. A receipt from a
    // ledger the deposits were not read up to belongs to a deposit that is
    // not in the list yet, not to no deposit at all.
    if (event.ledger > scan.latestLedger) continue;
    const hash = Buffer.from(event.topics[0] as Uint8Array).toString('hex');
    if (known.has(hash) || seen.has(hash)) continue;
    seen.add(hash);
    // A claim the admin rejected in its window was never credited and holds
    // nothing now: it is not an accepted receipt.
    if (await berth.isRejected(hash)) continue;
    const data = event.data as { id: bigint; token: string; amount: bigint };
    unmatched.push({
      claimHash: hash,
      id: data.id,
      token: data.token,
      amount: data.amount,
      txHash: event.txHash,
    });
  }
  // The RPC keeps about a week of events. A deposit from before that and
  // its receipt from after it leave a receipt with nothing to set it
  // against. The transaction that made the receipt names its deposit, so
  // the audit can tell that case from a credit for a deposit that should
  // be among the events and is not. What it names is the attesters' word,
  // so the deposit is then looked up where every transaction is kept.
  const fromLedger = Math.max(startLedger, scan.oldestLedger);
  const depositOf =
    options.depositOf ??
    (async (txHash: string) => {
      const found = await readTransaction(berth.network, txHash);
      return found ? depositNamedBy(found.asked, contractId) : undefined;
    });
  const archived = options.archived ?? ((txHash: string) => readTransaction(berth.network, txHash));
  const unexplained: UnmatchedReceipt[] = [];
  const beyond: AuditReport['beyond'] = [];
  for (const receipt of unmatched) {
    let named: { ledger: number; txHash: string } | undefined;
    if (scan.oldestLedger > startLedger) {
      try {
        named = await depositOf(receipt.txHash);
      } catch {
        // Not known, so the receipt counts as unexplained.
      }
    }
    if (!named || named.ledger < startLedger || named.ledger >= scan.oldestLedger) {
      unexplained.push(receipt);
      continue;
    }
    let archive: ReturnType<typeof compare> = 'unread';
    try {
      const transaction = await archived(named.txHash);
      if (transaction) archive = compare(transaction, receipt, contractId);
    } catch {
      // The archive could not be asked; the receipt stays not compared.
    }
    if (archive === 'differs') unexplained.push(receipt);
    else beyond.push({ ...receipt, archive });
  }
  if (unexplained.length > 0) {
    problems.push(
      `${unexplained.length} accepted receipt(s) match no deposit between ledgers ${fromLedger} and ${scan.latestLedger}`,
    );
  }

  const tokens = new Set<string>(options.tokens ?? []);
  for (const deposit of [...scan.deposits, ...scan.direct]) tokens.add(deposit.token);
  const books: TokenBooks[] = [];
  for (const token of tokens) {
    // What the contract holds and what it owes are two reads. A withdrawal
    // that lands between them leaves the balance without the money and the
    // debt still with it: a solvent contract would look short for a moment.
    // So the pair counts only when both were read from the same ledger;
    // otherwise both are read again.
    let read = await Promise.all([balanceAt(token, contractId), berth.liabilitiesAt(token)]);
    const together = () => read[0].ledger === undefined || read[0].ledger === read[1].ledger;
    for (let again = 0; !together() && again < BOOK_READS; again += 1) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      read = await Promise.all([balanceAt(token, contractId), berth.liabilitiesAt(token)]);
    }
    const [held, owed] = [read[0].value, read[1].value];
    books.push({ token, held, owed, surplus: held - owed, unreported: unreported.get(token) ?? 0n });
    if (held < owed) {
      problems.push(
        together()
          ? `the contract owes ${owed} of ${token} but holds only ${held}`
          : `the contract owes ${owed} of ${token} and holds ${held}, but the two were read from different ledgers ` +
              `(${read[1].ledger} and ${read[0].ledger}): run the audit again before believing it`,
      );
    }
  }

  return {
    contractId,
    fromLedger,
    toLedger: scan.latestLedger,
    deposits,
    direct: scan.direct,
    unexplained,
    beyond,
    books,
    ok: problems.length === 0,
    problems,
  };
}
