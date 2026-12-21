use soroban_sdk::{contracttype, Address, BytesN, String, Vec};

/// Invoice ids live in the upper half of the 64-bit id space, so a deposit
/// address tells an account from an invoice without a lookup.
///
/// Below the flag an invoice id holds the merchant's account id in 31 bits
/// and the invoice's number within that account in 32 bits. Each account
/// numbers its own invoices, so two merchants creating invoices in the same
/// ledger never touch the same counter.
pub const INVOICE_FLAG: u64 = 1 << 63;

/// Bits of an invoice id that hold the invoice's number within its account.
pub const INVOICE_NUMBER_BITS: u32 = 32;

/// Highest invoice number within one account.
pub const MAX_INVOICE_NUMBER: u64 = (1 << INVOICE_NUMBER_BITS) - 1;

/// Highest account id, so that it fits in an invoice id.
pub const MAX_ACCOUNT_ID: u64 = (1 << 31) - 1;

/// Account 0 belongs to the admin. It receives deposits that could not be
/// matched to an account or invoice, and the fees when no fee account is set.
pub const HOUSE_ACCOUNT: u64 = 0;

/// Upper bound for the invoice fee: 5%.
pub const MAX_FEE_BPS: u32 = 500;

/// Longest challenge window: about 30 days of ledgers.
pub const MAX_MATURITY_LEDGERS: u32 = 518_400;

/// Upper bound for the number of attesters.
pub const MAX_ATTESTERS: u32 = 20;

/// Upper bound for the number of shares in a rule, so a rule can never make
/// crediting a deposit expensive.
pub const MAX_SHARES: u32 = 8;

/// Deployment settings. Changed only by the admin.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// How many distinct attesters must report the same deposit before it
    /// is credited.
    pub threshold: u32,
    /// Challenge window in ledgers between reaching the threshold and the
    /// credit becoming spendable. 0 credits at once.
    pub maturity_ledgers: u32,
    /// When false, only the admin opens accounts.
    pub open_registration: bool,
    /// Fee taken from settled invoices, in basis points.
    pub fee_bps: u32,
    /// Account that receives the fees.
    pub fee_account: u64,
}

/// A pooled account. Its deposit address is the contract address muxed
/// with the account id.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Account {
    pub owner: Address,
    pub created_ledger: u32,
    /// How many times the account has changed owner. Permissions an owner
    /// gave carry this number and die when it moves on, so they stay dead
    /// even if the account later returns to the same address.
    pub handovers: u32,
}

/// Position of one event on the ledger. It identifies a deposit uniquely.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EventRef {
    pub ledger: u32,
    pub tx_hash: BytesN<32>,
    pub op_index: u32,
    pub event_index: u32,
}

/// What an attester reports: this event moved `amount` of `token` to the
/// contract with muxed id `id`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claim {
    pub event: EventRef,
    pub token: Address,
    pub id: u64,
    pub amount: i128,
    /// The address the event names as the sender, or none for a mint. It is
    /// where an invoice that returns excess payments sends them.
    pub from: Option<Address>,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ReceiptStatus {
    /// The threshold is reached and the amount is reserved, but the
    /// challenge window is still running.
    Pending = 0,
    /// The amount is credited.
    Credited = 1,
}

/// The accepted claim for a ledger event. Kept forever, so the same event
/// is never credited twice.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub claim_hash: BytesN<32>,
    pub token: Address,
    pub id: u64,
    pub amount: i128,
    pub status: ReceiptStatus,
    /// First ledger at which a pending receipt can be finalized.
    pub ready_ledger: u32,
    /// The sender the claim named.
    pub payer: Option<Address>,
}

/// Result of `attest`.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum AttestOutcome {
    /// Recorded, the threshold is not reached yet.
    Recorded = 0,
    /// Threshold reached, waiting for the challenge window.
    Pending = 1,
    /// Threshold reached and credited.
    Credited = 2,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum InvoiceStatus {
    Open = 0,
    Paid = 1,
    Expired = 2,
    Cancelled = 3,
}

/// A payment request with its own deposit address.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Invoice {
    /// Account that is paid.
    pub merchant: u64,
    pub token: Address,
    /// Amount due.
    pub amount: i128,
    /// Everything ever received for this invoice.
    pub received: i128,
    /// Held by the invoice: a partial payment while open, afterwards
    /// overpayments and late payments. Refundable or sweepable.
    pub escrow: i128,
    pub status: InvoiceStatus,
    pub created_at: u64,
    /// Unix time after which the invoice no longer settles. 0 never expires.
    pub expires_at: u64,
    /// Free text for the merchant, e.g. an order number.
    pub memo: String,
    /// When true, money the invoice did not ask for goes straight back to
    /// whoever sent it: the part above the amount due, and any payment that
    /// arrives after the invoice is paid, cancelled or expired.
    pub refund_excess: bool,
}

