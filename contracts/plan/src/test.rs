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
            3u32,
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
fn the_merchant_takes_out_only_what_was_earned() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    let wallet = Address::generate(&s.env);
    let to = MuxedAddress::from(wallet.clone());
    assert_eq!(s.plan.free(), 0);
    assert_eq!(s.plan.try_pay_out(&to, &1), Err(Ok(Error::HeldBack)));
    assert_eq!(
        s.plan.try_release(&s.payer, &number),
        Err(Ok(Error::TooEarly))
    );
    later(&s, 6 * HOUR);
    // The window is over: six hours of the day are earned, and anyone can free them.
    s.plan.release(&s.payer, &number);
    assert_eq!(s.plan.held(), PRICE - PRICE / 4);
    assert_eq!(s.plan.free(), PRICE / 4);
    assert_eq!(
        s.plan.try_pay_out(&to, &(PRICE / 4 + 1)),
        Err(Ok(Error::HeldBack))
    );
    s.plan.pay_out(&to, &(PRICE / 4));
    // Twelve hours in, half is earned; a quarter was taken, so a quarter is free.
    later(&s, 6 * HOUR);
    s.plan.release(&s.payer, &number);
    assert_eq!(s.plan.free(), PRICE / 4);
    // When the day is over all of it is.
    later(&s, 12 * HOUR);
    s.plan.release(&s.payer, &number);
    assert_eq!(s.plan.held(), 0);
    assert!(!s.plan.bill_of(&s.payer, &number).held);
    s.plan.pay_out(&to, &(PRICE - PRICE / 4));
    assert_eq!(TokenClient::new(&s.env, &s.token).balance(&wallet), PRICE);
    assert_eq!(s.plan.free(), 0);
}

#[test]
fn cancelling_mid_period_returns_the_unused_share() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    // Nine hours of twenty-four are used.
    later(&s, 9 * HOUR);
    let kept = PRICE * 9 / 24;
    assert_eq!(s.plan.refund_now(&s.payer, &number), PRICE - kept);
    assert_eq!(s.plan.cancel(&s.payer, &number), PRICE - kept);
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - kept);
    assert!(!s.berth.subscription(&s.payer, &number).unwrap().active);
    // What is left is the merchant's, all of it free, and nothing is set aside any more.
    assert_eq!(s.plan.held(), 0);
    assert_eq!(s.plan.free(), kept);
    // Asked again it returns nothing more.
    assert_eq!(s.plan.cancel(&s.payer, &number), 0);
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - kept);
    assert!(s.plan.try_bill(&s.payer, &number).is_err());
}

#[test]
fn a_share_that_does_not_divide_is_rounded_to_the_subscribers_side() {
    let s = setup();
    s.plan.announce_price(&7);
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    // Ten hours of twenty-four of 7 units: 2.9 earned, so the merchant keeps 2 and 5 go back.
    later(&s, 10 * HOUR);
    assert_eq!(s.plan.cancel(&s.payer, &number), 5);
    assert_eq!(s.plan.free(), 2);
}

#[test]
fn cancelling_within_the_window_returns_everything() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, 5 * HOUR);
    assert_eq!(s.plan.refund_now(&s.payer, &number), PRICE);
    assert_eq!(s.plan.cancel(&s.payer, &number), PRICE);
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
    let record = s.plan.record();
    assert_eq!((record.undone, record.cancelled), (1, 0));
}

#[test]
fn cancelling_after_the_period_or_before_a_charge_returns_nothing() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    // In the trial nothing was charged.
    assert_eq!(s.plan.cancel(&s.payer, &number), 0);
    // Leaving that way used the trial up: the next subscription waits only for what was left of it.
    let number = subscribe(&s, PRICE);
    assert_eq!(s.plan.try_bill(&s.payer, &number), Err(Ok(Error::NotDue)));
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, DAY_S + 5);
    assert_eq!(s.plan.cancel(&s.payer, &number), 0);
    assert_eq!(s.plan.held(), 0);
    assert_eq!(s.plan.free(), PRICE);
}

#[test]
fn only_the_subscriber_cancels() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, 9 * HOUR);
    s.env.set_auths(&[]);
    assert!(s.plan.try_cancel(&s.payer, &number).is_err());
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - PRICE);
}

#[test]
fn a_subscription_ended_in_berth_still_gets_its_share_back() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, 8 * HOUR);
    s.berth.cancel_subscription(&s.owner, &s.payer, &number);
    later(&s, 4 * HOUR);
    assert_eq!(s.plan.cancel(&s.payer, &number), PRICE / 2);
}

