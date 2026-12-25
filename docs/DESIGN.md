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
(`scanDeposits`) reads the contract's own `deposited` events alongside the transfers and removes, per
transaction and operation, one matching transfer for each. `deposit` publishes `deposited` every time, whether
the money went to an account or into an invoice. An earlier version went by `credited` with source 0, which a
payment into an invoice does not publish, so that transfer would have been reported for the house account. When the
asset's issuer deposits, the asset reports a mint instead of a transfer; the scanner sets that aside the same way. Those are returned separately as `direct` and never
attested. The audit shows them as "through the contract".

## Drop addresses: deposits nobody has to vouch for

A `W...` address needs attesters because the token never tells Berth that it was paid. A drop address removes
that need for payers who can send to a contract address, which every Soroban-aware wallet can.

Every account and invoice id has a second address, an ordinary `C...` contract address. It is the address a
contract deployed by Berth with the id as its salt would have, so anyone can work it out from the Berth contract
id and the id, off the ledger (`dropAddress` in the SDK) or on it (`drop_address`). Nothing has to exist there for
a token to accept a transfer to it: the token keeps a balance for an address whether or not a contract lives at
it. Stellar asset contracts and SEP-41 tokens behave this way, and a test on testnet confirmed it before the
design was built on it.

`collect(id, token)` brings the money in. On the first call for an id Berth deploys a 1.4 kB contract,
`berth-drop`, at that address, with itself as the owner. The drop has one function that matters:
`sweep(token)` sends its whole balance of the token to its owner and can be called by the owner only. Berth calls
it, measures how much its own balance grew, adds exactly that to its liabilities and credits the id.

Nobody is trusted in this path:

- The amount is what the token moved, measured by Berth in the same transaction. No claim is involved, so there
  is nothing to forge.
- The id is fixed by the address. A drop can only ever pay the Berth that derived it, for the id in its salt.
- Anyone may call `collect`, and it does not matter who: the caller chooses nothing and gets nothing. A merchant's
  server, the payer's wallet, a bot or a bystander all have the same effect. Two callers racing for one drop
  credit it once; the loser gets `NothingToCollect`.
- A drop that somebody else deployed first cannot exist: the address depends on Berth being the deployer.

What it costs: one more transaction per payment (the collection), the rent of one tiny contract per id that is
ever paid this way, and that the sender is not known to the contract. An exact invoice therefore cannot return an
overpayment made through its drop by itself; the excess waits in the invoice's escrow for the merchant to
refund.

A drop address behaves like the `W...` address of the same id with the attesters taken out, and the rules for
money that fits nothing are the same. What the id names is decided when the money is collected, not when it was
sent. Money at the drop of an id that names no account and no invoice, or in a token the invoice is not
denominated in, is credited to the house account and published as `unmatched`, where the admin can send it on.
The alternative, letting it wait for the id to come to exist, would hand it to whoever opens the account with
that number next. An invoice that closed before the collection treats the money as a late payment: it is held in
the invoice's escrow for the merchant to refund or accept. So whoever shows a drop address should also collect
from it, and both the payment page and the example shop do.

The two kinds of address answer different needs and one deployment offers both. `W...` works from every wallet
and exchange that can pay a muxed address and settles without a second transaction, at the price of attesters.
A drop address needs no attester and no trust, at the price of a collection. A merchant who wants no attesters
at all deploys with an empty attester list and uses drop addresses only.

Drops are turned on once per deployment by the admin naming the code of the drop contract (`set_drop_code`);
`berth deploy` does it, and `berth drops on` does it later for a deployment made without them. The code cannot
be changed afterwards, so a drop address always means the same thing. That also makes a wrong hash permanent,
short of an upgrade: the contract cannot check that the hash names code that is on the network. The tooling
never sends a hash it has not computed from the code it uploaded or found there.

A drop that has been collected from is a contract instance of its own and pays rent like any other. Every
collection extends it, and the code it runs, by thirty days. The balance waiting at a drop is an entry of the
token. Like every persistent entry on Stellar, either can be archived when nothing touches it for long, and is
restored, not lost, by the next transaction that needs it; the sender of that transaction pays for the restore.

A collection publishes `deposited` like a direct deposit does, with the drop as the sender, and `credited` with
source 8. The scanner sets the drop's transfer aside as "through the contract", so attesters never report it.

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

