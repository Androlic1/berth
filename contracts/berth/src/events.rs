use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountOpened {
    #[topic]
    pub id: u64,
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerChanged {
    #[topic]
    pub id: u64,
    pub owner: Address,
}

/// `deposit` moved tokens into the contract and credited them in the same
/// call. Off-chain readers use it to tell that transfer from one that
/// still needs an attestation, whatever the deposit paid for.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposited {
    #[topic]
    pub to: u64,
    #[topic]
    pub token: Address,
    pub amount: i128,
    pub from: Address,
}

/// A balance went up. `source` says why: 0 direct deposit, 1 attested
/// deposit, 2 internal transfer, 3 invoice settlement, 4 fee, 5 share of a
/// split, 6 subscription charge, 7 excess returned by an invoice.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Credited {
    #[topic]
    pub id: u64,
    #[topic]
    pub token: Address,
    pub amount: i128,
    pub source: u32,
}

/// A deposit could not be matched and went to the house account.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Unmatched {
    #[topic]
    pub id: u64,
    #[topic]
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attested {
    #[topic]
    pub claim_hash: BytesN<32>,
    #[topic]
    pub attester: Address,
    pub approvals: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiptPending {
    #[topic]
    pub claim_hash: BytesN<32>,
    pub id: u64,
    pub token: Address,
    pub amount: i128,
    pub ready_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiptCredited {
    #[topic]
    pub claim_hash: BytesN<32>,
    pub id: u64,
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiptRejected {
    #[topic]
    pub claim_hash: BytesN<32>,
    pub id: u64,
    pub token: Address,
    pub amount: i128,
}

/// The admin lifted the rejection of a claim.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimReinstated {
    #[topic]
    pub claim_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub id: u64,
    #[topic]
    pub token: Address,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transferred {
    #[topic]
    pub from: u64,
    #[topic]
    pub to: u64,
    #[topic]
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Approved {
    #[topic]
    pub id: u64,
    #[topic]
    pub spender: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
    pub expiration_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceCreated {
    #[topic]
    pub invoice: u64,
    #[topic]
    pub merchant: u64,
    pub token: Address,
    pub amount: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoicePayment {
    #[topic]
    pub invoice: u64,
    pub amount: i128,
    pub received: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoicePaid {
    #[topic]
    pub invoice: u64,
    #[topic]
    pub merchant: u64,
    pub amount: i128,
    pub fee: i128,
}

/// The invoice stopped being open without being paid. `status` is the new
/// status: 2 expired, 3 cancelled.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceClosed {
    #[topic]
    pub invoice: u64,
    pub status: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceRefunded {
    #[topic]
    pub invoice: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceSwept {
    #[topic]
    pub invoice: u64,
    pub amount: i128,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigChanged {
    pub threshold: u32,
    pub maturity_ledgers: u32,
    pub open_registration: bool,
    pub fee_bps: u32,
    pub fee_account: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttestersChanged {
    pub count: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChanged {
    pub admin: Address,
}

/// The admin named the next admin; nothing changes until that address accepts.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    pub new_admin: Address,
}

/// Drop addresses were turned on: the code every drop runs.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DropCodeSet {
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PausedChanged {
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgraded {
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuleSet {
    #[topic]
    pub id: u64,
    pub shares: u32,
    pub forward: Option<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuleCleared {
    #[topic]
    pub id: u64,
}

/// A rule sent what was left of an incoming amount out of the contract.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Forwarded {
    #[topic]
    pub id: u64,
    #[topic]
    pub token: Address,
    pub to: Address,
    pub amount: i128,
}

/// The token refused the transfer a rule asked for. The amount stays in the
/// account.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ForwardFailed {
    #[topic]
    pub id: u64,
    #[topic]
    pub token: Address,
    pub to: Address,
    pub amount: i128,
}

/// An invoice returned money it did not ask for to its sender.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceReturned {
    #[topic]
    pub invoice: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Subscribed {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub merchant: u64,
    pub token: Address,
    pub limit: i128,
    pub period: u64,
    pub max_total: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubscriptionCharged {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub merchant: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubscriptionCancelled {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
}

/// A guardian key was set, replaced or removed. `key_hash` is the SHA-256
/// of the new key, or all zeros when the key was removed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianChanged {
    pub key_hash: BytesN<32>,
    pub delay_ledgers: u32,
}

/// The guardian key started moving the admin role to `new_admin`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryStarted {
    pub new_admin: Address,
    pub ready_ledger: u32,
}
