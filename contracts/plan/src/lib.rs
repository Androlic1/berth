#![no_std]
//! A subscription plan the merchant cannot break.
//!
//! In Berth a subscriber signs a ceiling, "at most this much per period",
//! and the owner of the merchant account charges inside it. This contract is
//! that owner. A merchant that takes payment through it has given up the
//! right to charge anything but the plan:
//!
//! - the price and the period are written here, and `bill` takes exactly the
//!   price, once a period, whoever calls it. No key of the merchant's is
//!   needed to bill, so there is no billing server to keep a key on;
//! - a price rise is announced here and takes effect only after the plan's
//!   notice; a subscriber's own ceiling still refuses a price above it;
//! - for `window` seconds after a charge the subscriber can undo it: the
//!   whole amount returns to their account and the subscription ends. The
//!   merchant can take out only money whose window has passed;
//! - the subscriber can pause: nothing is billed until the day they named.
//!
//! The merchant account belongs to this contract from its first moment and
//! this contract has no function that hands it on, no upgrade and no admin,
//! so the merchant cannot switch any of this off later. Berth itself is not
//! changed: it only ever asked the owner of the merchant account, and here
//! the owner is code. What Berth's own admin can do to Berth, pause it or,
//! where no guardian key is set, replace its code, it can still do.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, Address, Env,
    MuxedAddress, Symbol,
};

mod berth {
    soroban_sdk::contractimport!(file = "../../packages/cli/wasm/berth.wasm");
}

const TERMS: Symbol = symbol_short!("terms");
const HELD: Symbol = symbol_short!("held");

/// A conservative ledger count for one day (5 second ledgers).
const DAY: u32 = 17_280;
const KEEP_FOR: u32 = 60 * DAY;
const KEEP_BELOW: u32 = 30 * DAY;

/// What the plan promises. Only `price`, `next_price`, `next_from` and
/// `closed` ever change, and only as the functions below allow.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// The Berth contract the plan bills through.
    pub berth: Address,
    /// The merchant account in it. This contract is its owner.
    pub account: u64,
    pub token: Address,
    /// Who announces prices and takes the income out. Never who charges.
    pub merchant: Address,
    /// What one period costs.
    pub price: i128,
    /// Seconds between two charges of one subscriber, at least.
    pub period: u64,
    /// Seconds after subscribing in which nothing is billed.
    pub trial: u64,
    /// Seconds after a charge in which the subscriber can undo it.
    pub window: u64,
    /// Seconds between announcing a higher price and charging it.
    pub notice: u64,
    /// The longest pause a subscriber can ask for, in seconds. 0: no pauses.
    pub max_pause: u64,
    /// A higher price that has been announced, and from when. 0 and 0: none.
    pub next_price: i128,
    pub next_from: u64,
    /// A closed plan bills nobody. Undoing and taking income out still work.
    pub closed: bool,
}

/// What the plan remembers about one subscription.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bill {
    /// The latest charge and when it was made. 0 and 0 before the first.
    pub amount: i128,
    pub at: u64,
    /// Whether that charge is still set aside for the subscriber to undo.
    pub held: bool,
    /// Nothing is billed before this time.
    pub paused_until: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Bill(u64, u32),
}

/// Numbered from 101, clear of Berth's own errors, which pass through this contract unchanged.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The terms make no sense: a price or period of zero, or a refund window longer than the period.
    BadTerms = 101,
    /// The subscription pays another merchant or in another token, or does not exist.
    NotThisPlan = 102,
    /// This subscriber was billed less than a period ago, or is still in the trial.
    NotDue = 103,
    /// The subscriber paused until a later time.
    Paused = 104,
    /// There is no charge to undo.
    NothingToUndo = 105,
    /// The time to undo the latest charge has passed.
    TooLate = 106,
    /// The merchant account does not hold enough to give every recent charge back in full.
    FloatTooLow = 107,
    /// That much is not free yet: it is set aside for subscribers who can still undo.
    HeldBack = 108,
    /// The plan is closed.
    Closed = 109,
    /// The pause is longer than the plan allows, or the plan allows none.
    PauseTooLong = 110,
    /// The charge is still within its time to undo.
    TooEarly = 111,
}

/// A subscriber was billed. `caller` is whoever asked; it gains nothing.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Billed {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub amount: i128,
    /// Until when the subscriber can undo it.
    pub undo_until: u64,
}

/// A subscriber took the latest charge back and left.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Undone {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PausedUntil {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub until: u64,
}

