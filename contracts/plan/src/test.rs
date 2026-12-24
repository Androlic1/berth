//! The plan against Berth's own code, the same bytes that are deployed.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    testutils::{MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, IntoVal, Val, Vec,
};

const PRICE: i128 = 50_000_000;
const HOUR: u64 = 3_600;
const DAY_S: u64 = 86_400;

struct Setup {
    env: Env,
    berth: berth::Client<'static>,
    plan: PlanClient<'static>,
    token: Address,
    merchant: Address,
    /// A subscriber's account, with 100 of the token in it.
    payer: u64,
    owner: Address,
}

/// A plan of 5 a day: an hour's trial, six hours to undo, three days' notice, pauses up to a week.
fn setup_with(fee_bps: u32) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_800_000_000);
    let admin = Address::generate(&env);
    let attester = Address::generate(&env);
    let berth_id = env.register(
        berth::WASM,
        (
            admin.clone(),
            vec![&env, attester],
            berth::Config {
                threshold: 1,
                maturity_ledgers: 0,
                open_registration: true,
                fee_bps,
                fee_account: 0,
            },
        ),
    );
    let berth = berth::Client::new(&env, &berth_id);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let merchant = Address::generate(&env);
    let plan_id = env.register(
        Plan,
        (
            berth_id.clone(),
            token.clone(),
            merchant.clone(),
            PRICE,
            DAY_S,
            HOUR,
            6 * HOUR,
            3 * DAY_S,
            7 * DAY_S,
        ),
    );
    let plan = PlanClient::new(&env, &plan_id);
    let owner = Address::generate(&env);
    let payer = berth.open_account(&owner);
    StellarAssetClient::new(&env, &token).mint(&owner, &1_000_000_000);
    berth.deposit(&owner, &payer, &token, &1_000_000_000);
    Setup {
        env,
        berth,
        plan,
        token,
        merchant,
        payer,
        owner,
    }
}

fn setup() -> Setup {
    setup_with(0)
}

/// The subscriber agrees to at most `limit` a day for this plan.
fn subscribe(s: &Setup, limit: i128) -> u32 {
    s.berth.subscribe(
        &s.payer,
        &berth::Terms {
            merchant: s.plan.terms().account,
            token: s.token.clone(),
            limit,
            period: DAY_S,
            max_total: 0,
            expires_at: 0,
        },
    )
}

fn later(s: &Setup, seconds: u64) {
    s.env
        .ledger()
        .set_timestamp(s.env.ledger().timestamp() + seconds);
}

fn balance(s: &Setup, id: u64) -> i128 {
    s.berth.balance(&id, &s.token)
}

#[test]
fn the_merchant_account_belongs_to_the_plan() {
    let s = setup();
    let terms = s.plan.terms();
    assert_eq!(
        s.berth.account(&terms.account).unwrap().owner,
        s.plan.address
    );
    assert_eq!(terms.price, PRICE);
    assert_eq!(terms.merchant, s.merchant);
}

#[test]
fn anyone_bills_the_price_once_a_period() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // In the trial nothing is taken.
    assert_eq!(s.plan.try_bill(&s.payer, &number), Err(Ok(Error::NotDue)));
    later(&s, HOUR);
    // Nobody signs this call: no key of the merchant's is involved.
    s.env.set_auths(&[]);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - PRICE);
    assert_eq!(balance(&s, s.plan.terms().account), PRICE);
    // The subscriber's own limit would allow a second charge today. The plan does not.
    assert_eq!(s.plan.try_bill(&s.payer, &number), Err(Ok(Error::NotDue)));
    later(&s, DAY_S - 1);
    assert_eq!(s.plan.try_bill(&s.payer, &number), Err(Ok(Error::NotDue)));
    later(&s, 1);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - 2 * PRICE);
}

