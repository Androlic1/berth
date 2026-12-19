# Design notes

## The gap this fills

A transfer to a muxed contract address (`W...`) is handled entirely by the token contract. It credits the
underlying contract address and publishes

```
topics: ["transfer", from, to]        to is the plain C... address
data:   { amount: i128, to_muxed_id: u64 }
```

The receiving contract is not invoked, and a muxed address cannot be used as a storage key. So a contract that
wants per-user deposit addresses has two choices: require payers to call it, which gives up "pay from any wallet",
or learn about transfers from outside. Berth does both. `deposit` is the first; attestation is the second.

This was checked on testnet before anything was built: a transfer of the native asset to a `W...` address moved the
balance to the contract, did not call it, and produced the event above.

## Claims and receipts

A claim is `{ event: { ledger, tx_hash, op_index, event_index }, token, id, amount }`. Its hash is the SHA-256 of
its XDR encoding. The SDK computes the same hash locally (`claimHash`), and a test pins it to a value read from the
deployed contract.

`attest(attester, claim)`:

1. The caller must be an attester and sign. The claim's ledger must not be in the future.
2. If a receipt exists for the event: the same claim returns its state and changes nothing; a different claim fails
   with `ConflictingReceipt`. This is the replay protection. A receipt is stored under the transaction hash,
   operation index and event index only, so a second claim that differs just in its ledger number meets the same
   receipt. Receipts are persistent and never removed, except by `reject`.
3. A rejected claim hash fails with `ClaimRejected`.
4. The approval is recorded under the claim hash in temporary storage. Approvals from addresses that are no longer
   attesters are ignored.
5. Below the threshold the call returns `Recorded`.
6. At the threshold the contract reads its own token balance. If liabilities plus the amount would exceed it, the
   call fails with `NotBacked`. Otherwise liabilities grow by the amount and a receipt is written: `Credited` and
   the balance is credited at once, or `Pending` with a `ready_ledger` when a challenge window is configured.

`finalize(event)` credits a pending receipt once the window has passed; anyone may call it. `reject(event)` removes
a pending receipt, releases its liability and blocks its claim hash; a correct claim for the same event can still be
attested, because it has a different hash. `reinstate(claim_hash)` lifts a block set by mistake and credits nothing
by itself.

### Why approvals are per claim hash

Attesters must agree on every field. Two attesters who report different ids for the same event do not add up to a
threshold, so one dishonest attester cannot piggyback on honest reports.

### Why the solvency check is the real guarantee

`liabilities(token)` is the sum of all account balances, invoice escrows and pending receipts in that token, and
every path that credits anything raises it by exactly that amount; every path that pays out lowers it. A credit is
refused when `liabilities + amount > token.balance(contract)`. Whatever attesters claim, total credits cannot
exceed what the contract holds. `the_books_always_balance` runs 700 random operations and checks after each one that balances plus escrows plus
pending receipts equal liabilities and that liabilities never exceed holdings. Among the operations are claims for
payments that never happened: each is accepted only when the contract holds uncredited tokens of at least that
amount, and refused with `NotBacked` otherwise.

### Direct deposits and double counting

`deposit` transfers tokens to the contract, which also produces a transfer event to the contract's address, without
an id. If an attester reported that event the amount would be claimed twice. The solvency check would refuse it
unless other uncredited deposits happened to be waiting, in which case it could take their place. So the scanner
(`scanDeposits`) reads the contract's own `credited` events with source 0 alongside the transfers and removes, per
transaction and operation, one matching transfer for each. Those are returned separately as `direct` and never
attested. The audit shows them as "through the contract".

## Where unmatched money goes

An attested deposit whose id names no account or no invoice, or names an invoice in a different token, is credited to account
0, the house account, owned by the admin, and an `unmatched` event is published. A deposit that carries no id is
claimed for account 0 directly and shows as an ordinary credit there. The admin can
withdraw it back to the sender. A direct `deposit` or internal transfer to a bad target fails instead, because
there the caller can be told.

## Invoices