### Exact invoices

An invoice created with `refund_excess` keeps what it asked for and nothing else. When a payment settles it, the
escrow left over goes back in the same call; when a payment reaches it after it closed, the whole payment goes
back. Back means: to the wallet the transfer came from for an attested deposit, to the caller for a direct
`deposit`, to the paying account for a payment made inside the contract.

For that the contract has to know the sender of an attested deposit, so the sender is part of the claim. Attesters
who disagree about it do not reach the threshold, exactly as with the amount. A mint has no sender; then, and
whenever the token refuses the transfer back, the money stays in the invoice's escrow and the merchant refunds it
by hand as with an ordinary invoice. Nothing is lost by trying.

The return is a real token transfer out of the contract, so it lowers liabilities by the same amount, and only
after the token has accepted it.

## Rules for incoming money

A rule belongs to an account and says what happens to its income: up to eight shares, each a number of basis
points for another account, and optionally an address outside the contract that receives what is left.

Income is a direct deposit, an attested deposit, the proceeds of an invoice after the fee, and a subscription
charge. A transfer between accounts is not income, and neither is a share received through someone else's rule.
The second exclusion is what makes loops impossible: a rule is applied once, at the point where money enters an
account from outside it, and its outputs are plain credits.

Shares are computed from the full amount and rounded down; the remainder stays with the account or is forwarded.
A rule is checked when it is set: no share to itself, to an invoice or to an account that does not exist, no
account twice, at most 100% in all, and no forward to the contract itself. Forwarding uses the token's
`try_transfer`. If the token or the receiver refuses, the money stays in the account and a `forward_failed` event
says so; the deposit that brought it is credited regardless, so a bad forward address can never block a payer.
`set_owner` clears the rule, since it expressed the previous owner's wishes.

## Subscriptions

A subscription is a standing permission with bounds, stored under the paying account and numbered from 1. The
payer's owner creates it with the merchant account, the token, the most that may be taken per period, the length
of a period in seconds, and optionally a total and an end time. From then on the owner of the merchant account
calls `charge` with any amount that fits.

Periods are counted from the moment of subscribing and are not calendar months: the n-th period starts n periods
after the start. A charge first moves the subscription to the current period, which resets what was taken, then
checks the period limit, the total and the end time, then the payer's balance. What was not taken in one period is
gone; there is no carry-over, so a merchant that was offline for three periods cannot take three limits at once.

The charge is income for the merchant, so the fee is taken from it as from a settled invoice and the merchant's
rule applies to the rest. Either owner can cancel. The subscription records the owner who agreed to it and how
many times the account had changed hands by then, and is dead once either differs, for the same reason
allowances are. The merchant side is not pinned: whoever owns the merchant account charges, so a merchant who
hands the account over hands over its subscribers with it. `chargeable` returns what a charge could take now, so a merchant can ask before it tries.

Compared with an allowance: an allowance is one amount with an expiry and a spender who may send it anywhere. A
subscription renews by itself, is bounded per period, and can only pay the one merchant account it names.

## Billing

`charge` lets a merchant take any amount inside the limit, whenever it likes. Billing is the discipline on top:
a plan is a name, a token, a price and a period, and the biller charges every subscription the price of the
plan it fits, once per period. A subscription fits a plan with the same token and period and a price its limit
covers; when several fit, the dearest one, since that is what the subscriber agreed to pay up to.

Nothing about billing is stored in the contract and nothing in a database. Where a subscription stands for a
price is worked out from the subscription on the ledger (`billingOf` in the SDK): `paid` when what was charged in
the current period reaches the price, `due` when it does not, `short` when it does not and the account holds
less than what is missing, `ended` when it is cancelled, expired, at its total, or the paying account has
changed owner. The sum uses the same rule for periods as the contract, so it agrees with what a charge would do.

**Once per period.** A biller that reads "due" and then charges is not enough when two run at once: both read
"due". The contract's limit stops the second charge only when the limit equals the price, and a subscriber may
well allow more. What both billers share is the key that signs, and a Stellar account applies one transaction
per sequence number. So `Berth.bill` reads the key's sequence number first, the subscription after it, and sends
the charge only if the transaction it built carries exactly the next number. A charge by anyone with that key
after the first read uses that number up, the network cannot apply the transaction, and the biller reads again
and finds the period paid. A read of the subscription that comes from an older ledger than the number did is
repeated, since it proves nothing about a charge in between. Billers with
different keys cannot exist for one merchant account: only its owner charges.

