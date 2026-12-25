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
//!   whole amount returns to their account and the subscription ends;
//! - at any later moment the subscriber can cancel and get back the share
//!   of the latest charge that pays for time not yet used, without asking
//!   the merchant, into the paying account or straight to the wallet that
//!   owns it. A charge is earned second by second over the period it
//!   pays for, and the merchant can take out only what has been earned;
//! - the plan counts what it has done, charges, undone charges, refunds and
//!   price changes, where anyone can read it and nobody can edit it;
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
    MuxedAddress, Symbol, Vec,
};

mod berth {
    soroban_sdk::contractimport!(file = "../../packages/cli/wasm/berth.wasm");
}

const TERMS: Symbol = symbol_short!("terms");
const HELD: Symbol = symbol_short!("held");
const RECORD: Symbol = symbol_short!("record");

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
    /// Seconds after subscribing in which nothing is billed. A paying
    /// account gets it once.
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
    /// A closed plan bills nobody. Undoing, cancelling and taking income out still work.
    pub closed: bool,
    /// How many charges one paying account can undo whole. After that its
    /// charges are returned by time only, as a cancellation is.
    pub max_undos: u32,
}

/// What the plan remembers about one subscription.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bill {
    /// The latest charge and when it was made. 0 and 0 before the first.
    pub amount: i128,
    pub at: u64,
    /// Whether part of that charge is still set aside: it can be undone, or
    /// it pays for time that has not passed yet.
    pub held: bool,
    /// Nothing is billed before this time.
    pub paused_until: u64,
    /// How much of that charge has been freed for the merchant so far.
    pub released: i128,
    /// When the period that charge pays for began. The next charge falls
    /// due one period after this.
    pub from: u64,
    /// Whether that charge can be taken back whole within the window.
    pub undoable: bool,
}

/// What the plan remembers about one paying account, across all the
/// subscriptions it ever had here.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payer {
    /// When its trial began: the start of the first subscription of that
    /// account the plan saw. A later subscription gets no second trial.
    pub trial_from: u64,
    /// How many charges it has undone.
    pub undos: u32,
}

/// What the plan has done since it was made. Only the functions of this
/// contract change these numbers, each when it does the thing counted, so a
/// merchant cannot write a better history than the one that happened.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Record {
    /// When the plan was made, as a Unix time.
    pub since: u64,
    /// Charges made, and their sum.
    pub charges: u32,
    pub charged: i128,
    /// Charges taken back whole within the time to undo.
    pub undone: u32,
    /// Subscriptions cancelled with part of the charge returned.
    pub cancelled: u32,
    /// Everything returned to subscribers, by undoing and by cancelling.
    pub refunded: i128,
    /// Higher prices announced, and lower prices set.
    pub price_rises: u32,
    pub price_cuts: u32,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Bill(u64, u32),
    Payer(u64),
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
    /// The merchant account does not hold enough to give back what subscribers could still ask for.
    FloatTooLow = 107,
    /// That much is not free yet: it can still be undone, or it pays for time that has not passed.
    HeldBack = 108,
    /// The plan is closed.
    Closed = 109,
    /// The pause is longer than the plan allows, or the plan allows none.
    PauseTooLong = 110,
    /// The charge is still within its time to undo.
    TooEarly = 111,
    /// This paying account has undone as many charges as the plan allows. It can still cancel.
    UndoUsed = 112,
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

