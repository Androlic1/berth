//! The plan under sequences of calls nobody chose by hand.
//!
//! Each case makes a plan with terms drawn at random, three subscribers, and
//! up to forty calls in a random order and at random times: subscribing,
//! billing, undoing, cancelling, freeing, taking income out, changing the
//! price, pausing, and cancelling in Berth behind the plan's back. After
//! every call the properties below are checked against the ledger.
extern crate std;

use super::*;
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env,
};
use std::{vec, vec::Vec as List};

const DEPOSIT: i128 = 1_000_000_000_000;

#[derive(Clone, Debug)]
enum Call {
    Wait(u64),
    Subscribe(usize, u8),
    Enter(usize),
    Bill(usize),
    Undo(usize),
    /// Cancels; with `true` the refund goes out to the owner's wallet.
    Cancel(usize, bool),
    CancelInBerth(usize),
    Release(usize),
    ReleaseAll,
    PayOut(u8),
    Price(i128),
    Pause(usize, u64),
}

/// Mostly the first subscriber, so that one subscription sees long runs of calls.
fn who() -> impl Strategy<Value = usize> {
    prop_oneof![3 => Just(0usize), 1 => 1usize..3]
}

fn call(period: u64) -> impl Strategy<Value = Call> {
    prop_oneof![
        4 => (1..period * 2).prop_map(Call::Wait),
        2 => (1..period / 4 + 2).prop_map(Call::Wait),
        3 => (period / 2..period + 1).prop_map(Call::Wait),
        3 => (who(), 1u8..4).prop_map(|(who, times)| Call::Subscribe(who, times)),
        1 => who().prop_map(Call::Enter),
        12 => who().prop_map(Call::Bill),
        2 => who().prop_map(Call::Undo),
        3 => (who(), any::<bool>()).prop_map(|(who, out)| Call::Cancel(who, out)),
        1 => who().prop_map(Call::CancelInBerth),
        3 => who().prop_map(Call::Release),
        2 => Just(Call::ReleaseAll),
        3 => (1u8..=100).prop_map(Call::PayOut),
        1 => (1i128..2_000_000_000).prop_map(Call::Price),
        1 => (who(), 0..period * 3).prop_map(|(who, secs)| Call::Pause(who, secs)),
    ]
}

#[derive(Clone, Debug)]
struct Case {
    price: i128,
    period: u64,
    trial: u64,
    window: u64,
    notice: u64,
    max_pause: u64,
    max_undos: u32,
    calls: List<Call>,
}

fn case() -> impl Strategy<Value = Case> {
    (
        prop_oneof![1i128..1_000, 1i128..2_000_000_000],
        prop_oneof![Just(7u64), Just(600u64), Just(86_400u64), 2u64..5_000],
        0u64..3,
        0u64..=100,
        0u64..3,
        0u64..3,
        0u32..4,
    )
        .prop_flat_map(|(price, period, trial, window, notice, pause, max_undos)| {
            proptest::collection::vec(call(period), 1..40).prop_map(move |calls| Case {
                price,
                period,
                trial: trial * period / 2,
                window: period * window / 100,
                notice: notice * period,
                max_pause: pause * period,
                max_undos,
                calls,
            })
        })
}

/// What the test keeps about one subscriber's current subscription.
#[derive(Clone, Copy)]
struct Sub {
    number: u32,
    started: u64,
    charges: u64,
    /// When the first period it paid for began, and the latest.
    first: u64,
    latest: u64,
}

/// Everything on the ledger a call could change.
#[derive(Debug, PartialEq)]
struct Ledgers {
    payers: [i128; 3],
    merchant: i128,
    held: i128,
    out: i128,
    /// What the subscribers' own wallets hold, outside Berth.
    wallets: i128,
    record: Record,
}

struct World {
    env: Env,
    berth: berth::Client<'static>,
    plan: PlanClient<'static>,
    token: Address,
    account: u64,
    payers: [u64; 3],
    owners: [Address; 3],
    till: Address,
}