**What the biller keeps.** A file with the cursor in the contract's events, what it last knew of each
subscription and the notices not delivered yet. It is a convenience. Started with no file, the biller finds
subscriptions again from the events and, for those older than the events the RPC keeps, by going through the
accounts once; it then reads each one's state from the ledger. What it cannot rebuild is whether a notice was
already sent, so after losing the file a `billing.paid` for the current period may be sent a second time, with
the same id.

**Notices.** `billing.paid` once per paid period, whoever charged it, with the transaction when the biller
itself charged; `billing.past_due` once when a period is due and the money is not there; `billing.lapsed` once
after the grace time; `billing.ended` once. Their ids name the subscription and the period, so a receiver drops
repeats the same way it does for event notices. A subscription that was short is charged in the first round
after it is topped up, for the current period only, and its `billing.paid` says `recovered`.

**A charge whose outcome is not known**, because the network accepted it and then went quiet, is not repeated
blindly. The subscription is left alone for six minutes, longer than any transaction of the biller stays valid,
and then read again.

**Throughput.** One key sends one transaction per ledger, so a biller charges about twelve subscriptions a
minute. A merchant with more subscribers than its shortest period allows would spread them over several
merchant accounts, each with its own key.

## Calls signed by a wallet

The subscribe page and the account page hold no key. `buildCall` in the SDK simulates one of five calls an
account owner makes (`open_account`, `deposit`, `subscribe`, `cancel_subscription`, `withdraw`) with the wallet's
address as source and returns the transaction; the wallet signs it; `submitSigned` sends it and reports "not
sent" only when that is known. The page works out which step is next from the ledger alone: whether the address
owns an account (the contract has no index by owner, so the page reads the newest 400 accounts), what it holds,
and whether a subscription that fits the plan already exists. A reload or a second tab therefore sees the same
state. Against a double click and a second tab the subscribe page takes a lock named after the contract and the
address, and checks once more before building and before sending that the step is still the next one. The
account page makes two calls, ending a subscription and taking money out, which the contract itself refuses
when they no longer fit, so it takes no lock. Once the wallet has answered, both pages say that the call is
being sent and stop counting down; a read that fails after the call went through is reported as a read that
failed, never as a call that failed.

**What a page asks a wallet to sign.** The address in a link names a contract, and through the contract or the
link a token. Both could be anything: a contract with functions of Berth's names that do something else, a
token whose `transfer` asks the signer for more. A simulation records whatever the code asks the signer for,
and a wallet shows a contract call, not its consequences. So the pay, subscribe and account pages do two things.