/// A subscriber cancelled. `refund` went back to their account for the
/// part of the period not used; `kept` is what the merchant earned of
/// that charge.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Cancelled {
    #[topic]
    pub payer: u64,
    #[topic]
    pub number: u32,
    pub refund: i128,
    pub kept: i128,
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
        max_undos: u32,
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
                max_undos,
            },
        );
        env.storage().instance().set(&HELD, &0i128);
        env.storage().instance().set(
            &RECORD,
            &Record {
                since: env.ledger().timestamp(),
                charges: 0,
                charged: 0,
                undone: 0,
                cancelled: 0,
                refunded: 0,
                price_rises: 0,
                price_cuts: 0,
            },
        );
        // Whoever makes the plan pays for its first two months on the ledger, not whoever bills first.
        keep(&env);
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

    /// What the plan remembers about a paying account, if it has seen it.
    pub fn payer(env: Env, payer: u64) -> Option<Payer> {
        env.storage().persistent().get(&Key::Payer(payer))
    }

    /// How much is set aside for subscribers: charges that can still be
    /// undone, and the part of each charge not yet freed for the merchant.
    pub fn held(env: Env) -> i128 {
        env.storage().instance().get(&HELD).unwrap()
    }

    /// What the plan has done since it was made.
    pub fn record(env: Env) -> Record {
        record(&env)
    }

    /// What the subscriber would get back by cancelling now: all of the
    /// latest charge while it can be undone, afterwards the share of it
    /// that pays for the rest of the period, rounded up.
    pub fn refund_now(env: Env, payer: u64, number: u32) -> i128 {
        let terms = current(&env);
        let bill = bill_of(&env, payer, number);
        if !bill.held {
            return 0;
        }
        bill.amount - earned(&terms, &bill, env.ledger().timestamp())
    }

    /// What the merchant can take out now: what the merchant account holds
    /// beyond everything set aside.
    pub fn free(env: Env) -> i128 {
        let terms = current(&env);
        let held: i128 = env.storage().instance().get(&HELD).unwrap();
        let balance = berth::Client::new(&env, &terms.berth).balance(&terms.account, &terms.token);
        (balance - held).max(0)
    }

    /// When this subscription can next be billed, as a Unix time.
    pub fn due(env: Env, payer: u64, number: u32) -> Result<u64, Error> {
        let terms = current(&env);
        let sub = subscription(&env, &terms, payer, number)?;
        Ok(due_at(
            &env,
            &terms,
            &sub,
            payer,
            &bill_of(&env, payer, number),
        ))
    }

    /// Records that this paying account has begun its trial, from the start
    /// of this subscription. Anyone can call it, and a merchant calls it
    /// before serving a new subscriber: an account that leaves during the
    /// trial and subscribes again then gets no second one. The first `bill`
    /// records the same. It changes nothing for an account already seen.
    pub fn enter(env: Env, payer: u64, number: u32) -> Result<u64, Error> {
        let terms = current(&env);
        let sub = subscription(&env, &terms, payer, number)?;
        Ok(seen(&env, payer, sub.period_start).trial_from)
    }

    /// Bills one subscription the plan's price. Anyone can call this, and
    /// it does the same whoever does: nothing is taken before it is due,
    /// nothing but the price, and the subscriber's own limit still holds.
    ///
    /// A charge pays for one period. Made on time or late by less than a
    /// period, it pays for the period that began when it fell due, so a
    /// slow biller does not move the schedule. Made later than that, it
    /// pays for the period that begins now: time nobody charged for is not
    /// charged afterwards.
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
        let due = due_at(&env, &terms, &sub, payer, &bill);
        if now < due {
            return Err(Error::NotDue);
        }
        let mut held: i128 = env.storage().instance().get(&HELD).unwrap();
        // The charge before this one paid for a period that is over, so all of it is earned.
        if bill.held {
            held -= bill.amount - bill.released;
        }
        let client = berth::Client::new(&env, &terms.berth);
        // Berth refuses this if it is above what the subscriber signed, or if the subscription has ended.
        client.charge(&payer, &number, &terms.price);
        // A pause moves the period it pays for as well.
        let start = due.max(bill.paused_until);
        let known = seen(&env, payer, sub.period_start);
        bill.amount = terms.price;
        bill.at = now;
        bill.from = if now - start < terms.period {
            start
        } else {
            now
        };
        bill.held = true;
        bill.released = 0;
        bill.undoable = terms.window > 0 && known.undos < terms.max_undos;
        held += terms.price;
        // Berth keeps its fee from each charge. The merchant account must hold the difference too,
        // so that undoing or cancelling gives the subscriber back all that is theirs.
        if client.balance(&terms.account, &terms.token) < held {
            return Err(Error::FloatTooLow);
        }
        env.storage().instance().set(&HELD, &held);
        set_bill(&env, payer, number, &bill);
        let mut record = record(&env);
        record.charges += 1;
        record.charged += terms.price;
        env.storage().instance().set(&RECORD, &record);
        keep(&env);
        Billed {
            payer,
            number,
            amount: terms.price,
            undo_until: if bill.undoable {
                now + terms.window
            } else {
                now
            },
        }
        .publish(&env);
        Ok(terms.price)
    }

    /// Takes the latest charge back, all of it, and ends the subscription.
    /// Signed by the owner of the paying account, within the plan's window.
    /// A paying account can do this as often as the plan says and no
    /// more; after that it can still `cancel`.
    pub fn undo(env: Env, payer: u64, number: u32) -> Result<i128, Error> {
        let terms = current(&env);
        let bill = bill_of(&env, payer, number);
        if bill.amount == 0 || !bill.held {
            return Err(Error::NothingToUndo);
        }
        if env.ledger().timestamp() >= bill.at + terms.window {
            return Err(Error::TooLate);
        }
        if !bill.undoable {
            return Err(Error::UndoUsed);
        }
        leave(&env, &terms, payer, number, false)
    }

    /// Ends the subscription at any moment and returns what the latest
    /// charge paid for and was not used: all of it while it can be undone,
    /// afterwards the share for the rest of the period, rounded up to the
    /// subscriber's side. Signed by the owner of the paying account; the
    /// merchant is not asked. The money goes to the paying account in
    /// Berth, from where its owner can withdraw it. Returns the refund.
    pub fn cancel(env: Env, payer: u64, number: u32) -> Result<i128, Error> {
        let terms = current(&env);
        let sub = subscription(&env, &terms, payer, number)?;
        // An account that leaves inside its trial has had its trial.
        seen(&env, payer, sub.period_start);
        leave(&env, &terms, payer, number, false)
    }

    /// `cancel`, with the refund sent out of Berth to the address that owns
    /// the paying account, in the same transaction: for a subscriber whose
    /// money came from a wallet and should go back to it. Signed by that
    /// owner. Returns the refund.
    pub fn cancel_out(env: Env, payer: u64, number: u32) -> Result<i128, Error> {
        let terms = current(&env);
        let sub = subscription(&env, &terms, payer, number)?;
        seen(&env, payer, sub.period_start);
        leave(&env, &terms, payer, number, true)
    }

    /// Frees what a charge has earned so far, so the merchant can take it
    /// out: nothing while it can be undone, then a share that grows with
    /// time until the period is over. Anyone can call it; the next `bill`
    /// of the same subscription frees the rest.
    pub fn release(env: Env, payer: u64, number: u32) -> Result<(), Error> {
        let terms = current(&env);
        let now = env.ledger().timestamp();
        let bill = bill_of(&env, payer, number);
        if bill.held && bill.undoable && now < bill.at + terms.window {
            return Err(Error::TooEarly);
        }
        free_earned(&env, &terms, payer, number, bill, now);
        Ok(())
    }

    /// `release` for several subscriptions in one call. One that can still
    /// be undone is passed over.
    pub fn release_all(env: Env, subscriptions: Vec<(u64, u32)>) {
        let terms = current(&env);
        let now = env.ledger().timestamp();
        for (payer, number) in subscriptions.iter() {
            let bill = bill_of(&env, payer, number);
            free_earned(&env, &terms, payer, number, bill, now);
        }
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
        let due = due_at(&env, &terms, &sub, payer, &bill);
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
        let mut record = record(&env);
        let from = if price <= terms.price {
            if price < terms.price {
                record.price_cuts += 1;
            }
            terms.price = price;
            terms.next_price = 0;
            terms.next_from = 0;
            now
        } else {
            record.price_rises += 1;
            terms.next_price = price;
            terms.next_from = now + terms.notice;
            terms.next_from
        };
        env.storage().instance().set(&TERMS, &terms);
        env.storage().instance().set(&RECORD, &record);
        PriceAnnounced { price, from }.publish(&env);
        Ok(from)
    }

    /// Stops billing for good. Signed by the merchant. Subscribers can
    /// still undo and cancel, and the merchant can still take out what is free.
    pub fn close(env: Env) {
        let mut terms = current(&env);
        terms.merchant.require_auth();
        terms.closed = true;
        env.storage().instance().set(&TERMS, &terms);
    }

    /// Pays `amount` of the plan's income out of Berth to `to`. Signed by
    /// the merchant. Only what is not set aside can leave: a charge that can
    /// still be undone stays whole, and after that the part not yet freed.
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

