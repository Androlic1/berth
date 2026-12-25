#![no_std]
//! Pays a subscription from the customer's own wallet.
//!
//! Berth charges a subscription out of the balance the paying account holds
//! in Berth, so a subscriber would have to pay money in ahead of time. With
//! this contract the money stays in the subscriber's wallet instead:
//!
//! - the subscriber gives this contract an ordinary token allowance
//!   (`approve` on the token, with the ledger it expires at) and enrolls the
//!   Berth account the wallet owns;
//! - at the moment of a charge this contract moves from the wallet into that
//!   account exactly what the charge is short of, and the charge follows in
//!   the same transaction. If the charge is refused, nothing has moved;
//! - it never moves more than the limit the subscriber signed in Berth still
//!   leaves in the current period, whatever the allowance says. The
//!   allowance is a second bound, not the only one;
//! - the money can go to one place only: the wallet's own account in Berth,
//!   and only in a call that charges it there;
//! - the wallet can set one budget for everything this contract takes from
//!   it in a period, across all its subscriptions and merchants, and can
//!   stop all of them with one call and resume them with another.
//!
//! Who can make it move: the owner of the merchant account, who could charge
//! under the subscription anyway (`fund_and_charge`), and anyone at all
//! through `fund_and_bill`, which bills a plan contract its price and is
//! refused whenever the plan would not bill. There is no call that moves
//! money without charging it.
//!
//! The contract has no admin, no upgrade and no function that pays out. It
//! holds money only inside a call and holds none when the call returns. The
//! Berth contract it serves is fixed when it is made. Berth itself is not
//! changed: this is a wallet depositing into its own account, done by code
//! the wallet allowed. To stop, the subscriber calls `leave`, or sets the
//! allowance to zero on the token, which needs nothing from this contract.
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, token, vec,
    Address, Env, IntoVal, Symbol, Vec,
};

mod berth {
    soroban_sdk::contractimport!(file = "../../packages/cli/wasm/berth.wasm");
}

// The plan's constructor takes ten arguments, and the import writes a function for it.
#[allow(clippy::too_many_arguments)]
mod plan {
    soroban_sdk::contractimport!(file = "../../packages/cli/wasm/berth_plan.wasm");
}

const BERTH: Symbol = symbol_short!("berth");

/// A conservative ledger count for one day (5 second ledgers).
const DAY: u32 = 17_280;
const KEEP_FOR: u32 = 60 * DAY;
const KEEP_BELOW: u32 = 30 * DAY;

#[contracttype]
#[derive(Clone)]
enum Key {
    /// The wallet that backs a Berth account.
    Wallet(u64),
    /// What a wallet has said about all its accounts here: which they are, and whether it has stopped them.
    Holder(Address),
    /// A wallet's budget in one token.
    Budget(Address, Address),
}

/// The most accounts one wallet can enroll.
const MOST_ACCOUNTS: u32 = 50;

/// What a wallet keeps here besides its allowance.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Holder {
    /// While true nothing moves from the wallet, for any of its accounts.
    pub stopped: bool,
    /// The accounts the wallet enrolled and has not left.
    pub accounts: Vec<u64>,
}

/// The most this contract may take from a wallet in one token per period,
/// for all its subscriptions together.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Budget {
    pub limit: i128,
    /// The length of a period in seconds, and when the current one began.
    pub period: u64,
    pub from: u64,
    /// What has left the wallet in the current period.
    pub used: i128,
}

/// Numbered from 201, clear of Berth's errors and the plan's, which pass through this contract unchanged.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// No wallet backs this account: it never enrolled, or it left.
    NotEnrolled = 201,
    /// The wallet is not the owner of the account, or there is no such account.
    NotOwner = 202,
    /// There is no such subscription.
    NoSubscription = 203,
    /// Nothing can be charged under the subscription any more: it was cancelled, it expired or the account changed owner.
    Ended = 204,
    /// The amount is above what the subscriber's limit leaves in this period or in total.
    AboveLimit = 205,
    /// The amount is zero or negative.
    BadAmount = 206,
    /// The wallet's allowance to this contract is too small, was never given or has expired.
    AllowanceTooLow = 207,
    /// The wallet holds too little of the token.
    WalletTooLow = 208,
    /// The account did not keep what was paid in, so it still could not cover the charge: a rule of the account passed it on.
    NotCovered = 209,
    /// The plan bills through another Berth contract, or the subscription does not pay this plan.
    NotThisPlan = 210,
    /// The plan returned without charging its price.
    NotBilled = 211,
    /// The wallet has stopped everything paid from it. Only the wallet resumes.
    Stopped = 212,
    /// The charge would take more from the wallet than its budget leaves in this period.
    OverBudget = 213,
    /// A budget needs a period above zero and a limit that is not negative.
    BadBudget = 214,
    /// The wallet has enrolled as many accounts as one wallet can.
    TooManyAccounts = 215,
}

