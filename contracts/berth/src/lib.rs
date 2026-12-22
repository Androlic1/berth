//! # Berth
//!
//! One contract that gives every user and every invoice its own deposit
//! address.
//!
//! Protocol 30 (CAP-84) lets a contract address carry a 64-bit id. The
//! result is a muxed contract address, a `W...` strkey. A plain token
//! `transfer` to that address moves the tokens to the contract and records
//! the id in the transfer event. The contract itself is not called, so it
//! cannot see the id. Berth closes that gap:
//!
//! * **Attested deposits.** Attesters watch the ledger and report each
//!   transfer event to the contract. When enough of them agree, the amount
//!   is credited to the account or invoice the id names. The contract never
//!   credits more than it actually holds, never credits the same event
//!   twice, and can hold a credit in a challenge window that the admin may
//!   veto.
//! * **Direct deposits.** A caller that knows about Berth can deposit
//!   through the contract and is credited in the same transaction, with no
//!   attester involved.
//! * **Accounts.** Pooled balances per id and token, with withdrawals,
//!   internal transfers and spending allowances.
//! * **Invoices.** A payment request with its own address, an amount, an
//!   optional expiry, and escrow for partial, late and excess payments.
#![no_std]

mod errors;
mod events;
mod storage;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, symbol_short, token, vec, xdr::ToXdr, Address, Bytes, BytesN,
    ContractExecutable, Env, MuxedAddress, String, Vec,
};

pub use errors::Error;
pub use events::*;
pub use types::*;

/// Why a balance was credited. Published in the `Credited` event.
mod source {
    pub const DIRECT: u32 = 0;
    pub const ATTESTED: u32 = 1;
    pub const TRANSFER: u32 = 2;
    pub const INVOICE: u32 = 3;
    pub const FEE: u32 = 4;
    pub const SPLIT: u32 = 5;
    pub const SUBSCRIPTION: u32 = 6;
    /// Collected from the drop of the account or invoice: proven by the
    /// balance itself, with no attester.
    pub const PROVEN: u32 = 8;
    pub const RETURNED: u32 = 7;
}

/// Who sent an amount, when that is known. An invoice that returns excess
/// payments returns them here.
enum Payer {
    Unknown,
    /// An address outside the contract.
    Wallet(Address),
    /// An account inside the contract.
    Account(u64),
}

impl Payer {
    fn of(address: &Option<Address>) -> Payer {
        match address {
            Some(address) => Payer::Wallet(address.clone()),
            None => Payer::Unknown,
        }
    }
}

#[contract]
pub struct Berth;

#[contractimpl]
impl Berth {
    /// Sets the admin, the attesters and the configuration. Runs once, at
    /// deployment.
    pub fn __constructor(
        env: Env,
        admin: Address,
        attesters: Vec<Address>,
        config: Config,
    ) -> Result<(), Error> {
        check_attesters(&attesters)?;
        check_config(&env, &config, attesters.len())?;
        storage::set_admin(&env, &admin);
        storage::set_attesters(&env, &attesters);
        storage::set_config(&env, &config);
        storage::set_since(&env, env.ledger().sequence());
        Ok(())
    }

    // ---- accounts ------------------------------------------------------

    /// Opens an account for `owner` and returns its id. The deposit address
    /// is this contract's address muxed with the id.
    ///
    /// With open registration the owner signs. Otherwise the admin signs
    /// and the owner does not have to.
    pub fn open_account(env: Env, owner: Address) -> Result<u64, Error> {
        live(&env)?;
        if storage::config(&env).open_registration {
            owner.require_auth();
        } else {
            storage::admin(&env).require_auth();
        }
        let id = storage::take_account_id(&env)?;
        storage::set_account(
            &env,
            id,
            &Account {
                owner: owner.clone(),
                created_ledger: env.ledger().sequence(),
                handovers: 0,
            },
        );
        AccountOpened { id, owner }.publish(&env);
        Ok(id)
    }

    /// Hands the account to a new owner. Signed by the current owner.
    pub fn set_owner(env: Env, id: u64, new_owner: Address) -> Result<(), Error> {
        live(&env)?;
        if id == HOUSE_ACCOUNT {
            return Err(Error::InvalidId);
        }
        let mut account = storage::account(&env, id).ok_or(Error::AccountNotFound)?;
        account.owner.require_auth();
        account.owner = new_owner.clone();
        // Everything the old owner allowed ends here, for good.
        account.handovers = account.handovers.saturating_add(1);
        storage::set_account(&env, id, &account);
        // A rule is the old owner's instruction about incoming money. It
        // must not keep sending the new owner's income somewhere else.
        if storage::rule(&env, id).is_some() {
            storage::remove_rule(&env, id);
            RuleCleared { id }.publish(&env);
        }
        OwnerChanged {
            id,
            owner: new_owner,
        }
        .publish(&env);
        Ok(())
    }

    // ---- deposits ------------------------------------------------------

    /// Moves `amount` of `token` from `from` into the contract and credits
    /// the account or invoice `to` in the same transaction. Returns the
    /// amount credited, which is what the contract actually received.
    pub fn deposit(
        env: Env,
        from: Address,
        to: u64,
        token: Address,
        amount: i128,
    ) -> Result<i128, Error> {
        live(&env)?;
        positive(amount)?;
        from.require_auth();
        check_target(&env, to, &token)?;
        let client = token::TokenClient::new(&env, &token);
        let this = env.current_contract_address();
        let before = client.balance(&this);
        client.transfer(&from, &this, &amount);
        let received = client.balance(&this) - before;
        positive(received)?;
        storage::set_liabilities(&env, &token, storage::liabilities(&env, &token) + received);
        Deposited {
            to,
            token: token.clone(),
            amount: received,
            from: from.clone(),
        }
        .publish(&env);
        credit(
            &env,
            to,
            &token,
            received,
            source::DIRECT,
            &Payer::Wallet(from),
        );
        Ok(received)
    }

    /// The drop address of an account or invoice: a contract address of
    /// its own, known before anything exists there. A plain transfer to it
    /// needs no attester. The token holds the money at that address until
    /// `collect` brings it in.
    pub fn drop_address(env: Env, id: u64) -> Address {
        env.deployer()
            .with_current_contract(drop_salt(&env, id))
            .deployed_address()
    }

    /// What is waiting at the drop address of `id` in `token`.
    pub fn collectable(env: Env, id: u64, token: Address) -> i128 {
        token::TokenClient::new(&env, &token).balance(&Self::drop_address(env.clone(), id))
    }