#[test]
fn the_merchant_cannot_charge_past_the_plan() {
    let s = setup();
    let number = subscribe(&s, 10 * PRICE);
    later(&s, HOUR);
    // The merchant signs each of these calls itself. Berth asks the account's owner, which is the plan.
    let account = s.plan.terms().account;
    let signed = |name: &'static str, args: Vec<Val>| {
        s.env.mock_auths(&[MockAuth {
            address: &s.merchant,
            invoke: &MockAuthInvoke {
                contract: &s.berth.address,
                fn_name: name,
                args,
                sub_invokes: &[],
            },
        }]);
    };
    signed("charge", (s.payer, number, PRICE).into_val(&s.env));
    assert!(s.berth.try_charge(&s.payer, &number, &PRICE).is_err());
    signed(
        "transfer",
        (account, s.payer, s.token.clone(), 1i128).into_val(&s.env),
    );
    assert!(s
        .berth
        .try_transfer(&account, &s.payer, &s.token, &1)
        .is_err());
    signed("set_owner", (account, s.merchant.clone()).into_val(&s.env));
    assert!(s.berth.try_set_owner(&account, &s.merchant).is_err());
    // The same signature is good where the merchant does have a say: over the price.
    s.env.mock_auths(&[MockAuth {
        address: &s.merchant,
        invoke: &MockAuthInvoke {
            contract: &s.plan.address,
            fn_name: "announce_price",
            args: (PRICE - 1,).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.plan.announce_price(&(PRICE - 1));
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
}

#[test]
fn a_price_above_what_the_subscriber_signed_is_refused_by_berth() {
    let s = setup();
    let number = subscribe(&s, PRICE - 1);
    later(&s, HOUR);
    assert!(s.plan.try_bill(&s.payer, &number).is_err());
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
}

#[test]
fn the_subscriber_undoes_the_latest_charge_and_leaves() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    assert_eq!(s.plan.held(), PRICE);
    later(&s, 6 * HOUR - 1);
    assert_eq!(s.plan.undo(&s.payer, &number), PRICE);
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
    assert_eq!(balance(&s, s.plan.terms().account), 0);
    assert_eq!(s.plan.held(), 0);
    assert!(!s.berth.subscription(&s.payer, &number).unwrap().active);
    // It is over: nothing more can be billed and nothing undone twice.
    later(&s, 2 * DAY_S);
    assert!(s.plan.try_bill(&s.payer, &number).is_err());
    assert_eq!(
        s.plan.try_undo(&s.payer, &number),
        Err(Ok(Error::NothingToUndo))
    );
}

#[test]
fn only_the_subscriber_undoes() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    s.env.set_auths(&[]);
    assert!(s.plan.try_undo(&s.payer, &number).is_err());
    assert_eq!(s.plan.held(), PRICE);
}

#[test]
fn after_the_window_a_charge_stands() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, 6 * HOUR);
    assert_eq!(s.plan.try_undo(&s.payer, &number), Err(Ok(Error::TooLate)));
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - PRICE);
}

#[test]
fn the_merchant_takes_out_only_what_can_no_longer_be_undone() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    let wallet = Address::generate(&s.env);
    let to = MuxedAddress::from(wallet.clone());
    assert_eq!(s.plan.try_pay_out(&to, &PRICE), Err(Ok(Error::HeldBack)));
    assert_eq!(
        s.plan.try_release(&s.payer, &number),
        Err(Ok(Error::TooEarly))
    );
    later(&s, 6 * HOUR);
    // Anyone can free a charge whose window has passed.
    s.plan.release(&s.payer, &number);
    assert_eq!(s.plan.held(), 0);
    assert_eq!(
        s.plan.try_pay_out(&to, &(PRICE + 1)),
        Err(Ok(Error::HeldBack))
    );
    s.plan.pay_out(&to, &PRICE);
    assert_eq!(TokenClient::new(&s.env, &s.token).balance(&wallet), PRICE);
}