/// A wallet set, changed or removed its budget in a token. A limit of -1 means removed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetSet {
    #[topic]
    pub wallet: Address,
    pub token: Address,
    pub limit: i128,
    pub period: u64,
}

/// A wallet stopped, or resumed, everything paid from it.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Switched {
    #[topic]
    pub wallet: Address,
    pub stopped: bool,
}

/// A wallet backs an account from now on.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Enrolled {
    #[topic]
    pub payer: u64,
    pub wallet: Address,
}

/// A wallet no longer backs an account.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Left {
    #[topic]
    pub payer: u64,
    pub wallet: Address,
}

/// Money moved from a wallet into its own account, for a charge of `charge`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Funded {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub wallet: Address,
    pub token: Address,
    /// What left the wallet: the charge less what the account already held.
    pub amount: i128,
    pub charge: i128,
}

#[contract]
pub struct Purse;

#[contractimpl]
impl Purse {
    /// Fixes the Berth contract this one pays into. It never changes.
    pub fn __constructor(env: Env, berth: Address) {
        env.storage().instance().set(&BERTH, &berth);
        // Whoever makes the purse pays for its first two months on the ledger, not the first subscriber.
        keep(&env);
    }

    /// The Berth contract this one pays into.
    pub fn berth(env: Env) -> Address {
        berth_address(&env)
    }

    /// The wallet that backs account `payer`, if one does.
    pub fn wallet_of(env: Env, payer: u64) -> Option<Address> {
        env.storage().persistent().get(&Key::Wallet(payer))
    }

    /// What can still be charged under a subscription in the current period:
    /// what the subscriber's limits leave, whatever the account holds. 0 when
    /// the subscription has ended or does not exist. This is the most a
    /// charge can be.
    pub fn room(env: Env, payer: u64, number: u32) -> i128 {
        let client = berth::Client::new(&env, &berth_address(&env));
        match (client.subscription(&payer, &number), client.account(&payer)) {
            (Some(sub), Some(account)) => room(&env, &sub, &account).unwrap_or(0),
            _ => 0,
        }
    }

    /// What a charge of `amount` would take from the wallet now: the amount
    /// less what the account already holds. Fails as the charge would,
    /// except that nobody's signature is asked.
    pub fn shortfall(env: Env, payer: u64, number: u32, amount: i128) -> Result<i128, Error> {
        Ok(check(&env, payer, number, amount)?.shortfall)
    }

    /// Makes `wallet` the wallet that backs account `payer`. Signed by the
    /// wallet, which has to be the owner of the account. It moves nothing
    /// and gives nothing: the allowance is given on the token itself.
    pub fn enroll(env: Env, wallet: Address, payer: u64) -> Result<(), Error> {
        wallet.require_auth();
        let account = berth::Client::new(&env, &berth_address(&env))
            .account(&payer)
            .ok_or(Error::NotOwner)?;
        if account.owner != wallet {
            return Err(Error::NotOwner);
        }
        let key = Key::Wallet(payer);
        // An account that came to this wallet from another leaves the other's list.
        let before: Option<Address> = env.storage().persistent().get(&key);
        if let Some(other) = before.filter(|other| *other != wallet) {
            forget(&env, &other, payer);
        }
        let mut holder = holder(&env, &wallet);
        if !holder.accounts.contains(payer) {
            if holder.accounts.len() >= MOST_ACCOUNTS {
                return Err(Error::TooManyAccounts);
            }
            holder.accounts.push_back(payer);
        }
        set_holder(&env, &wallet, &holder);
        env.storage().persistent().set(&key, &wallet);
        keep_record(&env, &key);
        Enrolled { payer, wallet }.publish(&env);
        Ok(())
    }

