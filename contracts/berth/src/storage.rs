//! Storage access. Every entry a user depends on is persistent and has its
//! lifetime extended whenever it is read or written, so an account that is
//! in use never expires. Only the approval tally of a claim that has not
//! reached its threshold is temporary: losing it costs a repeated
//! attestation and can never cause a double credit, because the receipt
//! that blocks a replay is persistent.

use soroban_sdk::{Address, BytesN, Env, Vec};

use crate::errors::Error;
use crate::types::{
    Account, Allowance, Config, DataKey, EventRef, Guardian, Invoice, Receipt, Recovery, Rule,
    Subscription, MAX_ACCOUNT_ID, MAX_INVOICE_NUMBER,
};

/// A conservative ledger count for one day (5 second ledgers). Faster
/// ledgers only make the real lifetimes shorter than their names, and every
/// touch extends them again.
const DAY: u32 = 17_280;
const INSTANCE_BUMP: u32 = 30 * DAY;
const INSTANCE_THRESHOLD: u32 = 15 * DAY;
const PERSISTENT_BUMP: u32 = 60 * DAY;
const PERSISTENT_THRESHOLD: u32 = 30 * DAY;
const APPROVALS_TTL: u32 = DAY;

fn cap(env: &Env, ledgers: u32) -> u32 {
    ledgers.min(env.storage().max_ttl())
}

pub fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(cap(env, INSTANCE_THRESHOLD), cap(env, INSTANCE_BUMP));
}

fn bump(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(
        key,
        cap(env, PERSISTENT_THRESHOLD),
        cap(env, PERSISTENT_BUMP),
    );
}

fn get_persistent<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
) -> Option<V> {
    let value = env.storage().persistent().get::<DataKey, V>(key);
    if value.is_some() {
        bump(env, key);
    }
    value
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
    value: &V,
) {
    env.storage().persistent().set(key, value);
    bump(env, key);
}

// ---- instance ----------------------------------------------------------

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

pub fn pending_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::PendingAdmin)
}

pub fn set_pending_admin(env: &Env, admin: Option<&Address>) {
    match admin {
        Some(a) => env.storage().instance().set(&DataKey::PendingAdmin, a),
        None => env.storage().instance().remove(&DataKey::PendingAdmin),
    }
}

pub fn paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false)
}

pub fn set_paused(env: &Env, paused: bool) {
    env.storage().instance().set(&DataKey::Paused, &paused);
}

pub fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
}

pub fn attesters(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&DataKey::Attesters).unwrap()
}

pub fn set_attesters(env: &Env, attesters: &Vec<Address>) {
    env.storage().instance().set(&DataKey::Attesters, attesters);
}

/// Returns the next free account id and advances the counter. Ids start
/// at 1; 0 is the house account.
pub fn take_account_id(env: &Env) -> Result<u64, Error> {
    let id = next_account_id(env);
    if id > MAX_ACCOUNT_ID {
        return Err(Error::OutOfIds);
    }
    env.storage()
        .instance()
        .set(&DataKey::NextAccount, &(id + 1));
    Ok(id)
}

pub fn next_account_id(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::NextAccount)
        .unwrap_or(1)
}

/// How many invoices the account has created.
pub fn invoice_count(env: &Env, account: u64) -> u64 {
    get_persistent(env, &DataKey::InvoiceCount(account)).unwrap_or(0)
}

/// Returns the account's next invoice number and advances its counter.
/// Numbers start at 1.
pub fn take_invoice_number(env: &Env, account: u64) -> Result<u64, Error> {
    let number = invoice_count(env, account) + 1;
    if number > MAX_INVOICE_NUMBER {
        return Err(Error::OutOfIds);
    }
    set_persistent(env, &DataKey::InvoiceCount(account), &number);
    Ok(number)
}

// ---- accounts and balances ---------------------------------------------

pub fn account(env: &Env, id: u64) -> Option<Account> {
    get_persistent(env, &DataKey::Account(id))
}