/// A new price. `from` is when it can first be charged.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceAnnounced {
    pub price: i128,
    pub from: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidOut {
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct Plan;

#[contractimpl]
impl Plan {
    /// Opens the merchant account in `berth`, owned by this contract, and
    /// fixes the terms. `merchant` announces prices and takes the income out.
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        env: Env,
        berth: Address,
        token: Address,
        merchant: Address,
        price: i128,
        period: u64,
        trial: u64,
        window: u64,
        notice: u64,
        max_pause: u64,
    ) -> Result<(), Error> {
        // A charge must be past its window before the next one, so that one charge at most is ever held per subscriber.
        if price <= 0 || period == 0 || window > period {
            return Err(Error::BadTerms);
        }
        let account =
            berth::Client::new(&env, &berth).open_account(&env.current_contract_address());
        env.storage().instance().set(
            &TERMS,
            &Terms {
                berth,
                account,
                token,
                merchant,
                price,
                period,
                trial,
                window,
                notice,
                max_pause,
                next_price: 0,
                next_from: 0,
                closed: false,
            },
        );
        env.storage().instance().set(&HELD, &0i128);
        Ok(())
    }

    /// The terms as they stand, with an announced price moved in once its time has come.
    pub fn terms(env: Env) -> Terms {
        current(&env)
    }

    /// What the plan remembers about a subscription.
    pub fn bill_of(env: Env, payer: u64, number: u32) -> Bill {
        bill_of(&env, payer, number)
    }

    /// How much is set aside for subscribers who can still undo.
    pub fn held(env: Env) -> i128 {
        env.storage().instance().get(&HELD).unwrap()
    }

    /// When this subscription can next be billed, as a Unix time.
    pub fn due(env: Env, payer: u64, number: u32) -> Result<u64, Error> {
        let terms = current(&env);
        let sub = subscription(&env, &terms, payer, number)?;
        Ok(due_at(&terms, &sub, &bill_of(&env, payer, number)))
    }

    /// Bills one subscription the plan's price. Anyone can call this, and
    /// it does the same whoever does: nothing is taken before it is due,
    /// nothing but the price, and the subscriber's own limit still holds.
    pub fn bill(env: Env, payer: u64, number: u32) -> Result<i128, Error> {
        let terms = current(&env);
        if terms.closed {
            return Err(Error::Closed);
        }
        let sub = subscription(&env, &terms, payer, number)?;
        let mut bill = bill_of(&env, payer, number);
        let now = env.ledger().timestamp();
        if now < bill.paused_until {
            return Err(Error::Paused);
        }
        if now < due_at(&terms, &sub, &bill) {
            return Err(Error::NotDue);
        }
        let mut held: i128 = env.storage().instance().get(&HELD).unwrap();
        // The charge before this one is at least a period old, and the window is no longer than a period.
        if bill.held {
            held -= bill.amount;
        }
        let client = berth::Client::new(&env, &terms.berth);
        // Berth refuses this if it is above what the subscriber signed, or if the subscription has ended.
        client.charge(&payer, &number, &terms.price);
        bill.amount = terms.price;
        bill.at = now;
        bill.held = terms.window > 0;
        if bill.held {
            held += terms.price;
            // Berth keeps its fee from each charge. The merchant account must hold the difference too,
            // so that undoing gives the subscriber back all of it.
            if client.balance(&terms.account, &terms.token) < held {
                return Err(Error::FloatTooLow);
            }
        }
        env.storage().instance().set(&HELD, &held);
        set_bill(&env, payer, number, &bill);
        keep(&env);
        Billed {
            payer,
            number,
            amount: terms.price,
            undo_until: now + terms.window,
        }
        .publish(&env);
        Ok(terms.price)
    }

    /// Takes the latest charge back, all of it, and ends the subscription.
    /// Signed by the owner of the paying account, within the plan's window.
    pub fn undo(env: Env, payer: u64, number: u32) -> Result<i128, Error> {
        let terms = current(&env);
        let client = berth::Client::new(&env, &terms.berth);
        let owner = client.account(&payer).ok_or(Error::NotThisPlan)?.owner;
        owner.require_auth();
        let mut bill = bill_of(&env, payer, number);
        if bill.amount == 0 || !bill.held {
            return Err(Error::NothingToUndo);
        }
        if env.ledger().timestamp() >= bill.at + terms.window {
            return Err(Error::TooLate);
        }
        client.transfer(&terms.account, &payer, &terms.token, &bill.amount);
        client.cancel_subscription(&env.current_contract_address(), &payer, &number);
        let held: i128 = env.storage().instance().get(&HELD).unwrap();
        env.storage().instance().set(&HELD, &(held - bill.amount));
        let amount = bill.amount;
        bill.held = false;
        bill.amount = 0;
        set_bill(&env, payer, number, &bill);
        keep(&env);
        Undone {
            payer,
            number,
            amount,
        }
        .publish(&env);
        Ok(amount)
    }

    /// Frees a charge whose window has passed, so the merchant can take it
    /// out. Anyone can call it; the next `bill` of the same subscription
    /// does it too.
    pub fn release(env: Env, payer: u64, number: u32) -> Result<(), Error> {
        let terms = current(&env);
        let mut bill = bill_of(&env, payer, number);
        if !bill.held {
            return Ok(());
        }
        if env.ledger().timestamp() < bill.at + terms.window {
            return Err(Error::TooEarly);
        }
        let held: i128 = env.storage().instance().get(&HELD).unwrap();
        env.storage().instance().set(&HELD, &(held - bill.amount));
        bill.held = false;
        set_bill(&env, payer, number, &bill);
        Ok(())
    }

    /// Nothing is billed for this subscription until `until`. Signed by the
    /// owner of the paying account. `until` in the past ends a pause. A pause
    /// is counted from the moment the next charge falls due, not from now, so
    /// pausing again and again cannot put that charge off for longer than
    /// the plan's longest pause.
    pub fn pause(env: Env, payer: u64, number: u32, until: u64) -> Result<(), Error> {
        let terms = current(&env);
        let sub = subscription(&env, &terms, payer, number)?;
        let owner = berth::Client::new(&env, &terms.berth)
            .account(&payer)
            .ok_or(Error::NotThisPlan)?
            .owner;
        owner.require_auth();
        let mut bill = bill_of(&env, payer, number);
        let due = due_at(&terms, &sub, &bill);
        if until > env.ledger().timestamp() && until > due.saturating_add(terms.max_pause) {
            return Err(Error::PauseTooLong);
        }
        bill.paused_until = until;
        set_bill(&env, payer, number, &bill);
        PausedUntil {
            payer,
            number,
            until,
        }
        .publish(&env);
        Ok(())
    }

    /// Sets the price. A lower price holds at once. A higher one is only
    /// announced: it is charged from `notice` seconds after this call, and
    /// until then the old price stands. Signed by the merchant.
    pub fn announce_price(env: Env, price: i128) -> Result<u64, Error> {
        let mut terms = current(&env);
        terms.merchant.require_auth();
        if price <= 0 {
            return Err(Error::BadTerms);
        }
        let now = env.ledger().timestamp();
        let from = if price <= terms.price {
            terms.price = price;
            terms.next_price = 0;
            terms.next_from = 0;
            now
        } else {
            terms.next_price = price;
            terms.next_from = now + terms.notice;
            terms.next_from
        };
        env.storage().instance().set(&TERMS, &terms);
        PriceAnnounced { price, from }.publish(&env);
        Ok(from)
    }

    /// Stops billing for good. Signed by the merchant. Subscribers can
    /// still undo, and the merchant can still take out what is free.
    pub fn close(env: Env) {
        let mut terms = current(&env);
        terms.merchant.require_auth();
        terms.closed = true;
        env.storage().instance().set(&TERMS, &terms);
    }

    /// Pays `amount` of the plan's income out of Berth to `to`. Signed by
    /// the merchant. Only what is not set aside for an undo can leave.
    pub fn pay_out(env: Env, to: MuxedAddress, amount: i128) -> Result<(), Error> {
        let terms = current(&env);
        terms.merchant.require_auth();
        if amount <= 0 {
            return Err(Error::BadTerms);
        }
        let client = berth::Client::new(&env, &terms.berth);
        let held: i128 = env.storage().instance().get(&HELD).unwrap();
        if client.balance(&terms.account, &terms.token) - held < amount {
            return Err(Error::HeldBack);
        }
        client.withdraw(&terms.account, &terms.token, &to, &amount);
        PaidOut {
            to: to.address(),
            amount,
        }
        .publish(&env);
        Ok(())
    }
}