    /// Ends it: nothing moves from `wallet` for account `payer` any more.
    /// Signed by the wallet.
    pub fn leave(env: Env, wallet: Address, payer: u64) -> Result<(), Error> {
        wallet.require_auth();
        let key = Key::Wallet(payer);
        let enrolled: Option<Address> = env.storage().persistent().get(&key);
        if enrolled != Some(wallet.clone()) {
            return Err(Error::NotEnrolled);
        }
        env.storage().persistent().remove(&key);
        forget(&env, &wallet, payer);
        Left { payer, wallet }.publish(&env);
        Ok(())
    }

    /// The accounts `wallet` enrolled and has not left.
    pub fn accounts_of(env: Env, wallet: Address) -> Vec<u64> {
        holder(&env, &wallet).accounts
    }

    /// Whether `wallet` has stopped everything paid from it.
    pub fn stopped(env: Env, wallet: Address) -> bool {
        holder(&env, &wallet).stopped
    }

    /// The budget of `wallet` in `token` as it stands now, with what has
    /// left the wallet in the current period. None when it set none: then
    /// only the limits of each subscription and the allowance bound it.
    pub fn budget(env: Env, wallet: Address, token: Address) -> Option<Budget> {
        budget(&env, &wallet, &token)
    }

    /// Sets the most this contract may take from `wallet` in `token` per
    /// `period` seconds, for all its subscriptions and merchants together.
    /// Signed by the wallet, and nobody else can set or change it. A new
    /// period length starts a new period now; the same length keeps the
    /// current period and what was used in it. A limit of 0 lets nothing
    /// through.
    pub fn set_budget(
        env: Env,
        wallet: Address,
        token: Address,
        limit: i128,
        period: u64,
    ) -> Result<(), Error> {
        wallet.require_auth();
        if limit < 0 || period == 0 {
            return Err(Error::BadBudget);
        }
        let now = env.ledger().timestamp();
        let next = match budget(&env, &wallet, &token) {
            Some(old) if old.period == period => Budget { limit, ..old },
            _ => Budget {
                limit,
                period,
                from: now,
                used: 0,
            },
        };
        set_budget(&env, &wallet, &token, &next);
        BudgetSet {
            wallet,
            token,
            limit,
            period,
        }
        .publish(&env);
        Ok(())
    }

    /// Removes the budget of `wallet` in `token`. Signed by the wallet.
    pub fn clear_budget(env: Env, wallet: Address, token: Address) {
        wallet.require_auth();
        env.storage()
            .persistent()
            .remove(&Key::Budget(wallet.clone(), token.clone()));
        BudgetSet {
            wallet,
            token,
            limit: -1,
            period: 0,
        }
        .publish(&env);
    }

    /// Stops everything paid from `wallet` through this contract, for all
    /// its accounts and merchants, until the wallet resumes. Signed by the
    /// wallet. The subscriptions themselves stay as they are in Berth.
    pub fn stop(env: Env, wallet: Address) {
        wallet.require_auth();
        switch(&env, wallet, true);
    }

    /// Lets charges be paid from `wallet` again. Signed by the wallet.
    pub fn resume(env: Env, wallet: Address) {
        wallet.require_auth();
        switch(&env, wallet, false);
    }

    /// Charges `amount` under subscription `number` of account `payer`,
    /// first moving in from the wallet what the account is short of. Signed
    /// by the owner of the merchant account, as a charge in Berth is. One
    /// transaction: when Berth refuses the charge, nothing has left the
    /// wallet. Returns what left the wallet.
    pub fn fund_and_charge(env: Env, payer: u64, number: u32, amount: i128) -> Result<i128, Error> {
        let checked = check(&env, payer, number, amount)?;
        merchant_owner(&env, &checked)?.require_auth();
        let moved = pay_in(&env, payer, number, amount, &checked)?;
        berth::Client::new(&env, &berth_address(&env)).charge(&payer, &number, &amount);
        Ok(moved)
    }