#[test]
fn only_the_merchant_takes_income_out() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, DAY_S);
    s.plan.release(&s.payer, &number);
    s.env.set_auths(&[]);
    let to = MuxedAddress::from(Address::generate(&s.env));
    assert!(s.plan.try_pay_out(&to, &1).is_err());
    assert!(s.plan.try_announce_price(&1).is_err());
    assert!(s.plan.try_close().is_err());
}

#[test]
fn the_next_bill_frees_the_charge_before_it() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, DAY_S);
    s.plan.bill(&s.payer, &number);
    // One charge is held, the newer one; the older is the merchant's.
    assert_eq!(s.plan.held(), PRICE);
    let to = MuxedAddress::from(Address::generate(&s.env));
    s.plan.pay_out(&to, &PRICE);
    assert_eq!(s.plan.try_pay_out(&to, &1), Err(Ok(Error::HeldBack)));
}

#[test]
fn a_higher_price_waits_out_the_notice() {
    let s = setup();
    let number = subscribe(&s, 3 * PRICE);
    later(&s, HOUR);
    let from = s.plan.announce_price(&(2 * PRICE));
    assert_eq!(from, s.env.ledger().timestamp() + 3 * DAY_S);
    // Charged at once, the subscriber still pays the old price.
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    assert_eq!(s.plan.terms().next_price, 2 * PRICE);
    later(&s, DAY_S);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    later(&s, DAY_S);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    // Three days after the announcement the new price is the price.
    later(&s, DAY_S);
    assert_eq!(s.plan.terms().price, 2 * PRICE);
    assert_eq!(s.plan.bill(&s.payer, &number), 2 * PRICE);
}

#[test]
fn a_lower_price_holds_at_once() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.announce_price(&(PRICE / 2));
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE / 2);
}

#[test]
fn a_raised_price_above_the_subscribers_limit_takes_nothing() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    s.plan.announce_price(&(2 * PRICE));
    later(&s, 3 * DAY_S);
    assert!(s.plan.try_bill(&s.payer, &number).is_err());
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
}

#[test]
fn a_paused_subscription_is_not_billed() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    let until = s.env.ledger().timestamp() + 2 * DAY_S;
    s.plan.pause(&s.payer, &number, &until);
    later(&s, DAY_S);
    assert_eq!(s.plan.try_bill(&s.payer, &number), Err(Ok(Error::Paused)));
    later(&s, DAY_S);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    // A pause can be ended early, and cannot run past the plan's longest pause after the next charge falls due.
    let due = s.env.ledger().timestamp() + DAY_S;
    assert_eq!(
        s.plan.try_pause(&s.payer, &number, &(due + 7 * DAY_S + 1)),
        Err(Ok(Error::PauseTooLong))
    );
    s.plan.pause(&s.payer, &number, &(due + 7 * DAY_S));
    s.plan.pause(&s.payer, &number, &0);
    later(&s, DAY_S);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
}

#[test]
fn pausing_again_and_again_does_not_put_a_charge_off_for_longer() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    let due = s.env.ledger().timestamp() + DAY_S;
    // The longest pause, taken in full.
    s.plan.pause(&s.payer, &number, &(due + 7 * DAY_S));
    // Days later, a new pause counted from that day would reach further; it is counted from the due day.
    later(&s, 6 * DAY_S);
    let now = s.env.ledger().timestamp();
    assert_eq!(
        s.plan.try_pause(&s.payer, &number, &(now + 7 * DAY_S)),
        Err(Ok(Error::PauseTooLong))
    );
    assert_eq!(
        s.plan.try_pause(&s.payer, &number, &(due + 7 * DAY_S + 1)),
        Err(Ok(Error::PauseTooLong))
    );
    // Once the pause is over the charge is made, and nothing the subscriber signs can stop it.
    later(&s, 2 * DAY_S + 1);
    let now = s.env.ledger().timestamp();
    assert_eq!(
        s.plan.try_pause(&s.payer, &number, &(now + 1)),
        Err(Ok(Error::PauseTooLong))
    );
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
    // The charge opens a new period, and with it room for one more pause.
    let now = s.env.ledger().timestamp();
    s.plan.pause(&s.payer, &number, &(now + DAY_S + 7 * DAY_S));
}