Before a wallet is offered, the contract's code on the ledger must have the same SHA-256 as the contract file
the site was built with (`contractCodeHash` in the SDK reads it from the contract's instance entry), and the
token must be XLM or a Stellar asset, which the page establishes by asking the token for its name and checking
that the asset of that name has this very contract id (`assetNamed`). Otherwise the page says why and offers no
wallet. This check is for the person; a contract can be upgraded by its operator a moment after it.

The check that holds is made on every transaction right before the wallet is asked. A Soroban transaction
names in its footprint every ledger entry it touches, the code of each contract it runs among them, and the
ledger runs nothing else. `codeRunBy` in the SDK reads those code hashes from a built transaction, and
`allowOnlyCode` (or `onlyCode` of `buildCall`) refuses one that could run anything but the hashes given. The
pages give the hashes of the Berth contract and the drop contract they carry. Stellar asset contracts are built
in and have no code entry, so they pass and a token that is a contract of its own does not. If the contract is
upgraded between that check and the ledger, the transaction no longer names the code it would run and fails.

`buildCall` also refuses, with `WrongSignerError`, a call that would need a signature other than the signer's,
since a simulation does not fail for that by itself.

A subscribe link carries the merchant's `W...` address (which holds the contract and the account), a price, a
period in seconds and optionally a token and a name. It is not signed and need not be: it grants nothing. The
customer's signature is over the call the page shows, and the page says who is paid, how much at most and how
often before any wallet is asked.

## The reference record

`berth demo` writes what it did to `record.json`: the contract, the two code hashes, the transactions worth
showing, each with what it does (creates this contract, calls a named function, pays the address of an id), and
the state it expects to have left (three invoices paid, a rule, two subscriptions with their
totals, a drop address). `berth verify` reads a record and checks each line against the network with no key:
the hash of the wasm files in this repository against the code the contract runs, each transaction against the
RPC and, when the RPC no longer has it, Horizon (that it succeeded, and from its envelope that it asks for what
the record says), each piece of state against the contract's views, what the
contract holds against what it owes, and the audit. A claim it cannot check is reported as such and not as
confirmed. `packages/cli/reference.json` is the record of the deployment the README names, so `npm run verify`
is the README checked by a program.

## Notices

The notifier reads the contract's events from a cursor, turns each into a JSON notice and posts it to one address.
Each post carries `berth-signature: t=<unix seconds>,v1=<HMAC-SHA256 of "t.body" with the shared secret>` and
`berth-delivery: <event id>`. The receiver recomputes the signature over the raw body and refuses old timestamps.

The queue and the cursor are saved before anything is posted, so a crash between reading and posting repeats a
notice instead of losing it. A failed post is tried again after 10 seconds, then 20, 40 and so on up to an hour,
thirty times in all, which is about a day. Each try is signed with the time of that try. Delivery is therefore at least once, and the event id lets the receiver drop repeats. One
receiver that is down does not hold up reading: events keep being queued in order. A round in which the events
cannot be read still delivers what is queued. If the saved cursor is older than what the RPC keeps, reading starts
again from the oldest ledger it has and the gap is logged, since nothing can recover those events.

## Storage

| Key                                 | Kind       | Lifetime                                           |
| ----------------------------------- | ---------- | -------------------------------------------------- |
| Admin, PendingAdmin, Paused, Config | instance   | extended to 30 days by every call that changes it  |
| Attesters, NextAccount              | instance   | same                                               |
| Guardian, GuardianNonce, Recovery   | instance   | same; they live and expire with the rest of it     |
| Account(id)                         | persistent | extended to 60 days when read or written           |
| InvoiceCount(account)               | persistent | same                                               |
| Balance(id, token)                  | persistent | same                                               |
| Liabilities(token)                  | persistent | same                                               |
| Receipt(event)                      | persistent | same                                               |
| Rejected(claim hash)                | persistent | same                                               |
| Invoice(id)                         | persistent | same                                               |
| Allowance(id, spender, token)       | persistent | same, and it carries its own expiry ledger         |
| Rule(account)                       | persistent | same                                               |
| SubscriptionCount(account)          | persistent | same                                               |
| Subscription(account, number)       | persistent | same                                               |
| Since, DropCode                     | instance   | written once: the deployment ledger, the drop code |
| Drop(id)                            | persistent | same; set when the drop of an id is deployed       |
| Approvals(claim hash)               | temporary  | one day; a claim that stalls is reported anew      |

The instance is one entry, extended by every call that changes state, the admin's and the guardian's included, and by the `admin` view. A contract nobody calls for 30 days has its instance archived like any other entry; anyone can restore it, and nothing in it is lost, a recovery under way included.

Persistent entries that expire are archived, not deleted, and can be restored. An operator of a long-lived
deployment should extend receipts of old events, or accept that a restore is needed before such an event could be
attested again; either way an archived receipt cannot be replayed, because writing it again requires restoring it
first.

## Errors

| Code | Name                    | Meaning                                                                |
| ---- | ----------------------- | ---------------------------------------------------------------------- |
| 1    | Paused                  | The contract is paused by its admin                                    |
| 2    | InvalidAmount           | An amount was zero or negative                                         |
| 3    | InvalidConfig           | Threshold, fee or attester list not acceptable                         |
| 4    | AccountNotFound         | No account with this id                                                |
| 5    | InsufficientBalance     | The account does not hold enough                                       |
| 6    | NotAttester             | The caller is not on the attester list                                 |
| 7    | ConflictingReceipt      | A different claim was already accepted for this event                  |
| 8    | ClaimRejected           | The claim was vetoed                                                   |
| 9    | NotBacked               | Crediting would make liabilities exceed holdings                       |
| 10   | ReceiptNotFound         | No receipt for this event                                              |
| 11   | ReceiptNotPending       | The receipt is not in the challenge window                             |
| 12   | NotMature               | The challenge window has not passed                                    |
| 13   | InvoiceNotFound         | No invoice with this id                                                |
| 14   | InvoiceOpen             | The invoice is open, its escrow cannot be moved                        |
| 15   | InvoiceClosed           | The invoice is not open                                                |
| 16   | InsufficientEscrow      | The invoice does not hold that much                                    |
| 17   | AllowanceExceeded       | The allowance is missing, expired or too small                         |
| 18   | RegistrationClosed      | Reserved, not returned: a closed deployment asks for the admin's key   |
| 19   | NoPendingAdmin          | No admin handover is waiting                                           |
| 20   | EventFromFuture         | The claim names a ledger that has not closed                           |
| 21   | InvalidId               | An account id was given where an invoice id is needed, or the reverse  |
| 22   | InvalidExpiry           | The invoice expiry is not in the future                                |
| 23   | WrongToken              | The invoice is denominated in a different token                        |
| 24   | ClaimNotRejected        | Nothing to reinstate                                                   |
| 25   | OutOfIds                | The account limit or the account's invoice numbers are used up         |
| 26   | InvalidRule             | Shares over 100%, to itself, to an invoice, repeated, or an empty rule |
| 27   | SubscriptionNotFound    | No subscription with this number under this account                    |
| 28   | SubscriptionEnded       | Cancelled, expired, or the paying account changed owner                |
| 29   | LimitExceeded           | The charge is above what is left of the period limit or the total      |
| 30   | NotParty                | The caller owns neither the paying nor the merchant account            |
| 31   | DropsNotEnabled         | The admin has not named the drop code yet                              |
| 32   | NothingToCollect        | Nothing is waiting at this drop address                                |
| 33   | DropsAlreadyEnabled     | The drop code is set and cannot be changed                             |
| 34   | GuardianNotSet          | A recovery was asked for and no guardian key is set                    |
| 35   | GuardianSignatureNeeded | A guardian key is set, and the call came without its proof             |
| 36   | NoRecovery              | No recovery is under way                                               |
| 37   | RecoveryNotReady        | The recovery's delay has not passed                                    |
| 38   | WrongGuardianKey        | The key that came with a signature is not the guardian key             |

## Events

Every state change publishes a typed event; the first topic is its name in snake case: `account_opened`,
`owner_changed`, `deposited` (every call of `deposit` or `collect`), `credited` (with a source: 0 direct, 1 attested, 2 transfer, 3 invoice, 4 fee, 5 share by a rule,
6 subscription charge, 7 returned by an exact invoice, 8 collected from a drop address), `unmatched`,
`attested`, `receipt_pending`, `receipt_credited`, `receipt_rejected`, `claim_reinstated`, `withdrawn`,
`transferred`, `approved`, `invoice_created`, `invoice_payment`, `invoice_paid`, `invoice_closed`,
`invoice_refunded`, `invoice_swept`, `invoice_returned`, `rule_set`, `rule_cleared`, `forwarded`,
`forward_failed`, `subscribed`, `subscription_charged`, `subscription_cancelled`, `config_changed`, `attesters_changed`, `admin_changed`, `paused_changed`,
`upgraded`, `guardian_changed`, `recovery_started`, `admin_proposed`, `drop_code_set`.

## The guardian key

The admin is one address with an ordinary signature, and `upgrade` lets it replace all the code. Two things can
go wrong with one key: it is stolen, or the scheme it signs with is broken. The guardian key is a second key of
another kind, ML-DSA-65, which Protocol 30 lets a contract verify with a host function
(`crypto().ml_dsa_65_verify`).

What it is asked for. `upgrade` and `set_guardian` need the admin's authorisation and, once a guardian is set,
the guardian's proof as well. `start_recovery` needs only the guardian's proof and no authorisation at all, so
that an owner without the admin key, and without any funded account of their own, can still have it sent.
`finish_recovery` needs nothing: the delay is the check. Everything else the admin does is unchanged.

What it signs. Not a transaction: a message of
`"berth guardian v1"`, the network id, the contract's address as XDR, one byte for the action (1 upgrade, 2 set
guardian, 3 recover), a 32-bit number that counts the guardian's signatures on this contract, and the thing
itself (the code hash; the hash of the next key, or zeros, and the delay; the new admin's address as XDR). The
ML-DSA context string is `berth`. Each accepted signature moves the number on, so none can be used twice, and a
rejected one moves nothing because the call fails as a whole. The SDK builds the same bytes
(`guardianMessage`), and one fixed vector is asserted on both sides, in `test.rs` and in `guardian.test.ts`;
`guardian_message` on the contract gives them too, for a signer who wants to compare.

What is stored. `Guardian { key_hash, delay_ledgers }` in instance storage, 36 bytes, with the counter and a
pending `Recovery { new_admin, ready_ledger }` beside it. The first version stored the 1,952-byte key in an
entry of its own, and setting it cost 1.6 XLM on testnet, nearly all of it rent. Now a call that needs the
guardian carries `GuardianProof { key, signature }`, the contract compares the SHA-256 of the key with the hash
it keeps (`WrongGuardianKey` if they differ) and only then verifies. Setting a guardian costs a few hundredths of an XLM ([COSTS.md](COSTS.md) has the measured fee),
nothing has a lifetime of its own to extend, and the key is not on the ledger until its first use. All zeros is
how "no key" is written in the message and in the `guardian_changed` event, so it is refused as a hash.

Who can stop what. A thief with the admin key cannot upgrade and cannot remove the guardian. A thief with the
guardian key can only start a recovery, which waits `delay_ledgers` (at most thirty days) and is public as an
event from its first ledger; the owner, holding both keys, replaces the guardian key, and that clears the
recovery. The admin alone cannot cancel a recovery, by design: the case the guardian exists for is an admin key
in the wrong hands. A recovery that finishes also clears a handover that was waiting, so an address proposed by
the old admin cannot take the role back.

A verification that fails traps in the host; there is no error number to return. The SDK turns that into
`GuardianSignatureError`.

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

The contract records the ledger it was deployed in and returns it from `since`. Nothing about a deployment can be
older, so the attester, the audit, the notifier and the web pages start reading there instead of at the oldest
ledger the RPC keeps. On testnet that took an audit from about eight seconds to about one.

## Allowances

An allowance records the owner who granted it and the account's `handovers` count at that moment, and is honoured
only while both still match. Handing an account over therefore ends every allowance given before, and they stay
ended if the account later returns to the same owner. The house account has no such count; its allowances are
tied to the admin address.
The spender chooses the destination, which makes an allowance a right to take, not only to pay.

## Fees

The fee is `amount * fee_bps / 10000`, rounded down, taken on settlement, on `sweep_invoice` and on each subscription charge. `refund_invoice`
takes none, since a refund normally goes back to the payer. A merchant can use that to avoid the fee by cancelling
and refunding to themselves. Closing this would mean restricting where refunds may go, which the contract cannot
judge, so the fee is documented as cooperative.

## A plan's refunds, one budget, the record

**Earned by time.** A plan sets every charge aside whole and frees `floor(amount * seconds used / period)` of
it as time passes. The alternative, paying the merchant at once and asking it back on a cancellation, makes
the refund depend on the merchant still holding the money. Here the merchant account's owner is the plan, and
`pay_out` sends only the balance above what is set aside, so the unused share is there when a subscriber
cancels. Freeing is a call of its own (`release`, `release_all`, and the next bill of the subscription) so
that a bill does not have to walk every subscriber; between two such calls the merchant's free balance is at
most what was earned, never more. Rounding goes to the subscriber, by less than one unit.

**Who moves the refund.** The amount of a refund depends on the second the transaction runs in, so a wallet
cannot sign a transfer of it ahead: the amount it saw in the simulation is not the amount at execution. The
subscriber therefore signs only "cancel this subscription", and the plan, which is the caller and the owner of
the merchant account, moves the amount it computes: into the subscriber's account (`cancel`) or out to the
account owner's address (`cancel_out`). A first version let the purse ask for the refund on the wallet's
behalf; it worked in tests with mocked signatures and failed on the ledger for exactly this reason.

**Undo and trial, remembered by paying account.** Counting the trial from each subscription and allowing an
undo on every charge lets one account subscribe, undo and subscribe again without end. The plan keeps one
small entry for each paying account: when its trial began and how many charges it has undone whole. After the
plan's number of undos a charge of that account is refunded by time from its first second, which still
returns nearly everything to someone who leaves at once and gives nothing to someone who stays the period.

**The schedule.** The next charge is due one period after the last was due, not after it was made, so a
biller that is an hour late does not make every later month start an hour later. When nobody bills for a
whole period or more, the subscriber is not charged for that time afterwards: the late bill starts the
schedule anew.

**One budget.** Each subscription has its own limit, and a wallet with ten of them has no bound on their sum.
The purse is the one place every charge from the wallet passes through, so it keeps the sum: a limit and a
period for each token, set by the wallet. Periods are fixed windows, as for a subscription's limit, because
"at most this much per period" can be said in one sentence and checked by reading two numbers. The switch is
the same idea with a limit of nothing and no period. Both live in the purse and not in Berth, whose code on
testnet and mainnet stays as deployed; the price is that they cover what is paid from the wallet and not a
balance paid in ahead.

**The record.** A subscriber deciding whether to sign has the merchant's page and nothing else. The plan
counts its own charges, undos, cancellations with a refund and price changes, in the calls that do them; no
call sets a counter. It says what happened, not to whom, and is shown as that.

## Review

After the build a separate reviewer, given only the code, tried to break the contract with its own tests. It could
not break the liabilities invariant, find a missing authorisation or strand funds. It did find that allowances
survived a change of owner, that the replay key included the ledger number, that an extreme challenge window or
claim amount trapped instead of failing cleanly, and that the expiry event could be published without the status
being stored. Those are fixed and have tests. The fee and expiry behaviour above were also raised and are
described here as they are.

A second review after the rules, exact invoices, subscriptions and the notifier were added looked at the whole
system. It again could not break the books, the limits, the authorisations, the rules or the storage lifetimes.
It found that a payment into an invoice through `deposit` was offered to the attesters again, that the notifier
stalled on a cursor older than the RPC's history and dropped notices after hours instead of a day, that a token
whose `transfer` returns a value was paid out but still counted as owed, that an allowance or subscription
revived when an account returned to an earlier owner, and that subscription charges paid no fee. Those are fixed
and have tests. Running the fixed code on testnet then showed that the scanner did not ask the RPC for the new
`deposited` event, which the unit tests could not see because their fake RPC ignored filters; the fake now
filters as the real one does.

A third pass looked only at those fixes. It could not break the contract. It found that a deposit by an asset's
issuer, which the asset reports as a mint, was still offered to the attesters, that the scanner could spin on an
RPC that returns the same cursor, and several races in the paid-API example's own counting. Those are fixed. It
also noted that `Account`, `Allowance` and `Subscription` gained a field, so this version must be deployed fresh:
entries stored by an older deployment would not decode after `upgrade`.

A fourth pass was aimed at drop addresses. It could not break the contract: a hostile token that tried to
re-enter `collect` and to pull money out of the drop and out of Berth got nowhere, a token that lies about
balances hurt only itself, a fee-on-transfer token stayed solvent, racing collectors were credited once, and the
drop address computed off-chain matched the contract's for every id tried. What it found was around the
contract. Money at the drop of an account that did not exist yet waited for the id, so with open registration
whoever opened that account next could take it; it now goes to the house account, as it does for a `W...`
address. The tools assumed every deployment had drop addresses and failed on older ones. The payment page hid
money waiting at the drop of a closed invoice and asked for the full amount when part was already waiting. The
shop promised a refund the contract cannot make for a drop payment and stopped looking at an order's drop once
it closed. The SDK gave up on a signed payment before the network could no longer take it. The scanner could
credit a collection to the wrong transfer when another of the same amount sat in the same operation. Those are
fixed and have tests.

A load test on testnet came after the first review; [TRY.md](TRY.md#under-load) describes it. It found that shared id counters made
concurrent creations fail and that the SDK mishandled a transaction that failed on the ledger. Both are fixed.

## What was left out on purpose

- A light-client proof of the transfer event inside the contract would remove the attesters, but Soroban contracts
  cannot read ledger events or transaction results, so there is nothing to verify a proof against.
- Bonded attesters with slashing. The challenge window and the public audit give detection; economic punishment
  needs a token and governance that do not belong in this size of project.
- Carry-over of unused subscription limit, and calendar months. Both make the most a payer can lose in one moment
  harder to state. With fixed periods and no carry-over it is one sentence: at most the limit per period.
- Automatic refunds of unmatched deposits to the sender. A sender can be a contract or an exchange hot wallet that
  cannot receive refunds sensibly, so the decision stays with the operator.