    /// Bills subscription `number` of account `payer` through the plan
    /// contract `plan`, first moving in from the wallet what the plan's
    /// price is short of. Anyone can call this, as anyone can call the
    /// plan's `bill`: when the plan refuses, because nothing is due, the
    /// subscriber paused or the plan is closed, nothing has left the wallet.
    /// `plan` can be any contract; the call is refused unless the
    /// subscription has been charged exactly the price when it returns.
    /// Returns what left the wallet.
    pub fn fund_and_bill(env: Env, plan: Address, payer: u64, number: u32) -> Result<i128, Error> {
        let berth_id = berth_address(&env);
        let terms = plan::Client::new(&env, &plan).terms();
        if terms.berth != berth_id {
            return Err(Error::NotThisPlan);
        }
        let checked = check(&env, payer, number, terms.price)?;
        if checked.sub.merchant != terms.account || checked.sub.token != terms.token {
            return Err(Error::NotThisPlan);
        }
        let before = checked.sub.charged_total;
        let moved = pay_in(&env, payer, number, terms.price, &checked)?;
        plan::Client::new(&env, &plan).bill(&payer, &number);
        let after = berth::Client::new(&env, &berth_id)
            .subscription(&payer, &number)
            .ok_or(Error::NoSubscription)?
            .charged_total;
        if before.checked_add(terms.price) != Some(after) {
            return Err(Error::NotBilled);
        }
        Ok(moved)
    }
}

/// What a funding was checked against.
struct Checked {
    wallet: Address,
    sub: berth::Subscription,
    /// What the charge is short of in the account.
    shortfall: i128,
}

fn berth_address(env: &Env) -> Address {
    env.storage().instance().get(&BERTH).unwrap()
}

/// Moves a subscription's counter into the period that contains `now` and
/// returns what the subscriber's limits still leave, as Berth works it out
/// for a charge. An error when it has ended.
fn room(env: &Env, sub: &berth::Subscription, account: &berth::Account) -> Result<i128, Error> {
    let now = env.ledger().timestamp();
    if !sub.active
        || sub.owner != account.owner
        || sub.handovers != account.handovers
        || (sub.expires_at != 0 && now > sub.expires_at)
    {
        return Err(Error::Ended);
    }
    // What was charged in a period that is over does not count against this one.
    let rolled = sub.period != 0 && now.saturating_sub(sub.period_start) >= sub.period;
    let charged = if rolled { 0 } else { sub.charged_in_period };
    let mut room = sub.limit.checked_sub(charged).ok_or(Error::AboveLimit)?;
    if sub.max_total != 0 {
        let total = sub
            .max_total
            .checked_sub(sub.charged_total)
            .ok_or(Error::AboveLimit)?;
        room = room.min(total);
    }
    Ok(room.max(0))
}

/// Everything a funding depends on, read from Berth and from the token.
/// Moves nothing.
fn check(env: &Env, payer: u64, number: u32, amount: i128) -> Result<Checked, Error> {
    if amount <= 0 {
        return Err(Error::BadAmount);
    }
    let wallet: Address = env
        .storage()
        .persistent()
        .get(&Key::Wallet(payer))
        .ok_or(Error::NotEnrolled)?;
    let client = berth::Client::new(env, &berth_address(env));
    let account = client.account(&payer).ok_or(Error::NotOwner)?;
    // The account has moved on to another owner: the wallet that enrolled no longer pays for it.
    if account.owner != wallet {
        return Err(Error::NotOwner);
    }
    let sub = client
        .subscription(&payer, &number)
        .ok_or(Error::NoSubscription)?;
    if amount > room(env, &sub, &account)? {
        return Err(Error::AboveLimit);
    }
    if holder(env, &wallet).stopped {
        return Err(Error::Stopped);
    }
    let held = client.balance(&payer, &sub.token);
    let shortfall = amount.checked_sub(held).ok_or(Error::BadAmount)?.max(0);
    if shortfall > 0 {
        if let Some(budget) = budget(env, &wallet, &sub.token) {
            if budget.limit - budget.used < shortfall {
                return Err(Error::OverBudget);
            }
        }
        let token = token::TokenClient::new(env, &sub.token);
        if token.allowance(&wallet, &env.current_contract_address()) < shortfall {
            return Err(Error::AllowanceTooLow);
        }
        if token.balance(&wallet) < shortfall {
            return Err(Error::WalletTooLow);
        }
    }
    Ok(Checked {
        wallet,
        sub,
        shortfall,
    })
}

/// The owner of the merchant account a subscription pays.
fn merchant_owner(env: &Env, checked: &Checked) -> Result<Address, Error> {
    Ok(berth::Client::new(env, &berth_address(env))
        .account(&checked.sub.merchant)
        .ok_or(Error::NoSubscription)?
        .owner)
}