fn record(env: &Env) -> Record {
    env.storage().instance().get(&RECORD).unwrap()
}

/// What the plan knows of a paying account, written down the first time it is seen.
fn seen(env: &Env, payer: u64, started: u64) -> Payer {
    let key = Key::Payer(payer);
    let known: Payer = env.storage().persistent().get(&key).unwrap_or(Payer {
        trial_from: started,
        undos: 0,
    });
    set_payer(env, payer, &known);
    known
}

fn set_payer(env: &Env, payer: u64, known: &Payer) {
    let key = Key::Payer(payer);
    env.storage().persistent().set(&key, known);
    // Kept for as long as the network lets an entry be paid ahead: it is what stops a second trial.
    let most = env.storage().max_ttl();
    env.storage()
        .persistent()
        .extend_ttl(&key, most.saturating_sub(KEEP_BELOW), most);
}

/// What the merchant has earned of a charge by `now`: nothing while it can
/// be undone, then the share of its period that has passed, rounded down.
fn earned(terms: &Terms, bill: &Bill, now: u64) -> i128 {
    if bill.undoable && now < bill.at + terms.window {
        return 0;
    }
    let elapsed = now.saturating_sub(bill.from);
    if elapsed >= terms.period {
        return bill.amount;
    }
    let (elapsed, period) = (elapsed as i128, terms.period as i128);
    // An amount too large to multiply is divided first, which only rounds further down.
    bill.amount
        .checked_mul(elapsed)
        .map(|product| product / period)
        .unwrap_or((bill.amount / period) * elapsed)
}