/// One part of a split: `bps` basis points of every incoming amount go to
/// account `to`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Share {
    pub to: u64,
    pub bps: u32,
}

/// What an account does with money the moment it comes in. The shares are
/// paid first, each from the whole incoming amount; what is left is sent to
/// `forward` if that is set, and stays in the account otherwise.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rule {
    pub shares: Vec<Share>,
    pub forward: Option<Address>,
}

/// What a subscriber agrees to. Every bound is the subscriber's.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// Account that is paid, and whose owner charges.
    pub merchant: u64,
    pub token: Address,
    /// Most that can be charged within one period.
    pub limit: i128,
    /// Length of a period in seconds.
    pub period: u64,
    /// Most that can ever be charged. 0 sets no such cap.
    pub max_total: i128,
    /// Unix time after which nothing can be charged. 0 never expires.
    pub expires_at: u64,
}

/// A standing permission from one account to another: the merchant may
/// take up to `limit` per period, without a new signature each time, and
/// never more than `max_total` in all.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Subscription {
    /// Account that is paid, and whose owner charges.
    pub merchant: u64,
    pub token: Address,
    /// Most that can be charged within one period.
    pub limit: i128,
    /// Length of a period in seconds.
    pub period: u64,
    /// Most that can ever be charged. 0 sets no such cap.
    pub max_total: i128,
    /// Unix time after which nothing can be charged. 0 never expires.
    pub expires_at: u64,
    /// Start of the period the counters below belong to.
    pub period_start: u64,
    pub charged_in_period: i128,
    pub charged_total: i128,
    /// The owner who agreed to it. A subscription ends when the paying
    /// account changes hands.
    pub owner: Address,
    /// The paying account's `handovers` when it was agreed.
    pub handovers: u32,
    pub active: bool,
}

/// A spending limit an account owner gives to another address.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    /// The owner who granted it. An allowance stops working when the
    /// account changes hands.
    pub owner: Address,
    /// The account's `handovers` when it was granted.
    pub handovers: u32,
    pub amount: i128,
    /// Last ledger at which the allowance can be used.
    pub expiration_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    PendingAdmin,
    Paused,
    Config,
    Attesters,
    NextAccount,
    Account(u64),
    InvoiceCount(u64),
    Balance(u64, Address),
    Liabilities(Address),
    Receipt(EventRef),
    Rejected(BytesN<32>),
    Approvals(BytesN<32>),
    Invoice(u64),
    Allowance(u64, Address, Address),
    Rule(u64),
    SubscriptionCount(u64),
    Subscription(u64, u32),
    /// The ledger the contract was deployed in.
    Since,
    /// The code hash every drop runs.
    DropCode,
    /// The guardian key and its settings.
    Guardian,
    /// How many messages the guardian key has signed for this contract.
    GuardianNonce,
    /// A change of admin the guardian key has started.
    Recovery,
    /// Whether the drop of this id has been created.
    Drop(u64),
}

/// The longest delay a recovery may be given: about 30 days of ledgers.
pub const MAX_RECOVERY_DELAY: u32 = 30 * 17_280;

/// A post-quantum key that stands beside the admin's.
///
/// The admin signs with a classical key. Once a guardian key is set, the
/// two things that key alone should not be able to do need a signature by
/// the guardian key as well: replacing the contract's code, and replacing
/// or removing the guardian key. The guardian key can also move the admin
/// role to a new address after a delay, which is how an admin key that was
/// lost is replaced without a custodian.
///
/// The key is an ML-DSA-65 verifying key (FIPS 204), checked by the host
/// function Protocol 30 added. It is two kilobytes, so the contract keeps
/// only its SHA-256: 32 bytes of state instead of 1,952. The key itself
/// comes with each signature and is checked against that hash, which also
/// means it is not published until the first time it is used.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Guardian {
    /// SHA-256 of the key.
    pub key_hash: BytesN<32>,
    /// Ledgers between the start of a recovery and the moment it can be
    /// finished.
    pub delay_ledgers: u32,
}

/// The guardian's word on one action: its key and its signature over the
/// message for that action.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianProof {
    pub key: BytesN<1952>,
    pub signature: BytesN<3309>,
}

/// What `guardian` answers.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianInfo {
    /// SHA-256 of the key.
    pub key_hash: BytesN<32>,
    pub delay_ledgers: u32,
    /// The number the next message of the guardian key has to carry.
    pub nonce: u32,
}

/// A change of admin started by the guardian key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recovery {
    pub new_admin: Address,
    /// The first ledger in which it can be finished.
    pub ready_ledger: u32,
}

/// What a message of the guardian key is for. Part of the message, so a
/// signature for one purpose is never one for another.
pub mod guardian_action {
    pub const UPGRADE: u8 = 1;
    pub const SET_GUARDIAN: u8 = 2;
    pub const RECOVER: u8 = 3;
}