#[test]
fn with_a_fee_in_berth_a_cancellation_still_returns_the_whole_share() {
    let s = setup_with(100);
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    StellarAssetClient::new(&s.env, &s.token).mint(&s.merchant, &PRICE);
    let account = s.plan.terms().account;
    s.berth
        .deposit(&s.merchant, &account, &s.token, &(PRICE / 100));
    s.plan.bill(&s.payer, &number);
    later(&s, 12 * HOUR);
    assert_eq!(s.plan.cancel(&s.payer, &number), PRICE / 2);
    // The merchant earned half the price and paid Berth's fee on the whole charge out of its own.
    assert_eq!(balance(&s, account), PRICE / 2);
    assert_eq!(s.plan.free(), PRICE / 2);
}

#[test]
fn a_price_change_does_not_change_what_a_charge_gives_back() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    s.plan.announce_price(&(PRICE / 5));
    later(&s, 12 * HOUR);
    // Half of what was charged, not half of today's price.
    assert_eq!(s.plan.cancel(&s.payer, &number), PRICE / 2);
}

#[test]
fn a_paying_account_gets_one_trial() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    // The merchant notes the new subscriber before serving it; anyone can.
    let started = s.env.ledger().timestamp();
    assert_eq!(s.plan.enter(&s.payer, &number), started);
    later(&s, HOUR / 2);
    // It leaves inside the trial, in Berth, without a word to the plan, and comes back.
    s.berth.cancel_subscription(&s.owner, &s.payer, &number);
    let again = subscribe(&s, PRICE);
    assert_eq!(s.plan.enter(&s.payer, &again), started);
    assert_eq!(s.plan.due(&s.payer, &again), started + HOUR);
    assert_eq!(s.plan.try_bill(&s.payer, &again), Err(Ok(Error::NotDue)));
    later(&s, HOUR / 2);
    // The hour that began with the first subscription is over: no second one.
    assert_eq!(s.plan.bill(&s.payer, &again), PRICE);
    // A third subscription, long after, is due at once.
    later(&s, 3 * DAY_S);
    s.plan.cancel(&s.payer, &again);
    let third = subscribe(&s, PRICE);
    assert_eq!(s.plan.bill(&s.payer, &third), PRICE);
}

#[test]
fn the_first_bill_alone_also_ends_the_trial_for_good() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    assert_eq!(s.plan.undo(&s.payer, &number), PRICE);
    let again = subscribe(&s, PRICE);
    // No new hour of trial: the charge is due at once.
    assert_eq!(s.plan.bill(&s.payer, &again), PRICE);
}

#[test]
fn a_paying_account_undoes_only_as_often_as_the_plan_allows() {
    let s = setup();
    // The plan allows three.
    for _ in 0..3 {
        let number = subscribe(&s, PRICE);
        later(&s, HOUR);
        s.plan.bill(&s.payer, &number);
        assert_eq!(s.plan.undo(&s.payer, &number), PRICE);
    }
    assert_eq!(s.plan.payer(&s.payer).unwrap().undos, 3);
    assert_eq!(balance(&s, s.payer), 1_000_000_000);
    let number = subscribe(&s, PRICE);
    s.plan.bill(&s.payer, &number);
    later(&s, 3 * HOUR);
    assert_eq!(s.plan.try_undo(&s.payer, &number), Err(Ok(Error::UndoUsed)));
    // The charge is earned by time from its first second, and the merchant need not wait for a window.
    s.plan.release(&s.payer, &number);
    assert_eq!(s.plan.free(), PRICE / 8);
    // Cancelling still returns the unused share.
    assert_eq!(s.plan.cancel(&s.payer, &number), PRICE - PRICE / 8);
    let record = s.plan.record();
    assert_eq!((record.undone, record.cancelled), (3, 1));
}

#[test]
fn a_late_bill_does_not_move_the_schedule() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    let first = s.env.ledger().timestamp();
    s.plan.bill(&s.payer, &number);
    // The biller comes five hours late.
    later(&s, DAY_S + 5 * HOUR);
    s.plan.bill(&s.payer, &number);
    let bill = s.plan.bill_of(&s.payer, &number);
    assert_eq!(bill.from, first + DAY_S);
    assert_eq!(s.plan.due(&s.payer, &number), first + 2 * DAY_S);
    // The window to undo counts from the charge itself.
    later(&s, 5 * HOUR);
    assert_eq!(s.plan.refund_now(&s.payer, &number), PRICE);
    // After it, the share returned counts from the day the charge fell due: ten hours are used.
    later(&s, HOUR + 1);
    assert_eq!(
        s.plan.refund_now(&s.payer, &number),
        PRICE - PRICE * (11 * HOUR as i128 + 1) / DAY_S as i128
    );
    // Nineteen hours after the late charge the next one is due, a day after the last fell due.
    later(&s, 13 * HOUR - 1);
    assert_eq!(s.plan.bill(&s.payer, &number), PRICE);
}