/// The stored terms, with an announced price in force once its time has come.
fn current(env: &Env) -> Terms {
    let mut terms: Terms = env.storage().instance().get(&TERMS).unwrap();
    if terms.next_from != 0 && env.ledger().timestamp() >= terms.next_from {
        terms.price = terms.next_price;
        terms.next_price = 0;
        terms.next_from = 0;
    }
    terms
}

/// The subscription, if it pays this plan in this plan's token.
fn subscription(
    env: &Env,
    terms: &Terms,
    payer: u64,
    number: u32,
) -> Result<berth::Subscription, Error> {
    let sub = berth::Client::new(env, &terms.berth)
        .subscription(&payer, &number)
        .ok_or(Error::NotThisPlan)?;
    if sub.merchant != terms.account || sub.token != terms.token {
        return Err(Error::NotThisPlan);
    }
    Ok(sub)
}

/// The first charge waits out the trial from the moment of subscribing; later ones wait a period from the last.
fn due_at(terms: &Terms, sub: &berth::Subscription, bill: &Bill) -> u64 {
    if bill.at == 0 {
        sub.period_start + terms.trial
    } else {
        bill.at + terms.period
    }
}

fn bill_of(env: &Env, payer: u64, number: u32) -> Bill {
    env.storage()
        .persistent()
        .get(&Key::Bill(payer, number))
        .unwrap_or(Bill {
            amount: 0,
            at: 0,
            held: false,
            paused_until: 0,
        })
}

fn set_bill(env: &Env, payer: u64, number: u32, bill: &Bill) {
    let key = Key::Bill(payer, number);
    env.storage().persistent().set(&key, bill);
    let most = env.storage().max_ttl();
    env.storage()
        .persistent()
        .extend_ttl(&key, KEEP_BELOW.min(most), KEEP_FOR.min(most));
}

/// A plan that is used stays on the ledger.
fn keep(env: &Env) {
    let most = env.storage().max_ttl();
    env.storage()
        .instance()
        .extend_ttl(KEEP_BELOW.min(most), KEEP_FOR.min(most));
}

#[cfg(test)]
mod test;