impl World {
    fn new(case: &Case) -> World {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_800_000_000);
        let admin = Address::generate(&env);
        let berth_id = env.register(
            berth::WASM,
            (
                admin.clone(),
                soroban_sdk::vec![&env, admin],
                berth::Config {
                    threshold: 1,
                    maturity_ledgers: 0,
                    open_registration: true,
                    fee_bps: 0,
                    fee_account: 0,
                },
            ),
        );
        let berth = berth::Client::new(&env, &berth_id);
        let token = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let plan = PlanClient::new(
            &env,
            &env.register(
                Plan,
                (
                    berth_id,
                    token.clone(),
                    Address::generate(&env),
                    case.price,
                    case.period,
                    case.trial,
                    case.window,
                    case.notice,
                    case.max_pause,
                    case.max_undos,
                ),
            ),
        );
        let owners = [0, 1, 2].map(|_| Address::generate(&env));
        let payers = [0, 1, 2].map(|index: usize| {
            let owner = &owners[index];
            let id = berth.open_account(owner);
            StellarAssetClient::new(&env, &token).mint(owner, &DEPOSIT);
            berth.deposit(owner, &id, &token, &DEPOSIT);
            id
        });
        World {
            account: plan.terms().account,
            till: Address::generate(&env),
            env,
            berth,
            plan,
            token,
            payers,
            owners,
        }
    }

    fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }

    fn ledgers(&self) -> Ledgers {
        Ledgers {
            payers: self.payers.map(|id| self.berth.balance(&id, &self.token)),
            merchant: self.berth.balance(&self.account, &self.token),
            held: self.plan.held(),
            out: TokenClient::new(&self.env, &self.token).balance(&self.till),
            wallets: self
                .owners
                .iter()
                .map(|owner| TokenClient::new(&self.env, &self.token).balance(owner))
                .sum(),
            record: self.plan.record(),
        }
    }

    /// What the merchant has not yet earned of one subscription's latest
    /// charge, worked out here from the time alone.
    fn unearned(&self, payer: u64, number: u32) -> i128 {
        let terms = self.plan.terms();
        let bill = self.plan.bill_of(&payer, &number);
        if !bill.held {
            return 0;
        }
        if bill.undoable && self.now() < bill.at + terms.window {
            return bill.amount;
        }
        let passed = (self.now() - bill.from).min(terms.period) as i128;
        bill.amount - bill.amount * passed / terms.period as i128
    }
}