#[test]
fn time_nobody_charged_for_is_not_charged_afterwards() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    // Nobody bills for ten days.
    later(&s, 10 * DAY_S);
    s.plan.bill(&s.payer, &number);
    let now = s.env.ledger().timestamp();
    assert_eq!(s.plan.bill_of(&s.payer, &number).from, now);
    // One charge, not ten: the next is due a day from now.
    assert_eq!(s.plan.try_bill(&s.payer, &number), Err(Ok(Error::NotDue)));
    assert_eq!(s.plan.due(&s.payer, &number), now + DAY_S);
}

#[test]
fn the_plan_counts_what_it_did_and_nobody_can_write_the_count() {
    let s = setup();
    let since = s.env.ledger().timestamp();
    assert_eq!(
        s.plan.record(),
        Record {
            since,
            charges: 0,
            charged: 0,
            undone: 0,
            cancelled: 0,
            refunded: 0,
            price_rises: 0,
            price_cuts: 0,
        }
    );
    let number = subscribe(&s, 2 * PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, DAY_S);
    s.plan.bill(&s.payer, &number);
    later(&s, 12 * HOUR);
    s.plan.cancel(&s.payer, &number);
    let other = subscribe(&s, 2 * PRICE);
    s.plan.bill(&s.payer, &other);
    s.plan.undo(&s.payer, &other);
    s.plan.announce_price(&(PRICE + 1));
    s.plan.announce_price(&(PRICE + 1));
    s.plan.announce_price(&(PRICE - 1));
    // Announcing the price that already stands is no change.
    s.plan.announce_price(&(PRICE - 1));
    assert_eq!(
        s.plan.record(),
        Record {
            since,
            charges: 3,
            charged: 3 * PRICE,
            undone: 1,
            cancelled: 1,
            refunded: PRICE + PRICE / 2,
            price_rises: 2,
            price_cuts: 1,
        }
    );
}

#[test]
fn several_charges_are_freed_in_one_call() {
    let s = setup();
    let a = subscribe(&s, PRICE);
    let b = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &a);
    s.plan.bill(&s.payer, &b);
    assert_eq!(s.plan.held(), 2 * PRICE);
    // Inside the window nothing is freed, and the call does not fail for it.
    s.plan
        .release_all(&vec![&s.env, (s.payer, a), (s.payer, b)]);
    assert_eq!(s.plan.held(), 2 * PRICE);
    later(&s, 12 * HOUR);
    s.plan
        .release_all(&vec![&s.env, (s.payer, a), (s.payer, b), (s.payer, 99)]);
    assert_eq!(s.plan.held(), PRICE);
    assert_eq!(s.plan.free(), PRICE);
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
    s.plan
        .pause(&s.payer, &number, &(now - 1 + DAY_S + 7 * DAY_S));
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
                    1u32,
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
fn with_no_window_a_charge_is_earned_by_time_from_its_first_second() {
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
                1u32,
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
    // Nothing can be undone, and the charge is still earned only as its day passes.
    assert_eq!(plan.held(), PRICE);
    assert_eq!(plan.try_undo(&s.payer, &number), Err(Ok(Error::TooLate)));
    let to = MuxedAddress::from(s.owner.clone());
    assert_eq!(plan.try_pay_out(&to, &1), Err(Ok(Error::HeldBack)));
    later(&s, 6 * HOUR);
    plan.release(&s.payer, &number);
    plan.pay_out(&to, &(PRICE / 4));
    assert_eq!(plan.cancel(&s.payer, &number), PRICE - PRICE / 4);
}

#[test]
fn a_cancellation_can_send_the_share_straight_to_the_owners_wallet() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    later(&s, HOUR);
    s.plan.bill(&s.payer, &number);
    later(&s, 12 * HOUR);
    let token = TokenClient::new(&s.env, &s.token);
    let before = token.balance(&s.owner);
    assert_eq!(s.plan.cancel_out(&s.payer, &number), PRICE / 2);
    // The share is in the wallet, out of Berth; the account holds what it held.
    assert_eq!(token.balance(&s.owner), before + PRICE / 2);
    assert_eq!(balance(&s, s.payer), 1_000_000_000 - PRICE);
    assert!(!s.berth.subscription(&s.payer, &number).unwrap().active);
    assert_eq!(s.plan.held(), 0);
    assert_eq!(s.plan.free(), PRICE / 2);
    assert_eq!(s.plan.record().refunded, PRICE / 2);
    // Only the owner asks for it.
    let again = subscribe(&s, PRICE);
    s.plan.bill(&s.payer, &again);
    s.env.set_auths(&[]);
    assert!(s.plan.try_cancel_out(&s.payer, &again).is_err());
}