    /// Brings in what was sent to the drop address of `to` and credits it,
    /// exactly as much as arrived. Anyone may call it and nobody has to be
    /// trusted: the money can only go to this contract, and only for the
    /// id its address was derived from. Returns the amount credited.
    ///
    /// A drop address behaves like the W address of the same id with the
    /// attesters taken out. What the id names is decided when the money is
    /// collected. Money for an id that names nothing then, or in a token an
    /// invoice is not denominated in, is credited to the house account and
    /// published as `unmatched`, where the admin can send it on.
    ///
    /// The first collection for an id creates its drop, which the caller
    /// pays for.
    pub fn collect(env: Env, to: u64, token: Address) -> Result<i128, Error> {
        live(&env)?;
        let code = storage::drop_code(&env).ok_or(Error::DropsNotEnabled)?;
        let deployer = env.deployer().with_current_contract(drop_salt(&env, to));
        let drop = deployer.deployed_address();
        let client = token::TokenClient::new(&env, &token);
        if client.balance(&drop) <= 0 {
            return Err(Error::NothingToCollect);
        }
        let this = env.current_contract_address();
        if !storage::has_drop(&env, to) {
            deployer.deploy_contract(ContractExecutable::Wasm(code), (this.clone(),));
            storage::set_drop(&env, to);
        }
        let before = client.balance(&this);
        let _: i128 =
            env.invoke_contract(&drop, &symbol_short!("sweep"), vec![&env, token.to_val()]);
        let received = client.balance(&this) - before;
        positive(received)?;
        storage::set_liabilities(&env, &token, storage::liabilities(&env, &token) + received);
        Deposited {
            to,
            token: token.clone(),
            amount: received,
            from: drop,
        }
        .publish(&env);
        credit(&env, to, &token, received, source::PROVEN, &Payer::Unknown);
        Ok(received)
    }

    /// Reports a transfer event that paid this contract through a muxed
    /// address. Signed by an attester.
    ///
    /// The claim is credited once `threshold` distinct attesters have
    /// reported exactly the same claim, provided the contract holds enough
    /// of the token to back it. With a challenge window the credit waits
    /// as a pending receipt until `finalize`.
    ///
    /// Reporting a claim twice is harmless: the call returns the current
    /// state of the claim and changes nothing.
    pub fn attest(env: Env, attester: Address, claim: Claim) -> Result<AttestOutcome, Error> {
        live(&env)?;
        attester.require_auth();
        if !storage::attesters(&env).contains(&attester) {
            return Err(Error::NotAttester);
        }
        positive(claim.amount)?;
        if claim.event.ledger > env.ledger().sequence() {
            return Err(Error::EventFromFuture);
        }

        let claim_hash = hash_claim(&env, &claim);
        if let Some(receipt) = storage::receipt(&env, &claim.event) {
            if receipt.claim_hash != claim_hash {
                return Err(Error::ConflictingReceipt);
            }
            return Ok(match receipt.status {
                ReceiptStatus::Pending => AttestOutcome::Pending,
                ReceiptStatus::Credited => AttestOutcome::Credited,
            });
        }
        if storage::is_rejected(&env, &claim_hash) {
            return Err(Error::ClaimRejected);
        }

        let mut approvals = valid_approvals(&env, &claim_hash);
        if !approvals.contains(&attester) {
            approvals.push_back(attester.clone());
            Attested {
                claim_hash: claim_hash.clone(),
                attester,
                approvals: approvals.len(),
            }
            .publish(&env);
        }
        let config = storage::config(&env);
        if approvals.len() < config.threshold {
            storage::set_approvals(&env, &claim_hash, &approvals);
            return Ok(AttestOutcome::Recorded);
        }

        // The threshold is reached. The claim must be backed by tokens the
        // contract holds beyond what it already owes.
        let held =
            token::TokenClient::new(&env, &claim.token).balance(&env.current_contract_address());
        let owed = storage::liabilities(&env, &claim.token);
        match owed.checked_add(claim.amount) {
            Some(total) if total <= held => {}
            _ => return Err(Error::NotBacked),
        }
        storage::set_liabilities(&env, &claim.token, owed + claim.amount);
        storage::remove_approvals(&env, &claim_hash);

        let mut receipt = Receipt {
            claim_hash: claim_hash.clone(),
            token: claim.token.clone(),
            id: claim.id,
            amount: claim.amount,
            status: ReceiptStatus::Credited,
            ready_ledger: env.ledger().sequence(),
            payer: claim.from.clone(),
        };
        if config.maturity_ledgers == 0 {
            storage::set_receipt(&env, &claim.event, &receipt);
            ReceiptCredited {
                claim_hash,
                id: claim.id,
                token: claim.token.clone(),
                amount: claim.amount,
            }
            .publish(&env);
            credit(
                &env,
                claim.id,
                &claim.token,
                claim.amount,
                source::ATTESTED,
                &Payer::of(&claim.from),
            );
            Ok(AttestOutcome::Credited)
        } else {
            receipt.status = ReceiptStatus::Pending;
            receipt.ready_ledger = env
                .ledger()
                .sequence()
                .saturating_add(config.maturity_ledgers);
            storage::set_receipt(&env, &claim.event, &receipt);
            ReceiptPending {
                claim_hash,
                id: claim.id,
                token: claim.token,
                amount: claim.amount,
                ready_ledger: receipt.ready_ledger,
            }
            .publish(&env);
            Ok(AttestOutcome::Pending)
        }
    }

    /// Credits a pending receipt whose challenge window has passed. Anyone
    /// may call this.
    pub fn finalize(env: Env, event: EventRef) -> Result<(), Error> {
        live(&env)?;
        let mut receipt = storage::receipt(&env, &event).ok_or(Error::ReceiptNotFound)?;
        if receipt.status != ReceiptStatus::Pending {
            return Err(Error::ReceiptNotPending);
        }
        if env.ledger().sequence() < receipt.ready_ledger {
            return Err(Error::NotMature);
        }
        receipt.status = ReceiptStatus::Credited;
        storage::set_receipt(&env, &event, &receipt);
        ReceiptCredited {
            claim_hash: receipt.claim_hash.clone(),
            id: receipt.id,
            token: receipt.token.clone(),
            amount: receipt.amount,
        }
        .publish(&env);
        credit(
            &env,
            receipt.id,
            &receipt.token,
            receipt.amount,
            source::ATTESTED,
            &Payer::of(&receipt.payer),
        );
        Ok(())
    }