pub fn set_account(env: &Env, id: u64, account: &Account) {
    set_persistent(env, &DataKey::Account(id), account);
}

pub fn balance(env: &Env, id: u64, token: &Address) -> i128 {
    get_persistent(env, &DataKey::Balance(id, token.clone())).unwrap_or(0)
}

pub fn add_balance(env: &Env, id: u64, token: &Address, amount: i128) {
    let key = DataKey::Balance(id, token.clone());
    let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
    set_persistent(env, &key, &(current + amount));
}

pub fn sub_balance(env: &Env, id: u64, token: &Address, amount: i128) -> Result<(), Error> {
    let key = DataKey::Balance(id, token.clone());
    let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
    if current < amount {
        return Err(Error::InsufficientBalance);
    }
    set_persistent(env, &key, &(current - amount));
    Ok(())
}

/// Everything the contract owes in `token`: account balances, invoice
/// escrow and receipts waiting in the challenge window.
pub fn liabilities(env: &Env, token: &Address) -> i128 {
    get_persistent(env, &DataKey::Liabilities(token.clone())).unwrap_or(0)
}

pub fn set_liabilities(env: &Env, token: &Address, amount: i128) {
    set_persistent(env, &DataKey::Liabilities(token.clone()), &amount);
}

// ---- receipts ----------------------------------------------------------

pub fn receipt(env: &Env, event: &EventRef) -> Option<Receipt> {
    get_persistent(env, &receipt_key(event))
}

pub fn set_receipt(env: &Env, event: &EventRef, receipt: &Receipt) {
    set_persistent(env, &receipt_key(event), receipt);
}

/// A ledger event is identified by its transaction and position alone. The
/// ledger number is left out of the key, so the same event cannot be
/// credited again under a different ledger number.
fn receipt_key(event: &EventRef) -> DataKey {
    let mut key = event.clone();
    key.ledger = 0;
    DataKey::Receipt(key)
}

pub fn remove_receipt(env: &Env, event: &EventRef) {
    env.storage().persistent().remove(&receipt_key(event));
}

pub fn is_rejected(env: &Env, claim_hash: &BytesN<32>) -> bool {
    get_persistent::<bool>(env, &DataKey::Rejected(claim_hash.clone())).unwrap_or(false)
}

pub fn set_rejected(env: &Env, claim_hash: &BytesN<32>) {
    set_persistent(env, &DataKey::Rejected(claim_hash.clone()), &true);
}

pub fn clear_rejected(env: &Env, claim_hash: &BytesN<32>) {
    env.storage()
        .persistent()
        .remove(&DataKey::Rejected(claim_hash.clone()));
}

pub fn approvals(env: &Env, claim_hash: &BytesN<32>) -> Vec<Address> {
    env.storage()
        .temporary()
        .get(&DataKey::Approvals(claim_hash.clone()))
        .unwrap_or(Vec::new(env))
}

pub fn set_approvals(env: &Env, claim_hash: &BytesN<32>, approvals: &Vec<Address>) {
    let key = DataKey::Approvals(claim_hash.clone());
    env.storage().temporary().set(&key, approvals);
    let ttl = cap(env, APPROVALS_TTL);
    env.storage().temporary().extend_ttl(&key, ttl, ttl);
}

pub fn remove_approvals(env: &Env, claim_hash: &BytesN<32>) {
    env.storage()
        .temporary()
        .remove(&DataKey::Approvals(claim_hash.clone()));
}

// ---- invoices and allowances -------------------------------------------

pub fn invoice(env: &Env, id: u64) -> Option<Invoice> {
    get_persistent(env, &DataKey::Invoice(id))
}

pub fn set_invoice(env: &Env, id: u64, invoice: &Invoice) {
    set_persistent(env, &DataKey::Invoice(id), invoice);
}

pub fn allowance(env: &Env, id: u64, spender: &Address, token: &Address) -> Option<Allowance> {
    get_persistent(env, &DataKey::Allowance(id, spender.clone(), token.clone()))
}