/// Takes the shortfall from the wallet under its allowance and deposits it
/// into the wallet's own account. Returns what it moved.
fn pay_in(
    env: &Env,
    payer: u64,
    number: u32,
    amount: i128,
    checked: &Checked,
) -> Result<i128, Error> {
    // Each charge keeps the purse and the wallet's record on the ledger; whoever sends the charge pays for that.
    keep(env);
    keep_record(env, &Key::Wallet(payer));
    let moved = checked.shortfall;
    if moved == 0 {
        return Ok(0);
    }
    let this = env.current_contract_address();
    let berth_id = berth_address(env);
    let token_id = &checked.sub.token;
    // Counted against the wallet's budget before anything moves.
    if let Some(mut budget) = budget(env, &checked.wallet, token_id) {
        budget.used += moved;
        set_budget(env, &checked.wallet, token_id, &budget);
    }
    token::TokenClient::new(env, token_id).transfer_from(&this, &checked.wallet, &this, &moved);
    // Berth's deposit takes the money from this contract with a transfer of
    // the token. This contract is not the direct caller of that transfer,
    // so it authorizes exactly that one here.
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: token_id.clone(),
                fn_name: symbol_short!("transfer"),
                args: (this.clone(), berth_id.clone(), moved).into_val(env),
            },
            sub_invocations: vec![env],
        }),
    ]);
    let client = berth::Client::new(env, &berth_id);
    client.deposit(&this, &payer, token_id, &moved);
    if client.balance(&payer, token_id) < amount {
        return Err(Error::NotCovered);
    }
    Funded {
        payer,
        number,
        wallet: checked.wallet.clone(),
        token: token_id.clone(),
        amount: moved,
        charge: amount,
    }
    .publish(env);
    Ok(moved)
}

fn holder(env: &Env, wallet: &Address) -> Holder {
    env.storage()
        .persistent()
        .get(&Key::Holder(wallet.clone()))
        .unwrap_or(Holder {
            stopped: false,
            accounts: Vec::new(env),
        })
}

fn set_holder(env: &Env, wallet: &Address, holder: &Holder) {
    let key = Key::Holder(wallet.clone());
    env.storage().persistent().set(&key, holder);
    keep_record(env, &key);
}

/// Takes an account off a wallet's list.
fn forget(env: &Env, wallet: &Address, payer: u64) {
    let mut holder = holder(env, wallet);
    if let Some(index) = holder.accounts.first_index_of(payer) {
        holder.accounts.remove(index);
        set_holder(env, wallet, &holder);
    }
}

fn switch(env: &Env, wallet: Address, stopped: bool) {
    let mut holder = holder(env, &wallet);
    holder.stopped = stopped;
    set_holder(env, &wallet, &holder);
    keep(env);
    Switched { wallet, stopped }.publish(env);
}

/// A wallet's budget with its period moved on to the one that contains now.
fn budget(env: &Env, wallet: &Address, token: &Address) -> Option<Budget> {
    let mut budget: Budget = env
        .storage()
        .persistent()
        .get(&Key::Budget(wallet.clone(), token.clone()))?;
    let passed = env.ledger().timestamp().saturating_sub(budget.from);
    if passed >= budget.period {
        budget.from += (passed / budget.period) * budget.period;
        budget.used = 0;
    }
    Some(budget)
}

fn set_budget(env: &Env, wallet: &Address, token: &Address, budget: &Budget) {
    let key = Key::Budget(wallet.clone(), token.clone());
    env.storage().persistent().set(&key, budget);
    keep_record(env, &key);
}

/// A purse that is used stays on the ledger.
fn keep(env: &Env) {
    let most = env.storage().max_ttl();
    env.storage()
        .instance()
        .extend_ttl(KEEP_BELOW.min(most), KEEP_FOR.min(most));
}

/// What a wallet keeps here is kept for as long as the network keeps
/// anything, from when it is written and, for the wallet of an account,
/// again from each charge, so that a subscription billed every few months
/// still finds it.
fn keep_record(env: &Env, key: &Key) {
    let most = env.storage().max_ttl();
    env.storage()
        .persistent()
        .extend_ttl(key, most.saturating_sub(KEEP_BELOW), most);
}

#[cfg(test)]
mod prop;
#[cfg(test)]
mod test;