fn run(case: Case) -> Result<(), TestCaseError> {
    let w = World::new(&case);
    let mut subs: [Option<Sub>; 3] = [None; 3];
    // Every subscription there ever was, for the checks that span all of them.
    let mut all: List<(u64, Sub)> = List::new();
    let mut top_price = case.price;
    let mut counted = (0u32, 0i128, 0i128);
    for call in case.calls.iter().cloned() {
        let before = w.ledgers();
        let mut failed = false;
        match call {
            Call::Wait(seconds) => w.env.ledger().set_timestamp(w.now() + seconds),
            Call::Subscribe(who, times) => {
                let number = w.berth.subscribe(
                    &w.payers[who],
                    &berth::Terms {
                        merchant: w.account,
                        token: w.token.clone(),
                        limit: case.price * times as i128,
                        period: case.period,
                        max_total: 0,
                        expires_at: 0,
                    },
                );
                let sub = Sub {
                    number,
                    started: w.now(),
                    charges: 0,
                    first: 0,
                    latest: 0,
                };
                subs[who] = Some(sub);
                all.push((w.payers[who], sub));
            }
            Call::Enter(who) => {
                if let Some(sub) = subs[who] {
                    w.plan.enter(&w.payers[who], &sub.number);
                }
            }
            Call::Bill(who) => {
                if let Some(sub) = subs[who].as_mut() {
                    let price = w.plan.terms().price;
                    match w.plan.try_bill(&w.payers[who], &sub.number) {
                        Ok(Ok(taken)) => {
                            // Nothing but the price in force, and never above a price that was announced.
                            prop_assert_eq!(taken, price);
                            prop_assert!(taken <= top_price);
                            prop_assert_eq!(
                                w.berth.balance(&w.payers[who], &w.token),
                                before.payers[who] - price
                            );
                            counted.0 += 1;
                            counted.1 += taken;
                            // Each charge pays for one period that contains the moment it was made,
                            // and no two charges of a subscription pay for the same time.
                            let from = w.plan.bill_of(&w.payers[who], &sub.number).from;
                            prop_assert!(from <= w.now() && w.now() - from < case.period);
                            if sub.charges == 0 {
                                prop_assert!(from >= sub.started);
                                sub.first = from;
                            } else {
                                prop_assert!(from >= sub.latest + case.period);
                            }
                            sub.latest = from;
                            sub.charges += 1;
                            let (payer, number) = (w.payers[who], sub.number);
                            let mine = all
                                .iter_mut()
                                .find(|(of, kept)| *of == payer && kept.number == number);
                            if let Some((_, kept)) = mine {
                                *kept = *sub;
                            }
                        }
                        _ => failed = true,
                    }
                }
            }
            Call::Undo(who) => {
                if let Some(sub) = subs[who] {
                    let amount = w.plan.bill_of(&w.payers[who], &sub.number).amount;
                    match w.plan.try_undo(&w.payers[who], &sub.number) {
                        Ok(Ok(back)) => {
                            // An undo returns the whole charge.
                            prop_assert_eq!(back, amount);
                            counted.2 += back;
                        }
                        _ => failed = true,
                    }
                }
            }
            Call::Cancel(who, out) => {
                if let Some(sub) = subs[who] {
                    let payer = w.payers[who];
                    let expected = w.plan.refund_now(&payer, &sub.number);
                    let unearned = w.unearned(payer, sub.number);
                    let cancelled = if out {
                        w.plan.try_cancel_out(&payer, &sub.number)
                    } else {
                        w.plan.try_cancel(&payer, &sub.number)
                    };
                    match cancelled {
                        Ok(Ok(back)) => {
                            // What the page showed is what came back, and it is the unused share, rounded up.
                            prop_assert_eq!(back, expected);
                            prop_assert_eq!(back, unearned);
                            // It is in the paying account, or in the owner's wallet when that was asked.
                            let in_wallets = w.ledgers().wallets;
                            prop_assert_eq!(
                                w.berth.balance(&payer, &w.token) + in_wallets,
                                before.payers[who] + before.wallets + back
                            );
                            prop_assert_eq!(in_wallets > before.wallets, out && back > 0);
                            prop_assert!(
                                !w.berth.subscription(&payer, &sub.number).unwrap().active
                            );
                            counted.2 += back;
                        }
                        _ => failed = true,
                    }
                }
            }
            Call::CancelInBerth(who) => {
                if let Some(sub) = subs[who] {
                    w.berth
                        .cancel_subscription(&w.plan.address, &w.payers[who], &sub.number);
                }
            }
            Call::Release(who) => {
                if let Some(sub) = subs[who] {
                    failed = !matches!(w.plan.try_release(&w.payers[who], &sub.number), Ok(Ok(())));
                }
            }
            Call::ReleaseAll => {
                let mut list = soroban_sdk::Vec::new(&w.env);
                for (payer, sub) in all.iter() {
                    list.push_back((*payer, sub.number));
                }
                w.plan.release_all(&list);
                // With every charge freed as far as time allows, what the merchant can take is exactly what was earned.
                let unearned: i128 = all
                    .iter()
                    .map(|(payer, sub)| w.unearned(*payer, sub.number))
                    .sum();
                let after = w.ledgers();
                prop_assert_eq!(after.held, unearned);
                prop_assert_eq!(
                    w.plan.free() + after.out,
                    after.record.charged - after.record.refunded - unearned
                );
            }
            Call::PayOut(percent) => {
                let free = w.plan.free();
                let to = MuxedAddress::from(w.till.clone());
                // One unit above what is free never leaves.
                prop_assert!(w.plan.try_pay_out(&to, &(free + 1)).is_err());
                let amount = free * percent as i128 / 100;
                if amount > 0 {
                    w.plan.pay_out(&to, &amount);
                    prop_assert_eq!(w.ledgers().out, before.out + amount);
                } else {
                    prop_assert!(w.plan.try_pay_out(&to, &amount).is_err());
                }
            }
            Call::Price(price) => {
                let old = w.plan.terms();
                let from = w.plan.announce_price(&price);
                top_price = top_price.max(price);
                if price > old.price {
                    // A higher price is not in force before its notice is over.
                    prop_assert_eq!(from, w.now() + case.notice);
                    if case.notice > 0 {
                        prop_assert_eq!(w.plan.terms().price, old.price);
                    }
                }
            }
            Call::Pause(who, seconds) => {
                if let Some(sub) = subs[who] {
                    let until = w.now() + seconds;
                    failed = !matches!(
                        w.plan.try_pause(&w.payers[who], &sub.number, &until),
                        Ok(Ok(()))
                    );
                }
            }
        }
        let after = w.ledgers();
        // A call that was refused moved nothing and changed no count.
        if failed {
            prop_assert_eq!(&after, &before);
        }
        // Everything set aside for subscribers is in the merchant account.
        prop_assert!(after.held >= 0);
        prop_assert!(after.merchant >= after.held);
        // No money appears or disappears.
        prop_assert_eq!(
            after.payers.iter().sum::<i128>() + after.wallets + after.merchant + after.out,
            3 * DEPOSIT
        );
        // What was charged is what was returned plus what the merchant has or took.
        prop_assert_eq!(
            after.record.charged,
            after.record.refunded + after.merchant + after.out
        );
        // The plan's own counts are the calls that went through.
        prop_assert_eq!(
            (
                after.record.charges,
                after.record.charged,
                after.record.refunded
            ),
            counted
        );
        // What the merchant took or can take is never more than the price times the periods that have passed
        // since each subscription's first paid period began, counted to the second.
        let most: i128 = all
            .iter()
            .filter(|(_, sub)| sub.charges > 0)
            .map(|(_, sub)| {
                let passed = (w.now() - sub.first) as i128;
                (top_price * passed + case.period as i128 - 1) / case.period as i128
            })
            .sum();
        prop_assert!(after.out + (after.merchant - after.held) <= most);
    }
    Ok(())
}

/// 64 cases on every run of the tests; `BERTH_CASES=1500 cargo test -p berth-plan prop` for a longer one.
fn cases() -> u32 {
    std::env::var("BERTH_CASES")
        .ok()
        .and_then(|cases| cases.parse().ok())
        .unwrap_or(64)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn whatever_the_calls_the_plan_keeps_its_promises(case in case()) {
        run(case)?;
    }
}