pub fn set_allowance(
    env: &Env,
    id: u64,
    spender: &Address,
    token: &Address,
    allowance: &Allowance,
) {
    set_persistent(
        env,
        &DataKey::Allowance(id, spender.clone(), token.clone()),
        allowance,
    );
}

// ---- rules and subscriptions -------------------------------------------

pub fn rule(env: &Env, id: u64) -> Option<Rule> {
    get_persistent(env, &DataKey::Rule(id))
}

pub fn set_rule(env: &Env, id: u64, rule: &Rule) {
    set_persistent(env, &DataKey::Rule(id), rule);
}

pub fn remove_rule(env: &Env, id: u64) {
    env.storage().persistent().remove(&DataKey::Rule(id));
}

/// How many subscriptions the account has agreed to.
pub fn subscription_count(env: &Env, payer: u64) -> u32 {
    get_persistent(env, &DataKey::SubscriptionCount(payer)).unwrap_or(0)
}

/// Returns the account's next subscription number and advances its
/// counter. Numbers start at 1.
pub fn take_subscription_number(env: &Env, payer: u64) -> Result<u32, Error> {
    let number = subscription_count(env, payer)
        .checked_add(1)
        .ok_or(Error::OutOfIds)?;
    set_persistent(env, &DataKey::SubscriptionCount(payer), &number);
    Ok(number)
}

pub fn subscription(env: &Env, payer: u64, number: u32) -> Option<Subscription> {
    get_persistent(env, &DataKey::Subscription(payer, number))
}

pub fn set_subscription(env: &Env, payer: u64, number: u32, subscription: &Subscription) {
    set_persistent(env, &DataKey::Subscription(payer, number), subscription);
}

// ---- drops -------------------------------------------------------------

pub fn drop_code(env: &Env) -> Option<BytesN<32>> {
    env.storage().instance().get(&DataKey::DropCode)
}

pub fn set_drop_code(env: &Env, hash: &BytesN<32>) {
    env.storage().instance().set(&DataKey::DropCode, hash);
}

pub fn has_drop(env: &Env, id: u64) -> bool {
    get_persistent::<bool>(env, &DataKey::Drop(id)).unwrap_or(false)
}

pub fn set_drop(env: &Env, id: u64) {
    set_persistent(env, &DataKey::Drop(id), &true);
}

// ---- guardian ----------------------------------------------------------

/// Only the hash of the guardian key is kept, so it sits with the other
/// settings and needs no entry of its own.
pub fn guardian(env: &Env) -> Option<Guardian> {
    env.storage().instance().get(&DataKey::Guardian)
}

pub fn set_guardian(env: &Env, guardian: Option<&Guardian>) {
    match guardian {
        Some(g) => env.storage().instance().set(&DataKey::Guardian, g),
        None => env.storage().instance().remove(&DataKey::Guardian),
    }
}

pub fn guardian_nonce(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&DataKey::GuardianNonce)
        .unwrap_or(0)
}

/// Returns the nonce a message has to carry now and moves on to the next,
/// so no signature can be used twice.
pub fn take_guardian_nonce(env: &Env) -> u32 {
    let nonce = guardian_nonce(env);
    env.storage()
        .instance()
        .set(&DataKey::GuardianNonce, &(nonce + 1));
    nonce
}

pub fn recovery(env: &Env) -> Option<Recovery> {
    env.storage().instance().get(&DataKey::Recovery)
}

pub fn set_recovery(env: &Env, recovery: Option<&Recovery>) {
    match recovery {
        Some(r) => env.storage().instance().set(&DataKey::Recovery, r),
        None => env.storage().instance().remove(&DataKey::Recovery),
    }
}

// ---- history -----------------------------------------------------------

pub fn since(env: &Env) -> u32 {
    env.storage().instance().get(&DataKey::Since).unwrap_or(0)
}

pub fn set_since(env: &Env, ledger: u32) {
    env.storage().instance().set(&DataKey::Since, &ledger);
}