    /// Vetoes a pending receipt. Signed by the admin. The reserved amount
    /// is released and this exact claim is refused from now on, while a
    /// correct claim for the same event can still be attested. A veto made
    /// by mistake is undone with `reinstate`.
    pub fn reject(env: Env, event: EventRef) -> Result<(), Error> {
        storage::admin(&env).require_auth();
        let receipt = storage::receipt(&env, &event).ok_or(Error::ReceiptNotFound)?;
        if receipt.status != ReceiptStatus::Pending {
            return Err(Error::ReceiptNotPending);
        }
        storage::set_liabilities(
            &env,
            &receipt.token,
            storage::liabilities(&env, &receipt.token) - receipt.amount,
        );
        storage::remove_receipt(&env, &event);
        storage::set_rejected(&env, &receipt.claim_hash);
        ReceiptRejected {
            claim_hash: receipt.claim_hash,
            id: receipt.id,
            token: receipt.token,
            amount: receipt.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Lifts the rejection of a claim, so attesters can report it again.
    /// Signed by the admin. Nothing is credited by this call: the claim
    /// has to reach the threshold and pass the challenge window anew.
    pub fn reinstate(env: Env, claim_hash: BytesN<32>) -> Result<(), Error> {
        storage::admin(&env).require_auth();
        if !storage::is_rejected(&env, &claim_hash) {
            return Err(Error::ClaimNotRejected);
        }
        storage::clear_rejected(&env, &claim_hash);
        ClaimReinstated { claim_hash }.publish(&env);
        Ok(())
    }

    // ---- moving balances -----------------------------------------------

    /// Sends `amount` of `token` from account `id` to any address. Signed
    /// by the account owner. `to` may be a muxed address, for example an
    /// exchange deposit address or another Berth deposit address.
    pub fn withdraw(
        env: Env,
        id: u64,
        token: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<(), Error> {
        live(&env)?;
        positive(amount)?;
        owner_of(&env, id)?.require_auth();
        storage::sub_balance(&env, id, &token, amount)?;
        pay_out(&env, &token, &to, amount);
        Withdrawn {
            id,
            token,
            to: to.address(),
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Moves `amount` from account `from` to the account or invoice `to`
    /// inside the contract. Signed by the owner of `from`.
    pub fn transfer(
        env: Env,
        from: u64,
        to: u64,
        token: Address,
        amount: i128,
    ) -> Result<(), Error> {
        live(&env)?;
        positive(amount)?;
        owner_of(&env, from)?.require_auth();
        move_balance(&env, from, to, &token, amount)
    }

    /// Lets `spender` move up to `amount` of `token` out of account `id`
    /// with `transfer_from`, until `expiration_ledger`. Signed by the
    /// account owner. Replaces any earlier allowance; an amount of 0
    /// revokes it.
    pub fn approve(
        env: Env,
        id: u64,
        spender: Address,
        token: Address,
        amount: i128,
        expiration_ledger: u32,
    ) -> Result<(), Error> {
        live(&env)?;
        if amount < 0 {
            return Err(Error::InvalidAmount);
        }
        let owner = owner_of(&env, id)?;
        owner.require_auth();
        storage::set_allowance(
            &env,
            id,
            &spender,
            &token,
            &Allowance {
                owner,
                handovers: handovers_of(&env, id),
                amount,
                expiration_ledger,
            },
        );
        Approved {
            id,
            spender,
            token,
            amount,
            expiration_ledger,
        }
        .publish(&env);
        Ok(())
    }

    /// Moves `amount` from account `from` to the account or invoice `to`
    /// using an allowance. Signed by the spender. The destination is the
    /// spender's choice, so an allowance is a right to take up to that
    /// amount: give one only to an address you would let withdraw it. An
    /// allowance stops working when the account changes owner.
    pub fn transfer_from(
        env: Env,
        spender: Address,
        from: u64,
        to: u64,
        token: Address,
        amount: i128,
    ) -> Result<(), Error> {
        live(&env)?;
        positive(amount)?;
        spender.require_auth();
        let mut allowance =
            storage::allowance(&env, from, &spender, &token).ok_or(Error::AllowanceExceeded)?;
        if allowance.owner != owner_of(&env, from)?
            || allowance.handovers != handovers_of(&env, from)
            || allowance.expiration_ledger < env.ledger().sequence()
            || allowance.amount < amount
        {
            return Err(Error::AllowanceExceeded);
        }
        allowance.amount -= amount;
        storage::set_allowance(&env, from, &spender, &token, &allowance);
        move_balance(&env, from, to, &token, amount)
    }

    // ---- invoices ------------------------------------------------------

    /// Creates an invoice paid to account `merchant` and returns its id.
    /// Signed by the merchant's owner. The invoice's deposit address is
    /// this contract's address muxed with the returned id. `expires_at` is
    /// a Unix time, or 0 for an invoice that never expires.
    ///
    /// With `refund_excess` the invoice keeps nothing it did not ask for:
    /// the part of a payment above the amount due, and any payment that
    /// arrives once the invoice is paid, cancelled or expired, goes back
    /// to its sender in the same transaction that credits it. Use it only
    /// where senders can receive a plain transfer; a payment sent from an
    /// exchange would return to the exchange, not to its customer.
    pub fn create_invoice(
        env: Env,
        merchant: u64,
        token: Address,
        amount: i128,
        expires_at: u64,
        memo: String,
        refund_excess: bool,
    ) -> Result<u64, Error> {
        live(&env)?;
        positive(amount)?;
        owner_of(&env, merchant)?.require_auth();
        let now = env.ledger().timestamp();
        if expires_at != 0 && expires_at <= now {
            return Err(Error::InvalidExpiry);
        }
        let number = storage::take_invoice_number(&env, merchant)?;
        let id = INVOICE_FLAG | (merchant << INVOICE_NUMBER_BITS) | number;
        storage::set_invoice(
            &env,
            id,
            &Invoice {
                merchant,
                token: token.clone(),
                amount,
                received: 0,
                escrow: 0,
                status: InvoiceStatus::Open,
                created_at: now,
                expires_at,
                memo,
                refund_excess,
            },
        );
        InvoiceCreated {
            invoice: id,
            merchant,
            token,
            amount,
            expires_at,
        }
        .publish(&env);
        Ok(id)
    }

    /// Closes an open invoice. Signed by the merchant's owner. Whatever
    /// was paid so far stays in escrow and can be refunded or swept.
    pub fn cancel_invoice(env: Env, invoice: u64) -> Result<(), Error> {
        live(&env)?;
        let mut inv = load_invoice(&env, invoice)?;
        owner_of(&env, inv.merchant)?.require_auth();
        if inv.status != InvoiceStatus::Open {
            return Err(Error::InvoiceClosed);
        }
        inv.status = InvoiceStatus::Cancelled;
        storage::set_invoice(&env, invoice, &inv);
        InvoiceClosed {
            invoice,
            status: InvoiceStatus::Cancelled as u32,
        }
        .publish(&env);
        Ok(())
    }

    /// Sends `amount` from the escrow of a closed invoice to any address,
    /// typically back to the payer. Signed by the merchant's owner.
    pub fn refund_invoice(
        env: Env,
        invoice: u64,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<(), Error> {
        live(&env)?;
        positive(amount)?;
        let mut inv = load_invoice(&env, invoice)?;
        owner_of(&env, inv.merchant)?.require_auth();
        if inv.status == InvoiceStatus::Open {
            return Err(Error::InvoiceOpen);
        }
        if inv.escrow < amount {
            return Err(Error::InsufficientEscrow);
        }
        inv.escrow -= amount;
        storage::set_invoice(&env, invoice, &inv);
        pay_out(&env, &inv.token, &to, amount);
        InvoiceRefunded {
            invoice,
            to: to.address(),
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Moves the whole escrow of a closed invoice to the merchant's
    /// balance, minus the fee. Signed by the merchant's owner. This is how
    /// a merchant accepts a late payment or keeps an overpayment.
    pub fn sweep_invoice(env: Env, invoice: u64) -> Result<i128, Error> {
        live(&env)?;
        let mut inv = load_invoice(&env, invoice)?;
        owner_of(&env, inv.merchant)?.require_auth();
        if inv.status == InvoiceStatus::Open {
            return Err(Error::InvoiceOpen);
        }
        let amount = inv.escrow;
        positive(amount).map_err(|_| Error::InsufficientEscrow)?;
        inv.escrow = 0;
        storage::set_invoice(&env, invoice, &inv);
        let fee = settle(&env, inv.merchant, &inv.token, amount, source::INVOICE);
        InvoiceSwept {
            invoice,
            amount,
            fee,
        }
        .publish(&env);
        Ok(amount - fee)
    }

    // ---- rules ---------------------------------------------------------

    /// Tells account `id` what to do with money the moment it comes in:
    /// pay shares of it to other accounts, send the rest to an address
    /// outside the contract, or both. Signed by the account owner.
    /// Replaces any earlier rule.
    ///
    /// A rule acts on income: deposits to the account's address, invoice
    /// proceeds and subscription charges. It does not act on transfers
    /// between accounts or on shares received from another account's rule.
    /// If the token refuses the outgoing transfer, the money stays in the
    /// account and the deposit is still credited.
    pub fn set_rule(env: Env, id: u64, rule: Rule) -> Result<(), Error> {
        live(&env)?;
        if id == HOUSE_ACCOUNT {
            return Err(Error::InvalidId);
        }
        owner_of(&env, id)?.require_auth();
        check_rule(&env, id, &rule)?;
        storage::set_rule(&env, id, &rule);
        RuleSet {
            id,
            shares: rule.shares.len(),
            forward: rule.forward,
        }
        .publish(&env);
        Ok(())
    }

    /// Removes the account's rule. Signed by the account owner.
    pub fn clear_rule(env: Env, id: u64) -> Result<(), Error> {
        live(&env)?;
        owner_of(&env, id)?.require_auth();
        if storage::rule(&env, id).is_some() {
            storage::remove_rule(&env, id);
            RuleCleared { id }.publish(&env);
        }
        Ok(())
    }

    // ---- subscriptions -------------------------------------------------

    /// Lets the owner of account `terms.merchant` take up to `terms.limit`
    /// of `terms.token` from account `payer` in every `terms.period`
    /// seconds, without a new signature each time. Signed by the payer's
    /// owner, who sets every bound: the amount per period, `max_total` for
    /// everything ever charged (0 for no such cap) and `expires_at` as a
    /// Unix time (0 for none). Returns the subscription's number within
    /// the paying account.
    ///
    /// The first period starts now. What is not charged in a period does
    /// not carry over to the next.
    pub fn subscribe(env: Env, payer: u64, terms: Terms) -> Result<u32, Error> {
        live(&env)?;
        positive(terms.limit)?;
        let owner = owner_of(&env, payer)?;
        owner.require_auth();
        if terms.merchant == payer {
            return Err(Error::InvalidId);
        }
        owner_of(&env, terms.merchant)?;
        let now = env.ledger().timestamp();
        if terms.max_total < 0 || terms.period == 0 {
            return Err(Error::InvalidAmount);
        }
        if terms.expires_at != 0 && terms.expires_at <= now {
            return Err(Error::InvalidExpiry);
        }
        let number = storage::take_subscription_number(&env, payer)?;
        storage::set_subscription(
            &env,
            payer,
            number,
            &Subscription {
                merchant: terms.merchant,
                token: terms.token.clone(),
                limit: terms.limit,
                period: terms.period,
                max_total: terms.max_total,
                expires_at: terms.expires_at,
                period_start: now,
                charged_in_period: 0,
                charged_total: 0,
                owner,
                handovers: handovers_of(&env, payer),
                active: true,
            },
        );
        Subscribed {
            payer,
            number,
            merchant: terms.merchant,
            token: terms.token,
            limit: terms.limit,
            period: terms.period,
            max_total: terms.max_total,
            expires_at: terms.expires_at,
        }
        .publish(&env);
        Ok(number)
    }

    /// Takes `amount` under a subscription and credits it to the merchant
    /// as income. Signed by the merchant's owner. Fails without changing
    /// anything when the amount is above what the subscriber allowed for
    /// this period or in total, or above the payer's balance.
    pub fn charge(env: Env, payer: u64, number: u32, amount: i128) -> Result<(), Error> {
        live(&env)?;
        positive(amount)?;
        let mut sub =
            storage::subscription(&env, payer, number).ok_or(Error::SubscriptionNotFound)?;
        owner_of(&env, sub.merchant)?.require_auth();
        let now = env.ledger().timestamp();
        if !sub.active
            || sub.owner != owner_of(&env, payer)?
            || sub.handovers != handovers_of(&env, payer)
            || (sub.expires_at != 0 && now > sub.expires_at)
        {
            return Err(Error::SubscriptionEnded);
        }
        roll_period(&mut sub, now);
        let in_period = sub
            .charged_in_period
            .checked_add(amount)
            .ok_or(Error::LimitExceeded)?;
        let total = sub
            .charged_total
            .checked_add(amount)
            .ok_or(Error::LimitExceeded)?;
        if in_period > sub.limit || (sub.max_total != 0 && total > sub.max_total) {
            return Err(Error::LimitExceeded);
        }
        storage::sub_balance(&env, payer, &sub.token, amount)?;
        sub.charged_in_period = in_period;
        sub.charged_total = total;
        storage::set_subscription(&env, payer, number, &sub);
        SubscriptionCharged {
            payer,
            number,
            merchant: sub.merchant,
            amount,
        }
        .publish(&env);
        // The same fee as on a settled invoice, so billing through a
        // subscription is not a way around it.
        settle(&env, sub.merchant, &sub.token, amount, source::SUBSCRIPTION);
        Ok(())
    }

    /// Ends a subscription for good. Signed by `caller`, who must be the
    /// owner of the paying account or of the merchant account.
    pub fn cancel_subscription(
        env: Env,
        caller: Address,
        payer: u64,
        number: u32,
    ) -> Result<(), Error> {
        caller.require_auth();
        let mut sub =
            storage::subscription(&env, payer, number).ok_or(Error::SubscriptionNotFound)?;
        let is_payer = matches!(owner_of(&env, payer), Ok(owner) if owner == caller);
        let is_merchant = matches!(owner_of(&env, sub.merchant), Ok(owner) if owner == caller);
        if !is_payer && !is_merchant {
            return Err(Error::NotParty);
        }
        if sub.active {
            sub.active = false;
            storage::set_subscription(&env, payer, number, &sub);
            SubscriptionCancelled { payer, number }.publish(&env);
        }
        Ok(())
    }

    // ---- administration ------------------------------------------------

    /// Replaces the configuration. Signed by the admin.
    pub fn set_config(env: Env, config: Config) -> Result<(), Error> {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        check_config(&env, &config, storage::attesters(&env).len())?;
        storage::set_config(&env, &config);
        ConfigChanged {
            threshold: config.threshold,
            maturity_ledgers: config.maturity_ledgers,
            open_registration: config.open_registration,
            fee_bps: config.fee_bps,
            fee_account: config.fee_account,
        }
        .publish(&env);
        Ok(())
    }

    /// Replaces the attester list and the threshold together, so the two
    /// can never disagree. Signed by the admin.
    pub fn set_attesters(env: Env, attesters: Vec<Address>, threshold: u32) -> Result<(), Error> {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        check_attesters(&attesters)?;
        let mut config = storage::config(&env);
        config.threshold = threshold;
        check_config(&env, &config, attesters.len())?;
        storage::set_attesters(&env, &attesters);
        storage::set_config(&env, &config);
        AttestersChanged {
            count: attesters.len(),
        }
        .publish(&env);
        Ok(())
    }

    /// Turns drop addresses on by naming the code every drop runs: the
    /// hash of the uploaded `berth-drop` contract. Signed by the admin.
    /// It can be set once; drops already paid into must keep working.
    pub fn set_drop_code(env: Env, wasm_hash: BytesN<32>) -> Result<(), Error> {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        if storage::drop_code(&env).is_some() {
            return Err(Error::DropsAlreadyEnabled);
        }
        storage::set_drop_code(&env, &wasm_hash);
        DropCodeSet { wasm_hash }.publish(&env);
        Ok(())
    }

    /// The code hash drops run, if drop addresses are on.
    pub fn drop_code(env: Env) -> Option<BytesN<32>> {
        storage::drop_code(&env)
    }

    /// Stops or resumes everything except administration. Signed by the
    /// admin.
    pub fn set_paused(env: Env, paused: bool) {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        storage::set_paused(&env, paused);
        PausedChanged { paused }.publish(&env);
    }

    /// Names the next admin. Signed by the admin. Nothing changes until
    /// the named address calls `accept_admin`.
    pub fn propose_admin(env: Env, new_admin: Address) {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        storage::set_pending_admin(&env, Some(&new_admin));
        AdminProposed { new_admin }.publish(&env);
    }

    /// Completes an admin handover. Signed by the proposed admin.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        storage::bump_instance(&env);
        let pending = storage::pending_admin(&env).ok_or(Error::NoPendingAdmin)?;
        pending.require_auth();
        storage::set_admin(&env, &pending);
        storage::set_pending_admin(&env, None);
        AdminChanged { admin: pending }.publish(&env);
        Ok(())
    }

    /// Replaces the contract code. Signed by the admin, and by the guardian
    /// key as well when one is set: the code holds everyone's money, so a
    /// stolen admin key alone must not be able to replace it.
    pub fn upgrade(
        env: Env,
        wasm_hash: BytesN<32>,
        proof: Option<GuardianProof>,
    ) -> Result<(), Error> {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        if let Some(guardian) = storage::guardian(&env) {
            let payload = Bytes::from_array(&env, &wasm_hash.to_array());
            guardian_signed(&env, &guardian, guardian_action::UPGRADE, &payload, proof)?;
        }
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash.clone()));
        Upgraded { wasm_hash }.publish(&env);
        Ok(())
    }

    // ---- guardian key --------------------------------------------------

    /// Sets, replaces or removes the guardian key: an ML-DSA-65 key that
    /// has to sign beside the admin for the code to be replaced, and that
    /// can move the admin role after `delay_ledgers`. The key is named by
    /// its SHA-256, which is all the contract keeps of it. Signed by the
    /// admin. When a key is already set, the change needs that key's
    /// signature as well, so the admin key alone cannot take the guard
    /// away. Any recovery under way ends.
    pub fn set_guardian(
        env: Env,
        key_hash: Option<BytesN<32>>,
        delay_ledgers: u32,
        proof: Option<GuardianProof>,
    ) -> Result<(), Error> {
        storage::bump_instance(&env);
        storage::admin(&env).require_auth();
        if delay_ledgers > MAX_RECOVERY_DELAY {
            return Err(Error::InvalidConfig);
        }
        // All zeros is how "no key" is written in the message and the event,
        // so it cannot also be the hash of a key.
        let none = BytesN::from_array(&env, &[0; 32]);
        if key_hash.as_ref() == Some(&none) {
            return Err(Error::InvalidConfig);
        }
        let named = key_hash.clone().unwrap_or(none);
        if let Some(current) = storage::guardian(&env) {
            let mut payload = Bytes::from_array(&env, &named.to_array());
            payload.extend_from_array(&delay_ledgers.to_be_bytes());
            guardian_signed(
                &env,
                &current,
                guardian_action::SET_GUARDIAN,
                &payload,
                proof,
            )?;
        }
        match key_hash {
            Some(key_hash) => storage::set_guardian(
                &env,
                Some(&Guardian {
                    key_hash,
                    delay_ledgers,
                }),
            ),
            None => storage::set_guardian(&env, None),
        }
        storage::set_recovery(&env, None);
        GuardianChanged {
            key_hash: named,
            delay_ledgers,
        }
        .publish(&env);
        Ok(())
    }

    /// Starts moving the admin role to `new_admin`, on the word of the
    /// guardian key alone. Anyone may send it: the signature is what
    /// counts. The move can be finished once the guardian's delay has
    /// passed, and returns the first ledger in which it can. A recovery
    /// already under way is replaced.
    ///
    /// The admin cannot cancel it. An owner who holds both keys ends it by
    /// replacing the guardian key, which needs both.
    pub fn start_recovery(
        env: Env,
        new_admin: Address,
        proof: GuardianProof,
    ) -> Result<u32, Error> {
        storage::bump_instance(&env);
        let guardian = storage::guardian(&env).ok_or(Error::GuardianNotSet)?;
        // The contract cannot sign for itself, so as its own admin it would
        // have none.
        if new_admin == env.current_contract_address() {
            return Err(Error::InvalidConfig);
        }
        let payload = new_admin.clone().to_xdr(&env);
        guardian_signed(
            &env,
            &guardian,
            guardian_action::RECOVER,
            &payload,
            Some(proof),
        )?;
        let ready_ledger = env
            .ledger()
            .sequence()
            .saturating_add(guardian.delay_ledgers);
        storage::set_recovery(
            &env,
            Some(&Recovery {
                new_admin: new_admin.clone(),
                ready_ledger,
            }),
        );
        RecoveryStarted {
            new_admin,
            ready_ledger,
        }
        .publish(&env);
        Ok(ready_ledger)
    }

    /// Completes a recovery whose delay has passed. Anyone may send it.
    pub fn finish_recovery(env: Env) -> Result<(), Error> {
        storage::bump_instance(&env);
        let recovery = storage::recovery(&env).ok_or(Error::NoRecovery)?;
        if env.ledger().sequence() < recovery.ready_ledger {
            return Err(Error::RecoveryNotReady);
        }
        storage::set_admin(&env, &recovery.new_admin);
        storage::set_pending_admin(&env, None);
        storage::set_recovery(&env, None);
        AdminChanged {
            admin: recovery.new_admin,
        }
        .publish(&env);
        Ok(())
    }

    // ---- views ---------------------------------------------------------

    /// The ledger this contract was deployed in. Nothing about it happened
    /// earlier, so a reader of its history starts here.
    pub fn since(env: Env) -> u32 {
        storage::since(&env)
    }

    pub fn admin(env: Env) -> Address {
        storage::bump_instance(&env);
        storage::admin(&env)
    }

    /// The guardian key, by its hash, with its delay and the number its next
    /// message has to carry. None when no key is set.
    pub fn guardian(env: Env) -> Option<GuardianInfo> {
        storage::guardian(&env).map(|guardian| GuardianInfo {
            key_hash: guardian.key_hash,
            delay_ledgers: guardian.delay_ledgers,
            nonce: storage::guardian_nonce(&env),
        })
    }

    /// The recovery under way, if any.
    pub fn recovery(env: Env) -> Option<Recovery> {
        storage::recovery(&env)
    }

    /// The exact bytes the guardian key signs for an action now, with the
    /// context `berth`. A signer builds the same bytes itself; this is here
    /// so that it can check them.
    pub fn guardian_message(env: Env, action: u32, payload: Bytes) -> Bytes {
        guardian_message(&env, action as u8, storage::guardian_nonce(&env), &payload)
    }

    pub fn pending_admin(env: Env) -> Option<Address> {
        storage::pending_admin(&env)
    }

    pub fn config(env: Env) -> Config {
        storage::config(&env)
    }

    pub fn attesters(env: Env) -> Vec<Address> {
        storage::attesters(&env)
    }

    pub fn paused(env: Env) -> bool {
        storage::paused(&env)
    }

    pub fn account(env: Env, id: u64) -> Option<Account> {
        storage::account(&env, id)
    }

    /// Number of accounts opened so far.
    pub fn account_count(env: Env) -> u64 {
        storage::next_account_id(&env) - 1
    }

    /// Number of invoices the account has created. Its invoices are
    /// numbered from 1 to this, and `invoice_id` gives their ids.
    pub fn invoice_count(env: Env, account: u64) -> u64 {
        storage::invoice_count(&env, account)
    }

    /// The id of an account's invoice by its number, whether or not it
    /// exists yet.
    pub fn invoice_id(_env: Env, account: u64, number: u64) -> Result<u64, Error> {
        if account > MAX_ACCOUNT_ID || number == 0 || number > MAX_INVOICE_NUMBER {
            return Err(Error::InvalidId);
        }
        Ok(INVOICE_FLAG | (account << INVOICE_NUMBER_BITS) | number)
    }

    pub fn balance(env: Env, id: u64, token: Address) -> i128 {
        storage::balance(&env, id, &token)
    }

    pub fn allowance(env: Env, id: u64, spender: Address, token: Address) -> i128 {
        match storage::allowance(&env, id, &spender, &token) {
            Some(a) if a.expiration_ledger >= env.ledger().sequence() => a.amount,
            _ => 0,
        }
    }

    /// The account's rule for incoming money, if it has one.
    pub fn rule(env: Env, id: u64) -> Option<Rule> {
        storage::rule(&env, id)
    }

    /// Number of subscriptions the account has agreed to, numbered from 1.
    pub fn subscription_count(env: Env, payer: u64) -> u32 {
        storage::subscription_count(&env, payer)
    }

    pub fn subscription(env: Env, payer: u64, number: u32) -> Option<Subscription> {
        storage::subscription(&env, payer, number)
    }

    /// How much the merchant could charge under the subscription right
    /// now: what the subscriber's limits leave, capped by the payer's
    /// balance. 0 when the subscription has ended.
    pub fn chargeable(env: Env, payer: u64, number: u32) -> i128 {
        match storage::subscription(&env, payer, number) {
            Some(sub) => {
                chargeable_now(&env, payer, &sub).min(storage::balance(&env, payer, &sub.token))
            }
            None => 0,
        }
    }

    /// The invoice as stored, except that an open invoice past its expiry
    /// is reported as expired.
    pub fn invoice(env: Env, invoice: u64) -> Option<Invoice> {
        let mut inv = storage::invoice(&env, invoice)?;
        if is_overdue(&env, &inv) {
            inv.status = InvoiceStatus::Expired;
        }
        Some(inv)
    }

    pub fn receipt(env: Env, event: EventRef) -> Option<Receipt> {
        storage::receipt(&env, &event)
    }

    /// Attesters that have reported this claim so far. Empty once the
    /// claim has a receipt.
    pub fn approvals(env: Env, claim: Claim) -> Vec<Address> {
        valid_approvals(&env, &hash_claim(&env, &claim))
    }

    /// Whether the admin rejected the claim with this hash.
    pub fn is_rejected(env: Env, claim_hash: BytesN<32>) -> bool {
        storage::is_rejected(&env, &claim_hash)
    }

    /// The hash that identifies a claim in events and receipts.
    pub fn claim_hash(env: Env, claim: Claim) -> BytesN<32> {
        hash_claim(&env, &claim)
    }

    /// Everything the contract owes in `token`.
    pub fn liabilities(env: Env, token: Address) -> i128 {
        storage::liabilities(&env, &token)
    }

    /// Tokens the contract holds beyond what it owes: deposits that are
    /// not attested yet, or tokens sent without an id.
    pub fn surplus(env: Env, token: Address) -> i128 {
        token::TokenClient::new(&env, &token).balance(&env.current_contract_address())
            - storage::liabilities(&env, &token)
    }
}

// ---- helpers -----------------------------------------------------------

/// The salt a drop is created with: the id, big endian, in the last eight
/// bytes. With this contract's address it fixes the drop's address.
fn drop_salt(env: &Env, id: u64) -> BytesN<32> {
    let mut salt = [0u8; 32];
    salt[24..].copy_from_slice(&id.to_be_bytes());
    BytesN::from_array(env, &salt)
}

fn live(env: &Env) -> Result<(), Error> {
    storage::bump_instance(env);
    if storage::paused(env) {
        return Err(Error::Paused);
    }
    Ok(())
}

fn positive(amount: i128) -> Result<(), Error> {
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    Ok(())
}

/// The approvals a claim has from addresses that are attesters now.
/// Approvals of attesters that were removed since no longer count.
fn valid_approvals(env: &Env, claim_hash: &BytesN<32>) -> Vec<Address> {
    let current = storage::attesters(env);
    let mut approvals = Vec::new(env);
    for approval in storage::approvals(env, claim_hash).iter() {
        if current.contains(&approval) {
            approvals.push_back(approval);
        }
    }
    approvals
}

fn check_attesters(attesters: &Vec<Address>) -> Result<(), Error> {
    if attesters.len() > MAX_ATTESTERS {
        return Err(Error::InvalidConfig);
    }
    for i in 0..attesters.len() {
        for j in (i + 1)..attesters.len() {
            if attesters.get_unchecked(i) == attesters.get_unchecked(j) {
                return Err(Error::InvalidConfig);
            }
        }
    }
    Ok(())
}

fn check_config(env: &Env, config: &Config, attester_count: u32) -> Result<(), Error> {
    if config.threshold == 0 || config.threshold > attester_count {
        return Err(Error::InvalidConfig);
    }
    if config.fee_bps > MAX_FEE_BPS || config.maturity_ledgers > MAX_MATURITY_LEDGERS {
        return Err(Error::InvalidConfig);
    }
    if config.fee_account != HOUSE_ACCOUNT
        && (config.fee_account & INVOICE_FLAG != 0
            || storage::account(env, config.fee_account).is_none())
    {
        return Err(Error::InvalidConfig);
    }
    Ok(())
}

fn hash_claim(env: &Env, claim: &Claim) -> BytesN<32> {
    env.crypto().sha256(&claim.clone().to_xdr(env)).into()
}

/// The address that controls an account. The house account is controlled
/// by the admin.
fn owner_of(env: &Env, id: u64) -> Result<Address, Error> {
    if id == HOUSE_ACCOUNT {
        return Ok(storage::admin(env));
    }
    if id & INVOICE_FLAG != 0 {
        return Err(Error::InvalidId);
    }
    Ok(storage::account(env, id)
        .ok_or(Error::AccountNotFound)?
        .owner)
}

/// How many times an account has changed owner. The house account belongs
/// to the admin and is not handed over this way.
fn handovers_of(env: &Env, id: u64) -> u32 {
    storage::account(env, id).map_or(0, |account| account.handovers)
}

fn load_invoice(env: &Env, invoice: u64) -> Result<Invoice, Error> {
    if invoice & INVOICE_FLAG == 0 {
        return Err(Error::InvalidId);
    }
    let mut inv = storage::invoice(env, invoice).ok_or(Error::InvoiceNotFound)?;
    if is_overdue(env, &inv) {
        // Stored at once, so the event is published exactly once.
        inv.status = InvoiceStatus::Expired;
        storage::set_invoice(env, invoice, &inv);
        InvoiceClosed {
            invoice,
            status: InvoiceStatus::Expired as u32,
        }
        .publish(env);
    }
    Ok(inv)
}

fn is_overdue(env: &Env, inv: &Invoice) -> bool {
    inv.status == InvoiceStatus::Open
        && inv.expires_at != 0
        && env.ledger().timestamp() > inv.expires_at
}

/// Sends tokens out of the contract and lowers the liabilities to match.
fn pay_out(env: &Env, token: &Address, to: &MuxedAddress, amount: i128) {
    storage::set_liabilities(env, token, storage::liabilities(env, token) - amount);
    token::TokenClient::new(env, token).transfer(&env.current_contract_address(), to, &amount);
}

fn move_balance(env: &Env, from: u64, to: u64, token: &Address, amount: i128) -> Result<(), Error> {
    check_target(env, to, token)?;
    storage::sub_balance(env, from, token, amount)?;
    Transferred {
        from,
        to,
        token: token.clone(),
        amount,
    }
    .publish(env);
    credit(
        env,
        to,
        token,
        amount,
        source::TRANSFER,
        &Payer::Account(from),
    );
    Ok(())
}

/// Checks that `to` names an existing account, or an invoice in `token`.
/// Calls that go through the contract are refused when the target is
/// wrong. Attested deposits cannot be refused, the tokens have already
/// arrived, so `credit` sends those to the house account instead.
fn check_target(env: &Env, to: u64, token: &Address) -> Result<(), Error> {
    if to & INVOICE_FLAG != 0 {
        let inv = storage::invoice(env, to).ok_or(Error::InvoiceNotFound)?;
        if inv.token != *token {
            return Err(Error::WrongToken);
        }
    } else if to != HOUSE_ACCOUNT && storage::account(env, to).is_none() {
        return Err(Error::AccountNotFound);
    }
    Ok(())
}

/// Books an amount that the liabilities already include to whatever `id`
/// names: an invoice, an account, or the house account when the id matches
/// nothing. A deposit is never lost because of an unknown id.
fn credit(env: &Env, id: u64, token: &Address, amount: i128, src: u32, payer: &Payer) {
    if id & INVOICE_FLAG != 0 {
        if let Ok(inv) = load_invoice(env, id) {
            if inv.token == *token {
                pay_invoice(env, id, inv, amount, payer);
                return;
            }
        }
    } else if id == HOUSE_ACCOUNT || storage::account(env, id).is_some() {
        storage::add_balance(env, id, token, amount);
        Credited {
            id,
            token: token.clone(),
            amount,
            source: src,
        }
        .publish(env);
        // Money that came from outside is income. Money the owner moved
        // between accounts is not, or a rule would act on it twice.
        if src == source::DIRECT || src == source::ATTESTED || src == source::PROVEN {
            apply_rule(env, id, token, amount);
        }
        return;
    }
    storage::add_balance(env, HOUSE_ACCOUNT, token, amount);
    Unmatched {
        id,
        token: token.clone(),
        amount,
    }
    .publish(env);
}

fn pay_invoice(env: &Env, id: u64, mut inv: Invoice, amount: i128, payer: &Payer) {
    let was_open = inv.status == InvoiceStatus::Open;
    inv.received += amount;
    inv.escrow += amount;
    InvoicePayment {
        invoice: id,
        amount,
        received: inv.received,
    }
    .publish(env);
    let mut settled = false;
    if was_open && inv.escrow >= inv.amount {
        inv.escrow -= inv.amount;
        inv.status = InvoiceStatus::Paid;
        settled = true;
    }
    // What this payment brought that the invoice did not ask for. While an
    // invoice is open its escrow is below the amount due, so whatever is
    // left after settling came from this payment.
    let excess = if !was_open {
        amount
    } else if settled {
        inv.escrow
    } else {
        0
    };
    if inv.refund_excess && excess > 0 && give_back(env, payer, &inv.token, excess) {
        inv.escrow -= excess;
        inv.received -= excess;
        InvoiceReturned {
            invoice: id,
            amount: excess,
        }
        .publish(env);
    }
    storage::set_invoice(env, id, &inv);
    if settled {
        let fee = settle(env, inv.merchant, &inv.token, inv.amount, source::INVOICE);
        InvoicePaid {
            invoice: id,
            merchant: inv.merchant,
            amount: inv.amount,
            fee,
        }
        .publish(env);
    }
}

/// Returns `amount` to whoever sent it. False when the sender is unknown
/// or cannot be paid; the amount then stays where it is.
fn give_back(env: &Env, payer: &Payer, token: &Address, amount: i128) -> bool {
    match payer {
        Payer::Unknown => false,
        Payer::Wallet(address) => try_pay_out(env, token, address, amount),
        Payer::Account(account) => {
            storage::add_balance(env, *account, token, amount);
            Credited {
                id: *account,
                token: token.clone(),
                amount,
                source: source::RETURNED,
            }
            .publish(env);
            true
        }
    }
}

/// Sends tokens out of the contract if the token allows it, and lowers the
/// liabilities to match. Unlike `pay_out` a refusal by the token is not an
/// error: it returns false and nothing has changed. That matters where the
/// transfer is a side effect of crediting a deposit, which must not fail
/// because, say, the destination has no trustline.
fn try_pay_out(env: &Env, token: &Address, to: &Address, amount: i128) -> bool {
    let this = env.current_contract_address();
    // Paying itself would lower what the contract owes without moving
    // anything, leaving tokens that belong to nobody.
    if *to == this {
        return false;
    }
    let sent = token::TokenClient::new(env, token).try_transfer(&this, to, &amount);
    // The outer result says whether the call went through. A token whose
    // `transfer` returns a value has still moved the money.
    if sent.is_err() {
        return false;
    }
    storage::set_liabilities(env, token, storage::liabilities(env, token) - amount);
    true
}

/// `bps` basis points of `amount`, rounded down.
fn portion(amount: i128, bps: u32) -> i128 {
    match amount.checked_mul(bps as i128) {
        Some(product) => product / 10_000,
        None => amount / 10_000 * bps as i128,
    }
}

/// Acts on an account's rule for an amount that has just been added to its
/// balance: pays the shares, then forwards what is left.
///
/// Shares are plain balance moves and never act on the receiving account's
/// own rule, so rules cannot chain or loop.
fn apply_rule(env: &Env, id: u64, token: &Address, amount: i128) {
    let Some(rule) = storage::rule(env, id) else {
        return;
    };
    let mut left = amount;
    for share in rule.shares.iter() {
        let part = portion(amount, share.bps);
        if part == 0 || storage::sub_balance(env, id, token, part).is_err() {
            continue;
        }
        storage::add_balance(env, share.to, token, part);
        left -= part;
        Credited {
            id: share.to,
            token: token.clone(),
            amount: part,
            source: source::SPLIT,
        }
        .publish(env);
    }
    if let Some(to) = rule.forward {
        if left == 0 {
            return;
        }
        if try_pay_out(env, token, &to, left) && storage::sub_balance(env, id, token, left).is_ok()
        {
            Forwarded {
                id,
                token: token.clone(),
                to,
                amount: left,
            }
            .publish(env);
        } else {
            ForwardFailed {
                id,
                token: token.clone(),
                to,
                amount: left,
            }
            .publish(env);
        }
    }
}

fn check_rule(env: &Env, id: u64, rule: &Rule) -> Result<(), Error> {
    if rule.shares.len() > MAX_SHARES || (rule.shares.is_empty() && rule.forward.is_none()) {
        return Err(Error::InvalidRule);
    }
    let mut total: u32 = 0;
    for i in 0..rule.shares.len() {
        let share = rule.shares.get_unchecked(i);
        if share.bps == 0 || share.bps > 10_000 || share.to == id || share.to & INVOICE_FLAG != 0 {
            return Err(Error::InvalidRule);
        }
        if share.to != HOUSE_ACCOUNT && storage::account(env, share.to).is_none() {
            return Err(Error::AccountNotFound);
        }
        for j in (i + 1)..rule.shares.len() {
            if rule.shares.get_unchecked(j).to == share.to {
                return Err(Error::InvalidRule);
            }
        }
        total += share.bps;
    }
    if total > 10_000 {
        return Err(Error::InvalidRule);
    }
    if rule.forward == Some(env.current_contract_address()) {
        return Err(Error::InvalidRule);
    }
    Ok(())
}

/// Credits income to an account: the amount is added to its balance and its
/// rule, if it has one, acts on it.
fn income(env: &Env, id: u64, token: &Address, amount: i128, src: u32) {
    storage::add_balance(env, id, token, amount);
    Credited {
        id,
        token: token.clone(),
        amount,
        source: src,
    }
    .publish(env);
    apply_rule(env, id, token, amount);
}

/// Credits invoice proceeds to the merchant and the fee to the fee
/// account. Returns the fee.
fn settle(env: &Env, merchant: u64, token: &Address, amount: i128, src: u32) -> i128 {
    let config = storage::config(env);
    let fee = portion(amount, config.fee_bps);
    if fee > 0 {
        storage::add_balance(env, config.fee_account, token, fee);
        Credited {
            id: config.fee_account,
            token: token.clone(),
            amount: fee,
            source: source::FEE,
        }
        .publish(env);
    }
    income(env, merchant, token, amount - fee, src);
    fee
}

/// Moves a subscription's counters into the period that contains `now`.
/// What was not charged in earlier periods does not carry over.
fn roll_period(sub: &mut Subscription, now: u64) {
    let elapsed = now.saturating_sub(sub.period_start);
    if elapsed >= sub.period {
        sub.period_start += elapsed / sub.period * sub.period;
        sub.charged_in_period = 0;
    }
}

/// How much of a subscription can be charged at `now`, ignoring the
/// payer's balance. 0 when it has ended.
fn chargeable_now(env: &Env, payer: u64, sub: &Subscription) -> i128 {
    let now = env.ledger().timestamp();
    let owner_ok = matches!(owner_of(env, payer), Ok(owner) if owner == sub.owner)
        && sub.handovers == handovers_of(env, payer);
    if !sub.active || !owner_ok || (sub.expires_at != 0 && now > sub.expires_at) {
        return 0;
    }
    let mut current = sub.clone();
    roll_period(&mut current, now);
    let mut room = current.limit - current.charged_in_period;
    if current.max_total != 0 {
        room = room.min(current.max_total - current.charged_total);
    }
    room.max(0)
}

// ---- guardian key ----------------------------------------------------------

/// The domain a guardian signature is for, passed as the ML-DSA context.
const GUARDIAN_CONTEXT: &[u8] = b"berth";

fn guardian_key_hash(env: &Env, key: &BytesN<1952>) -> BytesN<32> {
    env.crypto()
        .sha256(&Bytes::from_array(env, &key.to_array()))
        .into()
}

/// What the guardian key signs: the network, this contract, what the
/// signature is for, a number that is used once, and the thing itself.
/// A signature therefore fits one action on one contract on one network,
/// once.
fn guardian_message(env: &Env, action: u8, nonce: u32, payload: &Bytes) -> Bytes {
    let mut message = Bytes::from_slice(env, b"berth guardian v1");
    message.append(&env.ledger().network_id().into());
    message.append(&env.current_contract_address().to_xdr(env));
    message.push_back(action);
    message.extend_from_array(&nonce.to_be_bytes());
    message.append(payload);
    message
}

/// Checks the guardian's word on an action and uses up its nonce: the key
/// that came with it has to be the one whose hash is kept, and its
/// signature has to verify. A signature that does not verify ends the
/// transaction: the host function traps, and nothing the call did is kept.
fn guardian_signed(
    env: &Env,
    guardian: &Guardian,
    action: u8,
    payload: &Bytes,
    proof: Option<GuardianProof>,
) -> Result<(), Error> {
    let proof = proof.ok_or(Error::GuardianSignatureNeeded)?;
    if guardian_key_hash(env, &proof.key) != guardian.key_hash {
        return Err(Error::WrongGuardianKey);
    }
    let nonce = storage::take_guardian_nonce(env);
    env.crypto().ml_dsa_65_verify(
        &proof.key,
        &guardian_message(env, action, nonce, payload),
        &proof.signature,
        &Bytes::from_slice(env, GUARDIAN_CONTEXT),
    );
    Ok(())
}
