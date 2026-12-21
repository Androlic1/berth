use soroban_sdk::contracterror;

/// Every way a Berth call can fail. The numbers are part of the public
/// interface and never change meaning between versions.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The contract is paused by its admin.
    Paused = 1,
    /// An amount was zero or negative.
    InvalidAmount = 2,
    /// The configuration is not acceptable (threshold, fee, attester list).
    InvalidConfig = 3,
    /// No account with this id.
    AccountNotFound = 4,
    /// The account does not hold enough of the token.
    InsufficientBalance = 5,
    /// The caller is not on the attester list.
    NotAttester = 6,
    /// A different claim was already accepted for the same ledger event.
    ConflictingReceipt = 7,
    /// The claim was vetoed during its challenge window.
    ClaimRejected = 8,
    /// Crediting the claim would make liabilities exceed the tokens held.
    NotBacked = 9,
    /// No receipt for this ledger event.
    ReceiptNotFound = 10,
    /// The receipt is not waiting in the challenge window.
    ReceiptNotPending = 11,
    /// The challenge window has not passed yet.
    NotMature = 12,
    /// No invoice with this id.
    InvoiceNotFound = 13,
    /// The invoice is still open, so its escrow cannot be moved.
    InvoiceOpen = 14,
    /// The invoice is not open any more.
    InvoiceClosed = 15,
    /// The invoice does not hold that much in escrow.
    InsufficientEscrow = 16,
    /// The allowance is missing, expired or too small.
    AllowanceExceeded = 17,
    /// Only the admin opens accounts on this deployment.
    RegistrationClosed = 18,
    /// There is no admin handover waiting to be accepted.
    NoPendingAdmin = 19,
    /// The claim refers to a ledger that has not closed yet.
    EventFromFuture = 20,
    /// The id is not valid for this operation (an account id where an
    /// invoice id is needed, or the other way round).
    InvalidId = 21,
    /// The invoice expiry is not in the future.
    InvalidExpiry = 22,
    /// The invoice is denominated in a different token.
    WrongToken = 23,
    /// The claim was not rejected, so there is nothing to reinstate.
    ClaimNotRejected = 24,
    /// No ids are left: the account limit is reached, or this account has
    /// used all its invoice numbers.
    OutOfIds = 25,
    /// The rule is empty, shares more than everything, or names a target
    /// that cannot be paid.
    InvalidRule = 26,
    /// There is no such subscription.
    SubscriptionNotFound = 27,
    /// The subscription was cancelled, has expired, or the paying account
    /// has changed owner.
    SubscriptionEnded = 28,
    /// The charge is above what the subscriber allowed for this period or
    /// in total.
    LimitExceeded = 29,
    /// The caller is neither the subscriber nor the merchant.
    NotParty = 30,
    /// Drop addresses are not turned on for this contract.
    DropsNotEnabled = 31,
    /// Nothing is waiting at that drop address.
    NothingToCollect = 32,
    /// The drop code is already set and cannot be changed.
    DropsAlreadyEnabled = 33,
    /// No guardian key is set.
    GuardianNotSet = 34,
    /// A guardian key is set, so this call needs its signature too.
    GuardianSignatureNeeded = 35,
    /// No recovery has been started.
    NoRecovery = 36,
    /// The recovery cannot be finished yet: its delay has not passed.
    RecoveryNotReady = 37,
    /// The key that came with a guardian signature is not the guardian key.
    WrongGuardianKey = 38,
}