#[test]
fn only_the_subscriber_pauses() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    s.env.set_auths(&[]);
    let until = s.env.ledger().timestamp() + DAY_S;
    assert!(s.plan.try_pause(&s.payer, &number, &until).is_err());
}

#[test]
fn a_subscription_to_someone_else_is_not_this_plans() {
    let s = setup();
    let other = s.berth.open_account(&Address::generate(&s.env));
    let number = s.berth.subscribe(
        &s.payer,
        &berth::Terms {
            merchant: other,
            token: s.token.clone(),
            limit: PRICE,
            period: DAY_S,
            max_total: 0,
            expires_at: 0,
        },
    );
    later(&s, DAY_S);
    assert_eq!(
        s.plan.try_bill(&s.payer, &number),
        Err(Ok(Error::NotThisPlan))
    );
    assert_eq!(s.plan.try_bill(&s.payer, &99), Err(Ok(Error::NotThisPlan)));
}

#[test]
fn a_closed_plan_bills_nobody_and_still_gives_back() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    s.plan.close();
    later(&s, HOUR);
    assert_eq!(s.plan.undo(&s.payer, &number), PRICE);
    let again = subscribe(&s, PRICE);
    later(&s, DAY_S);
    assert_eq!(s.plan.try_bill(&s.payer, &again), Err(Ok(Error::Closed)));
}

#[test]
fn with_a_fee_in_berth_an_undo_still_returns_all_of_it() {
    // Berth keeps 1% of each charge, so the merchant account receives less than the price.
    let s = setup_with(100);
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    // With nothing of its own in the account the merchant could not give the whole price back: no charge.
    assert_eq!(
        s.plan.try_bill(&s.payer, &number),
        Err(Ok(Error::FloatTooLow))
    );
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
    // The merchant puts the fee's worth in, and the charge goes through.
    StellarAssetClient::new(&s.env, &s.token).mint(&s.merchant, &PRICE);
    let account = s.plan.terms().account;
    s.berth
        .deposit(&s.merchant, &account, &s.token, &(PRICE / 100));
    s.plan.bill(&s.payer, &number);
    assert_eq!(balance(&s, account), PRICE);
    assert_eq!(s.plan.undo(&s.payer, &number), PRICE);
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
}

#[test]
fn terms_that_make_no_sense_are_refused() {
    let s = setup();
    let make = |price: i128, period: u64, window: u64| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            s.env.register(
                Plan,
                (
                    s.berth.address.clone(),
                    s.token.clone(),
                    s.merchant.clone(),
                    price,
                    period,
                    0u64,
                    window,
                    0u64,
                    0u64,
                ),
            )
        }))
        .is_ok()
    };
    assert!(!make(0, DAY_S, 0));
    assert!(!make(PRICE, 0, 0));
    assert!(!make(PRICE, DAY_S, DAY_S + 1));
    assert!(make(PRICE, DAY_S, DAY_S));
}

#[test]
fn with_no_window_nothing_is_held() {
    let s = setup();
    let plan = PlanClient::new(
        &s.env,
        &s.env.register(
            Plan,
            (
                s.berth.address.clone(),
                s.token.clone(),
                s.merchant.clone(),
                PRICE,
                DAY_S,
                0u64,
                0u64,
                0u64,
                0u64,
            ),
        ),
    );
    let number = s.berth.subscribe(
        &s.payer,
        &berth::Terms {
            merchant: plan.terms().account,
            token: s.token.clone(),
            limit: PRICE,
            period: DAY_S,
            max_total: 0,
            expires_at: 0,
        },
    );
    plan.bill(&s.payer, &number);
    assert_eq!(plan.held(), 0);
    assert_eq!(
        plan.try_undo(&s.payer, &number),
        Err(Ok(Error::NothingToUndo))
    );
    plan.pay_out(MuxedAddress::from(s.owner.clone()), &PRICE);
}