An invoice id is the top bit, then the merchant's account id in 31 bits, then the invoice's number within that
account in 32 bits. Each account keeps its own count, in its own storage entry. With one shared counter, every
`create_invoice` simulated against the same ledger would compute the same next id, and all but the first to be
applied would fail, because the entry they then need was not in the footprint they declared; a load test showed
exactly that. With a count per account, merchants do not meet. Tools name an invoice `account-number`: `2-5` is
the fifth invoice of account 2. Account ids still come from one counter, since opening an account is rare; when two
are opened in the same ledger, the SDK sends the loser again.

`received` counts everything paid; `escrow` is what the invoice holds. A payment adds to both. When an open
invoice's escrow reaches its amount, the amount leaves escrow, the fee goes to the fee account and the rest to the
merchant, and the status becomes `Paid`. What is left in escrow is an overpayment. Payments to an invoice that is
paid, cancelled or past its expiry only add to escrow. Expiry is judged when a payment is credited, which for an attested payment is after the attesters report and any
challenge window has passed, not when the payer sent it. A payment that was on time but credited late therefore
lands in escrow of an expired invoice, and the merchant sweeps it to accept it. The same holds for a payment still
pending when the merchant cancels. The contract cannot do better by itself, because a claim carries no time it could
trust more than the attesters who make it. The merchant's
owner moves escrow of a closed invoice with `refund_invoice` (to any address) or `sweep_invoice` (to the merchant,
minus the fee).

## Storage

| Key                                 | Kind       | Lifetime                                      |
| ----------------------------------- | ---------- | --------------------------------------------- |
| Admin, PendingAdmin, Paused, Config | instance   | extended to 30 days on every call             |
| Attesters, NextAccount              | instance   | same                                          |
| Account(id)                         | persistent | extended to 60 days when read or written      |
| InvoiceCount(account)               | persistent | same                                          |
| Balance(id, token)                  | persistent | same                                          |
| Liabilities(token)                  | persistent | same                                          |
| Receipt(event)                      | persistent | same                                          |
| Rejected(claim hash)                | persistent | same                                          |
| Invoice(id)                         | persistent | same                                          |
| Allowance(id, spender, token)       | persistent | same, and it carries its own expiry ledger    |
| Approvals(claim hash)               | temporary  | one day; a claim that stalls is reported anew |

Persistent entries that expire are archived, not deleted, and can be restored. An operator of a long-lived
deployment should extend receipts of old events, or accept that a restore is needed before such an event could be
attested again; either way an archived receipt cannot be replayed, because writing it again requires restoring it
first.

## Errors

| Code | Name                | Meaning                                                               |
| ---- | ------------------- | --------------------------------------------------------------------- |
| 1    | Paused              | The contract is paused by its admin                                   |
| 2    | InvalidAmount       | An amount was zero or negative                                        |
| 3    | InvalidConfig       | Threshold, fee or attester list not acceptable                        |
| 4    | AccountNotFound     | No account with this id                                               |
| 5    | InsufficientBalance | The account does not hold enough                                      |
| 6    | NotAttester         | The caller is not on the attester list                                |
| 7    | ConflictingReceipt  | A different claim was already accepted for this event                 |
| 8    | ClaimRejected       | The claim was vetoed                                                  |
| 9    | NotBacked           | Crediting would make liabilities exceed holdings                      |
| 10   | ReceiptNotFound     | No receipt for this event                                             |
| 11   | ReceiptNotPending   | The receipt is not in the challenge window                            |
| 12   | NotMature           | The challenge window has not passed                                   |
| 13   | InvoiceNotFound     | No invoice with this id                                               |
| 14   | InvoiceOpen         | The invoice is open, its escrow cannot be moved                       |
| 15   | InvoiceClosed       | The invoice is not open                                               |
| 16   | InsufficientEscrow  | The invoice does not hold that much                                   |
| 17   | AllowanceExceeded   | The allowance is missing, expired or too small                        |
| 18   | RegistrationClosed  | Reserved, not returned: a closed deployment asks for the admin's key  |
| 19   | NoPendingAdmin      | No admin handover is waiting                                          |
| 20   | EventFromFuture     | The claim names a ledger that has not closed                          |
| 21   | InvalidId           | An account id was given where an invoice id is needed, or the reverse |
| 22   | InvalidExpiry       | The invoice expiry is not in the future                               |
| 23   | WrongToken          | The invoice is denominated in a different token                       |
| 24   | ClaimNotRejected    | Nothing to reinstate                                                  |
| 25   | OutOfIds            | The account limit or the account's invoice numbers are used up        |

