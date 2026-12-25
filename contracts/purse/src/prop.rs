//! The purse under sequences of calls nobody chose by hand.
//!
//! Each case has one wallet with two accounts, four subscriptions to two
//! shops and a plan, and up to forty calls in a random order and at random
//! times: charges of random amounts, bills of the plan, budgets set, changed
//! and removed, stopping and resuming, allowances changed, money paid in
//! ahead, leaving and enrolling again, cancelling the plan with the refund
//! sent to the wallet. After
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

const START: i128 = 1_000_000_000_000;
const PERIOD: u64 = 86_400;
const PRICE: i128 = 50_000_000;

#[derive(Clone, Debug)]
enum Call {
    Wait(u64),
    Charge(usize, i128),
    /// A charge that would take what the budget leaves, give or take one unit.
    ChargeAtTheEdge(usize, i128),
    Bill,
    SetBudget(i128, u64),
    ClearBudget,
    Stop,
    Resume,
    Approve(i128),
    PayAhead(usize, i128),
    Leave(usize),
    Enroll(usize),
    CancelPlan,
}

fn call() -> impl Strategy<Value = Call> {
    prop_oneof![
        3 => (1..PERIOD * 2).prop_map(Call::Wait),
        2 => (1..PERIOD / 3).prop_map(Call::Wait),
        8 => (0usize..3, 1i128..4 * PRICE).prop_map(|(sub, amount)| Call::Charge(sub, amount)),
        3 => (0usize..3, 1i128..5).prop_map(|(sub, amount)| Call::Charge(sub, amount)),
        5 => (0usize..3, -1i128..=1).prop_map(|(sub, by)| Call::ChargeAtTheEdge(sub, by)),
        4 => Just(Call::Bill),
        3 => (0i128..12 * PRICE, prop_oneof![Just(PERIOD), Just(3 * PERIOD), Just(PERIOD / 2)])
            .prop_map(|(limit, period)| Call::SetBudget(limit, period)),
        1 => Just(Call::ClearBudget),
        1 => Just(Call::Stop),
        2 => Just(Call::Resume),
        1 => (0i128..40 * PRICE).prop_map(Call::Approve),
        1 => (0usize..2, 1i128..3 * PRICE).prop_map(|(account, amount)| Call::PayAhead(account, amount)),
        1 => (0usize..2).prop_map(Call::Leave),
        2 => (0usize..2).prop_map(Call::Enroll),
        1 => Just(Call::CancelPlan),
    ]
}

/// The test's own count of the budget, kept apart from the contract's.
#[derive(Clone, Copy, Debug)]
struct Counted {
    limit: i128,
    period: u64,
    from: u64,
    used: i128,
}

#[derive(Debug, PartialEq)]
struct Ledgers {
    wallet: i128,
    accounts: [i128; 2],
    shops: [i128; 3],
    used: Option<i128>,
}

struct World {
    env: Env,
    berth: berth::Client<'static>,
    purse: PurseClient<'static>,
    plan: plan::Client<'static>,
    token: Address,
    wallet: Address,
    accounts: [u64; 2],
    shops: [u64; 3],
    /// Three subscriptions to the shops, as (account, number), and one to the plan.
    subs: [(usize, u32); 3],
    planned: (usize, u32),
}

impl World {
    fn new(limits: [i128; 4]) -> World {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_800_000_000);
        env.ledger().set_sequence_number(1_000);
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
        let merchant = Address::generate(&env);
        let plan = plan::Client::new(
            &env,
            &env.register(
                plan::WASM,
                (
                    berth_id.clone(),
                    token.clone(),
                    merchant.clone(),
                    PRICE,
                    PERIOD,
                    0u64,
                    PERIOD / 4,
                    0u64,
                    0u64,
                    1u32,
                ),
            ),
        );
        let shops = [
            berth.open_account(&merchant),
            berth.open_account(&merchant),
            plan.terms().account,
        ];
        let wallet = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&wallet, &START);
        let purse = PurseClient::new(&env, &env.register(Purse, (berth_id,)));
        TokenClient::new(&env, &token).approve(&wallet, &purse.address, &(20 * PRICE), &500_000);
        let accounts = [berth.open_account(&wallet), berth.open_account(&wallet)];
        for account in accounts {
            purse.enroll(&wallet, &account);
        }
        let subscribe = |account: usize, shop: usize, limit: i128| {
            berth.subscribe(
                &accounts[account],
                &berth::Terms {
                    merchant: shops[shop],
                    token: token.clone(),
                    limit,
                    period: PERIOD,
                    max_total: 0,
                    expires_at: 0,
                },
            )
        };
        let subs = [
            (0, subscribe(0, 0, limits[0])),
            (0, subscribe(0, 1, limits[1])),
            (1, subscribe(1, 0, limits[2])),
        ];
        let planned = (1, subscribe(1, 2, limits[3].max(PRICE)));
        World {
            env,
            berth,
            purse,
            plan,
            token,
            wallet,
            accounts,
            shops,
            subs,
            planned,
        }
    }

    fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }

    fn held_by(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }

    fn ledgers(&self) -> Ledgers {
        Ledgers {
            wallet: self.held_by(&self.wallet),
            accounts: self.accounts.map(|id| self.berth.balance(&id, &self.token)),
            shops: self.shops.map(|id| self.berth.balance(&id, &self.token)),
            used: self
                .purse
                .budget(&self.wallet, &self.token)
                .map(|budget| budget.used),
        }
    }
}