/// Frees for the merchant what a charge has earned and was not freed before.
fn free_earned(env: &Env, terms: &Terms, payer: u64, number: u32, mut bill: Bill, now: u64) {
    if !bill.held {
        return;
    }
    let earned = earned(terms, &bill, now);
    if earned <= bill.released {
        return;
    }
    let held: i128 = env.storage().instance().get(&HELD).unwrap();
    env.storage()
        .instance()
        .set(&HELD, &(held - (earned - bill.released)));
    bill.released = earned;
    bill.held = earned < bill.amount;
    set_bill(env, payer, number, &bill);
}

/// Ends a subscription for its subscriber: returns what the latest charge
/// has not earned, frees the rest for the merchant, and cancels in Berth.
/// With `out` the refund leaves Berth for the owner's address; otherwise it
/// goes to the paying account.
fn leave(env: &Env, terms: &Terms, payer: u64, number: u32, out: bool) -> Result<i128, Error> {
    let client = berth::Client::new(env, &terms.berth);
    let owner = client.account(&payer).ok_or(Error::NotThisPlan)?.owner;
    owner.require_auth();
    let now = env.ledger().timestamp();
    let mut bill = bill_of(env, payer, number);
    let mut refund = 0;
    if bill.held {
        let kept = earned(terms, &bill, now);
        refund = bill.amount - kept;
        if refund > 0 && out {
            client.withdraw(
                &terms.account,
                &terms.token,
                MuxedAddress::from(owner),
                &refund,
            );
        } else if refund > 0 {
            client.transfer(&terms.account, &payer, &terms.token, &refund);
        }
        let held: i128 = env.storage().instance().get(&HELD).unwrap();
        env.storage()
            .instance()
            .set(&HELD, &(held - (bill.amount - bill.released)));
        let mut record = record(env);
        record.refunded += refund;
        if bill.undoable && now < bill.at + terms.window {
            record.undone += 1;
            let mut known = seen(env, payer, now);
            known.undos += 1;
            set_payer(env, payer, &known);
            Undone {
                payer,
                number,
                amount: refund,
            }
            .publish(env);
        } else {
            if refund > 0 {
                record.cancelled += 1;
            }
            Cancelled {
                payer,
                number,
                refund,
                kept,
            }
            .publish(env);
        }
        env.storage().instance().set(&RECORD, &record);
        bill.held = false;
        bill.amount = 0;
        bill.released = 0;
        set_bill(env, payer, number, &bill);
    }
    // A subscription that has already ended in Berth stays ended; this does not fail for it.
    client.cancel_subscription(&env.current_contract_address(), &payer, &number);
    keep(env);
    Ok(refund)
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

/// The first charge of a subscription waits until the paying account's
/// trial is over, and an account has one trial, counted from the first
/// subscription the plan saw. Later charges fall due one period after the
/// start of the period the last one paid for.
fn due_at(env: &Env, terms: &Terms, sub: &berth::Subscription, payer: u64, bill: &Bill) -> u64 {
    if bill.at != 0 {
        return bill.from + terms.period;
    }
    let known: Option<Payer> = env.storage().persistent().get(&Key::Payer(payer));
    let trial_from = known.map_or(sub.period_start, |known| known.trial_from);
    sub.period_start.max(trial_from + terms.trial)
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
            released: 0,
            from: 0,
            undoable: false,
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
mod prop;
#[cfg(test)]
mod test;