## Events

Every state change publishes a typed event; the first topic is its name in snake case: `account_opened`,
`owner_changed`, `credited` (with a source: 0 direct, 1 attested, 2 transfer, 3 invoice, 4 fee), `unmatched`,
`attested`, `receipt_pending`, `receipt_credited`, `receipt_rejected`, `claim_reinstated`, `withdrawn`,
`transferred`, `approved`, `invoice_created`, `invoice_payment`, `invoice_paid`, `invoice_closed`,
`invoice_refunded`, `invoice_swept`, `config_changed`, `attesters_changed`, `admin_changed`, `paused_changed`,
`upgraded`.

## The attester

One round: read transfer and mint events to the contract since the cursor; for each deposit, read the receipt and
the approvals (free) and skip what the contract already has; otherwise send `attest`. `NotBacked` and `Paused` are
retried in later rounds, up to a limit; anything else the contract refuses is reported and dropped. Pending
receipts are finalized when they mature. State is a cursor plus the retry and maturing lists, saved atomically.
Every 120 rounds, or on request, a round rescans everything the RPC still has, which heals anything missed and
picks up reinstated claims.

The RPC serves a bounded stretch of ledgers per request, so a short page does not mean the end. Reading continues
until the cursor reaches the latest ledger.

## The audit

Independent of the attesters and of any key:

1. For every deposit on the ledger, compute the claim it should have produced and compare its hash with the
   receipt the contract holds. Equal: credited or pending. Missing: unreported, or rejected. Different: the
   contract credited something else for that event, which is reported as a problem.
2. For every `receipt_credited` and `receipt_pending` event, check that its claim hash belongs to a deposit seen
   on the ledger. One that does not is reported.
3. Per token, compare what the token contract says Berth holds with what Berth says it owes, and explain the
   difference by the deposits not yet credited.

Step 2 is limited by how far back the RPC keeps events.

## Allowances

An allowance records the owner who granted it and is honoured only while that address still owns the account, so
handing an account over, or handing over the admin role for the house account, ends every allowance given before.
The spender chooses the destination, which makes an allowance a right to take, not only to pay.

## Fees

The fee is `amount * fee_bps / 10000`, rounded down, taken on settlement and on `sweep_invoice`. `refund_invoice`
takes none, since a refund normally goes back to the payer. A merchant can use that to avoid the fee by cancelling
and refunding to themselves. Closing this would mean restricting where refunds may go, which the contract cannot
judge, so the fee is documented as cooperative.

## Review

After the build a separate reviewer, given only the code, tried to break the contract with its own tests. It could
not break the liabilities invariant, find a missing authorisation or strand funds. It did find that allowances
survived a change of owner, that the replay key included the ledger number, that an extreme challenge window or
claim amount trapped instead of failing cleanly, and that the expiry event could be published without the status
being stored. Those are fixed and have tests. The fee and expiry behaviour above were also raised and are
described here as they are.

A load test on testnet came after the review; the README describes it. It found that shared id counters made
concurrent creations fail and that the SDK mishandled a transaction that failed on the ledger. Both are fixed.

## What was left out on purpose

- A light-client proof of the transfer event inside the contract would remove the attesters, but Soroban contracts
  cannot read ledger events or transaction results, so there is nothing to verify a proof against.
- Bonded attesters with slashing. The challenge window and the public audit give detection; economic punishment
  needs a token and governance that do not belong in this size of project.
- Automatic refunds of unmatched deposits to the sender. A sender can be a contract or an exchange hot wallet that
  cannot receive refunds sensibly, so the decision stays with the operator.