fn run(limits: [i128; 4], calls: List<Call>) -> Result<(), TestCaseError> {
    let w = World::new(limits);
    let mut counted: Option<Counted> = None;
    let mut stopped = false;
    for call in calls {
        let before = w.ledgers();
        let allowance = TokenClient::new(&w.env, &w.token).allowance(&w.wallet, &w.purse.address);
        // The test's count moves to the period that contains now, as time alone says.
        if let Some(count) = counted.as_mut() {
            let passed = w.now() - count.from;
            if passed >= count.period {
                count.from += passed / count.period * count.period;
                count.used = 0;
            }
        }
        // What a charge moved, when one went through: (account, amount charged, what left the wallet).
        let mut charged: Option<(usize, i128, i128)> = None;
        let mut refused = false;
        match call {
            Call::Wait(seconds) => w.env.ledger().set_timestamp(w.now() + seconds),
            Call::Charge(..) | Call::ChargeAtTheEdge(..) => {
                let (which, amount) = match call {
                    Call::Charge(which, amount) => (which, amount),
                    Call::ChargeAtTheEdge(which, by) => {
                        let left = counted.map_or(PRICE, |count| count.limit - count.used);
                        (which, (left + before.accounts[w.subs[which].0] + by).max(1))
                    }
                    _ => unreachable!(),
                };
                let (account, number) = w.subs[which];
                match w
                    .purse
                    .try_fund_and_charge(&w.accounts[account], &number, &amount)
                {
                    Ok(Ok(moved)) => charged = Some((account, amount, moved)),
                    _ => refused = true,
                }
            }
            Call::Bill => {
                let (account, number) = w.planned;
                match w
                    .purse
                    .try_fund_and_bill(&w.plan.address, &w.accounts[account], &number)
                {
                    Ok(Ok(moved)) => charged = Some((account, PRICE, moved)),
                    _ => refused = true,
                }
            }
            Call::SetBudget(limit, period) => {
                w.purse.set_budget(&w.wallet, &w.token, &limit, &period);
                counted = Some(match counted {
                    Some(count) if count.period == period => Counted { limit, ..count },
                    _ => Counted {
                        limit,
                        period,
                        from: w.now(),
                        used: 0,
                    },
                });
            }
            Call::ClearBudget => {
                w.purse.clear_budget(&w.wallet, &w.token);
                counted = None;
            }
            Call::Stop => {
                w.purse.stop(&w.wallet);
                stopped = true;
            }
            Call::Resume => {
                w.purse.resume(&w.wallet);
                stopped = false;
            }
            Call::Approve(amount) => {
                TokenClient::new(&w.env, &w.token).approve(
                    &w.wallet,
                    &w.purse.address,
                    &amount,
                    &500_000,
                );
            }
            Call::PayAhead(account, amount) => {
                w.berth
                    .deposit(&w.wallet, &w.accounts[account], &w.token, &amount);
            }
            Call::Leave(account) => {
                let _ = w.purse.try_leave(&w.wallet, &w.accounts[account]);
            }
            Call::Enroll(account) => w.purse.enroll(&w.wallet, &w.accounts[account]),
            Call::CancelPlan => {
                let (account, number) = w.planned;
                let due = w.plan.refund_now(&w.accounts[account], &number);
                if let Ok(Ok(back)) = w.plan.try_cancel_out(&w.accounts[account], &number) {
                    // What the plan gives back reaches the wallet itself, all of it, and the account keeps what it had.
                    prop_assert_eq!(back, due);
                    let after = w.ledgers();
                    prop_assert_eq!(after.wallet, before.wallet + back);
                    prop_assert_eq!(after.accounts, before.accounts);
                }
            }
        }
        let after = w.ledgers();
        // The purse holds nothing once a call has returned.
        prop_assert_eq!(w.held_by(&w.purse.address), 0);
        // A call that was refused moved nothing and used none of the budget.
        if refused {
            prop_assert_eq!(&after, &before);
        }
        if let Some((account, amount, moved)) = charged {
            // Nothing is paid from a wallet that stopped.
            prop_assert!(!stopped);
            // Exactly what the charge was short of left the wallet, and all of the charge reached the merchant.
            prop_assert_eq!(moved, (amount - before.accounts[account]).max(0));
            prop_assert_eq!(after.wallet, before.wallet - moved);
            prop_assert_eq!(
                after.accounts[account],
                before.accounts[account] + moved - amount
            );
            prop_assert_eq!(
                after.shops.iter().sum::<i128>(),
                before.shops.iter().sum::<i128>() + amount
            );
            // Never more than the allowance, and never past the budget, whichever subscription asked.
            prop_assert!(moved <= allowance);
            if let Some(count) = counted.as_mut() {
                count.used += moved;
                // A budget lowered below what was already used lets nothing more out; it takes nothing back.
                prop_assert!(moved == 0 || count.used <= count.limit);
            }
        }
        // The contract's count of the budget is the test's, also after time has passed.
        if let Some(count) = counted.as_mut() {
            let passed = w.now() - count.from;
            if passed >= count.period {
                count.from += passed / count.period * count.period;
                count.used = 0;
            }
        }
        let budget = w.purse.budget(&w.wallet, &w.token);
        prop_assert_eq!(
            budget.map(|budget| (budget.limit, budget.period, budget.from, budget.used)),
            counted.map(|count| (count.limit, count.period, count.from, count.used))
        );
        prop_assert_eq!(w.purse.stopped(&w.wallet), stopped);
    }
    Ok(())
}

/// 64 cases on every run of the tests; `BERTH_CASES=1500 cargo test -p berth-purse prop` for a longer one.
fn cases() -> u32 {
    std::env::var("BERTH_CASES")
        .ok()
        .and_then(|cases| cases.parse().ok())
        .unwrap_or(64)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn whatever_the_calls_the_wallet_pays_only_what_it_allowed(
        limits in proptest::array::uniform4(1i128..14 * PRICE),
        calls in proptest::collection::vec(call(), 1..40),
    ) {
        run(limits, calls)?;
    }
}
