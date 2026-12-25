//! The purse against Berth's own code and the plan's, the same bytes that are deployed.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Event, IntoVal, InvokeError,
};

const PRICE: i128 = 50_000_000;
const DAY_S: u64 = 86_400;
const HOUR: u64 = 3_600;
/// What the wallet starts with: 100 of the token, none of it in Berth.
const START: i128 = 1_000_000_000;

/// A second contract in this crate, for the tests only: it says it is a plan and bills nobody.
mod idle {
    use super::super::plan;
    use soroban_sdk::{contract, contractimpl, symbol_short, Env};

    #[contract]
    pub struct Idle;

    #[contractimpl]
    impl Idle {
        pub fn __constructor(env: Env, terms: plan::Terms) {
            env.storage()
                .instance()
                .set(&symbol_short!("terms"), &terms);
        }

        pub fn terms(env: Env) -> plan::Terms {
            env.storage()
                .instance()
                .get(&symbol_short!("terms"))
                .unwrap()
        }

        pub fn bill(_env: Env, _payer: u64, _number: u32) -> i128 {
            0
        }
    }
}

struct Setup {
    env: Env,
    berth: berth::Client<'static>,
    purse: PurseClient<'static>,
    token: Address,
    /// The owner of the merchant account `shop`, a key.
    merchant: Address,
    shop: u64,
    /// The subscriber's wallet and the account in Berth it owns, which starts empty.
    wallet: Address,
    payer: u64,
}

fn berth_with(env: &Env, fee_bps: u32) -> berth::Client<'static> {
    let admin = Address::generate(env);
    let attester = Address::generate(env);
    let id = env.register(
        berth::WASM,
        (
            admin,
            vec![env, attester],
            berth::Config {
                threshold: 1,
                maturity_ledgers: 0,
                open_registration: true,
                fee_bps,
                fee_account: 0,
            },
        ),
    );
    berth::Client::new(env, &id)
}

/// A wallet with 100 of the token and an empty account in Berth, enrolled,
/// with an allowance of 50 to the purse for the next 1,000 ledgers.
fn setup_with(fee_bps: u32) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_800_000_000);
    env.ledger().set_sequence_number(1_000);
    let berth = berth_with(&env, fee_bps);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let merchant = Address::generate(&env);
    let shop = berth.open_account(&merchant);
    let wallet = Address::generate(&env);
    let payer = berth.open_account(&wallet);
    StellarAssetClient::new(&env, &token).mint(&wallet, &START);
    let purse = PurseClient::new(&env, &env.register(Purse, (berth.address.clone(),)));
    TokenClient::new(&env, &token).approve(&wallet, &purse.address, &(10 * PRICE), &2_000);
    purse.enroll(&wallet, &payer);
    Setup {
        env,
        berth,
        purse,
        token,
        merchant,
        shop,
        wallet,
        payer,
    }
}

fn setup() -> Setup {
    setup_with(0)
}

/// The subscriber agrees to at most `limit` a day for the shop.
fn subscribe(s: &Setup, limit: i128) -> u32 {
    subscribe_to(s, s.shop, limit, 0, 0)
}

fn subscribe_to(s: &Setup, merchant: u64, limit: i128, max_total: i128, expires_at: u64) -> u32 {
    s.berth.subscribe(
        &s.payer,
        &berth::Terms {
            merchant,
            token: s.token.clone(),
            limit,
            period: DAY_S,
            max_total,
            expires_at,
        },
    )
}

/// A plan of 5 a day through this Berth, with six hours to undo. Returns its client.
fn plan_for(s: &Setup) -> plan::Client<'static> {
    let id = s.env.register(
        plan::WASM,
        (
            s.berth.address.clone(),
            s.token.clone(),
            s.merchant.clone(),
            PRICE,
            DAY_S,
            0u64,
            6 * HOUR,
            3 * DAY_S,
            7 * DAY_S,
            1u32,
        ),
    );
    plan::Client::new(&s.env, &id)
}

fn later(s: &Setup, seconds: u64) {
    s.env
        .ledger()
        .set_timestamp(s.env.ledger().timestamp() + seconds);
}

fn in_wallet(s: &Setup) -> i128 {
    TokenClient::new(&s.env, &s.token).balance(&s.wallet)
}

fn in_berth(s: &Setup, id: u64) -> i128 {
    s.berth.balance(&id, &s.token)
}

/// The purse holds nothing between calls, whatever the call did.
fn empty(s: &Setup) {
    assert_eq!(
        TokenClient::new(&s.env, &s.token).balance(&s.purse.address),
        0
    );
}

/// Nothing has left the wallet and the account is as empty as it began.
fn untouched(s: &Setup) {
    assert_eq!(in_wallet(s), START);
    assert_eq!(in_berth(s, s.payer), 0);
    empty(s);
}

#[test]
fn it_is_made_for_one_berth_and_holds_the_wallet_that_enrolled() {
    let s = setup();
    assert_eq!(s.purse.berth(), s.berth.address);
    assert_eq!(s.purse.wallet_of(&s.payer), Some(s.wallet.clone()));
    assert_eq!(s.purse.wallet_of(&s.shop), None);
    untouched(&s);
}

#[test]
fn a_charge_takes_the_money_from_the_wallet_at_that_moment() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // Subscribing moved nothing: the money is still in the wallet.
    untouched(&s);
    assert_eq!(s.purse.room(&s.payer, &number), 2 * PRICE);
    assert_eq!(s.purse.shortfall(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - PRICE);
    assert_eq!(in_berth(&s, s.payer), 0);
    assert_eq!(in_berth(&s, s.shop), PRICE);
    assert_eq!(
        s.berth
            .subscription(&s.payer, &number)
            .unwrap()
            .charged_total,
        PRICE
    );
    assert_eq!(s.purse.room(&s.payer, &number), PRICE);
    empty(&s);
}

#[test]
fn it_moves_exactly_what_the_account_is_short_of() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // The subscriber had paid 2 into the account themselves.
    s.berth.deposit(&s.wallet, &s.payer, &s.token, &20_000_000);
    assert_eq!(s.purse.shortfall(&s.payer, &number, &PRICE), 30_000_000);
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &PRICE),
        30_000_000
    );
    assert_eq!(in_wallet(&s), START - 20_000_000 - 30_000_000);
    assert_eq!(in_berth(&s, s.payer), 0);
    assert_eq!(in_berth(&s, s.shop), PRICE);
    empty(&s);
}

#[test]
fn nothing_moves_when_the_account_already_holds_enough() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    s.berth.deposit(&s.wallet, &s.payer, &s.token, &(2 * PRICE));
    let before = in_wallet(&s);
    assert_eq!(s.purse.shortfall(&s.payer, &number, &PRICE), 0);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), 0);
    assert_eq!(in_wallet(&s), before);
    assert_eq!(in_berth(&s, s.payer), PRICE);
    // It needs no allowance to charge what is already there.
    TokenClient::new(&s.env, &s.token).approve(&s.wallet, &s.purse.address, &0, &0);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), 0);
    assert_eq!(in_wallet(&s), before);
    assert_eq!(in_berth(&s, s.payer), 0);
    empty(&s);
}

#[test]
fn money_leaves_the_wallet_only_in_a_call_that_charges_it() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // Every call that moves money charges it in the same breath: the account never keeps any of it.
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - PRICE);
    assert_eq!(in_berth(&s, s.payer), 0);
    assert_eq!(in_berth(&s, s.shop), PRICE);
    // A charge the plan refuses takes the move back with it.
    let plan = plan_for(&s);
    let planned = subscribe_to(&s, plan.terms().account, 2 * PRICE, 0, 0);
    s.purse.fund_and_bill(&plan.address, &s.payer, &planned);
    let before = in_wallet(&s);
    assert!(s
        .purse
        .try_fund_and_bill(&plan.address, &s.payer, &planned)
        .is_err());
    assert_eq!(in_wallet(&s), before);
    assert_eq!(in_berth(&s, s.payer), 0);
    empty(&s);
}

#[test]
fn an_amount_above_what_the_limit_leaves_is_refused() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    for amount in [PRICE + 1, 2 * PRICE, i128::MAX] {
        assert_eq!(
            s.purse.try_fund_and_charge(&s.payer, &number, &amount),
            Err(Ok(Error::AboveLimit))
        );
        assert_eq!(
            s.purse.try_fund_and_charge(&s.payer, &number, &amount),
            Err(Ok(Error::AboveLimit))
        );
        assert_eq!(
            s.purse.try_shortfall(&s.payer, &number, &amount),
            Err(Ok(Error::AboveLimit))
        );
    }
    for amount in [0, -1, i128::MIN] {
        assert_eq!(
            s.purse.try_fund_and_charge(&s.payer, &number, &amount),
            Err(Ok(Error::BadAmount))
        );
    }
    untouched(&s);
}

#[test]
fn once_the_period_is_charged_nothing_more_moves_until_the_next() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(s.purse.room(&s.payer, &number), 0);
    for amount in [1, PRICE] {
        assert_eq!(
            s.purse.try_fund_and_charge(&s.payer, &number, &amount),
            Err(Ok(Error::AboveLimit))
        );
        assert_eq!(
            s.purse.try_fund_and_charge(&s.payer, &number, &amount),
            Err(Ok(Error::AboveLimit))
        );
    }
    later(&s, DAY_S - 1);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &1),
        Err(Ok(Error::AboveLimit))
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    // A new period: the limit is whole again, as Berth counts it.
    later(&s, 1);
    assert_eq!(s.purse.room(&s.payer, &number), PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - 2 * PRICE);
    assert_eq!(in_berth(&s, s.shop), 2 * PRICE);
    empty(&s);
}

#[test]
fn part_of_the_limit_charged_leaves_only_the_rest() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &30_000_000),
        30_000_000
    );
    assert_eq!(s.purse.room(&s.payer, &number), 20_000_000);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &20_000_001),
        Err(Ok(Error::AboveLimit))
    );
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &20_000_000),
        20_000_000
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    empty(&s);
}

#[test]
fn the_total_the_subscriber_set_bounds_it_too() {
    let s = setup();
    // At most 5 a day and 8 in all.
    let number = subscribe_to(&s, s.shop, PRICE, 80_000_000, 0);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    later(&s, DAY_S);
    assert_eq!(s.purse.room(&s.payer, &number), 30_000_000);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AboveLimit))
    );
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &30_000_000),
        30_000_000
    );
    later(&s, DAY_S);
    assert_eq!(s.purse.room(&s.payer, &number), 0);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &1),
        Err(Ok(Error::AboveLimit))
    );
    assert_eq!(in_wallet(&s), START - 80_000_000);
    empty(&s);
}

#[test]
fn an_ended_subscription_moves_nothing() {
    // Cancelled by the subscriber.
    let s = setup();
    let number = subscribe(&s, PRICE);
    s.berth.cancel_subscription(&s.wallet, &s.payer, &number);
    assert_eq!(s.purse.room(&s.payer, &number), 0);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::Ended))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::Ended))
    );
    untouched(&s);

    // Past the end date the subscriber set.
    let s = setup();
    let number = subscribe_to(&s, s.shop, PRICE, 0, s.env.ledger().timestamp() + HOUR);
    later(&s, HOUR + 1);
    assert_eq!(s.purse.room(&s.payer, &number), 0);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::Ended))
    );
    untouched(&s);

    // One that never existed.
    assert_eq!(s.purse.room(&s.payer, &9), 0);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &9, &PRICE),
        Err(Ok(Error::NoSubscription))
    );
    untouched(&s);
}

#[test]
fn an_account_that_changed_owner_is_no_longer_paid_for() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    let other = Address::generate(&s.env);
    s.berth.set_owner(&s.payer, &other);
    // The wallet enrolled an account it owned. It does not pay for someone else's.
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::NotOwner))
    );
    assert_eq!(s.purse.room(&s.payer, &number), 0);
    // Back with the wallet, what the wallet agreed to before the handover stays ended.
    s.berth.set_owner(&s.payer, &s.wallet);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::Ended))
    );
    untouched(&s);
}

#[test]
fn only_the_owner_of_an_account_can_enroll_it() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    // A stranger cannot name itself the wallet of someone's account, nor name someone's wallet for its own.
    assert_eq!(
        s.purse.try_enroll(&stranger, &s.payer),
        Err(Ok(Error::NotOwner))
    );
    let theirs = s.berth.open_account(&stranger);
    assert_eq!(
        s.purse.try_enroll(&s.wallet, &theirs),
        Err(Ok(Error::NotOwner))
    );
    assert_eq!(
        s.purse.try_enroll(&s.wallet, &999),
        Err(Ok(Error::NotOwner))
    );
    assert_eq!(s.purse.wallet_of(&s.payer), Some(s.wallet.clone()));
    assert_eq!(s.purse.wallet_of(&theirs), None);
    // Enrolling is the wallet's own signature and nobody else's.
    s.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &s.purse.address,
            fn_name: "enroll",
            args: (s.wallet.clone(), s.payer).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.purse.try_enroll(&s.wallet, &s.payer).is_err());
    assert!(s.purse.try_leave(&s.wallet, &s.payer).is_err());
    assert_eq!(s.purse.wallet_of(&s.payer), Some(s.wallet.clone()));
}

#[test]
fn a_wallet_that_never_enrolled_pays_nothing() {
    let s = setup();
    // A second subscriber who gave the purse an allowance and never enrolled.
    let wallet = Address::generate(&s.env);
    let account = s.berth.open_account(&wallet);
    StellarAssetClient::new(&s.env, &s.token).mint(&wallet, &START);
    TokenClient::new(&s.env, &s.token).approve(&wallet, &s.purse.address, &START, &2_000);
    let number = s.berth.subscribe(
        &account,
        &berth::Terms {
            merchant: s.shop,
            token: s.token.clone(),
            limit: PRICE,
            period: DAY_S,
            max_total: 0,
            expires_at: 0,
        },
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&account, &number, &PRICE),
        Err(Ok(Error::NotEnrolled))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&account, &number, &PRICE),
        Err(Ok(Error::NotEnrolled))
    );
    assert_eq!(
        s.purse.try_shortfall(&account, &number, &PRICE),
        Err(Ok(Error::NotEnrolled))
    );
    assert_eq!(TokenClient::new(&s.env, &s.token).balance(&wallet), START);
    assert_eq!(in_berth(&s, account), 0);
    untouched(&s);
}

#[test]
fn without_an_allowance_that_covers_it_nothing_moves() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    let token = TokenClient::new(&s.env, &s.token);
    // Too small by one unit.
    token.approve(&s.wallet, &s.purse.address, &(PRICE - 1), &2_000);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AllowanceTooLow))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AllowanceTooLow))
    );
    // Set to zero by the subscriber: the way out that asks nothing of the purse.
    token.approve(&s.wallet, &s.purse.address, &0, &0);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AllowanceTooLow))
    );
    untouched(&s);
    // Exactly enough goes through, and is used up.
    token.approve(&s.wallet, &s.purse.address, &PRICE, &2_000);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(token.allowance(&s.wallet, &s.purse.address), 0);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AllowanceTooLow))
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    empty(&s);
}

#[test]
fn an_allowance_that_has_expired_moves_nothing() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // The allowance of the setup runs to ledger 2,000.
    s.env.ledger().set_sequence_number(2_000);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    s.env.ledger().set_sequence_number(2_001);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AllowanceTooLow))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::AllowanceTooLow))
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    // Renewed by the subscriber, it works again.
    TokenClient::new(&s.env, &s.token).approve(&s.wallet, &s.purse.address, &PRICE, &3_000);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - 2 * PRICE);
    empty(&s);
}

#[test]
fn a_wallet_that_holds_too_little_is_not_charged_in_part() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    let token = TokenClient::new(&s.env, &s.token);
    let elsewhere = Address::generate(&s.env);
    token.transfer(&s.wallet, &elsewhere, &(START - PRICE + 1));
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::WalletTooLow))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::WalletTooLow))
    );
    assert_eq!(in_wallet(&s), PRICE - 1);
    assert_eq!(in_berth(&s, s.payer), 0);
    assert_eq!(in_berth(&s, s.shop), 0);
    // What it does hold can be charged.
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &(PRICE - 1)),
        PRICE - 1
    );
    assert_eq!(in_wallet(&s), 0);
    empty(&s);
}

#[test]
fn a_stranger_cannot_make_money_move() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    let stranger = Address::generate(&s.env);
    let own = s.berth.open_account(&stranger);
    let args = (s.payer, number, PRICE).into_val(&s.env);
    // The stranger signs the calls itself. The purse asks the owner of the merchant account.
    for name in ["fund", "fund_and_charge"] {
        s.env.mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &s.purse.address,
                fn_name: name,
                args: soroban_sdk::Vec::clone(&args),
                sub_invokes: &[],
            },
        }]);
        assert!(s
            .purse
            .try_fund_and_charge(&s.payer, &number, &PRICE)
            .is_err());
        assert!(s
            .purse
            .try_fund_and_charge(&s.payer, &number, &PRICE)
            .is_err());
    }
    // Nobody signs at all.
    s.env.set_auths(&[]);
    assert!(s
        .purse
        .try_fund_and_charge(&s.payer, &number, &PRICE)
        .is_err());
    assert!(s
        .purse
        .try_fund_and_charge(&s.payer, &number, &PRICE)
        .is_err());
    // There is no call that names where the money goes: an account of the stranger's own gets nothing.
    assert!(s.purse.try_fund_and_charge(&own, &number, &PRICE).is_err());
    assert_eq!(in_berth(&s, own), 0);
    assert_eq!(in_berth(&s, s.shop), 0);
    untouched(&s);
}

#[test]
fn the_merchants_signature_is_the_only_one_a_charge_needs() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // From here on nothing is signed but what is listed: the merchant signs the call and the charge inside it.
    // The wallet signs nothing, and the purse authorizes its own deposit.
    s.env.mock_auths(&[MockAuth {
        address: &s.merchant,
        invoke: &MockAuthInvoke {
            contract: &s.purse.address,
            fn_name: "fund_and_charge",
            args: (s.payer, number, PRICE).into_val(&s.env),
            sub_invokes: &[MockAuthInvoke {
                contract: &s.berth.address,
                fn_name: "charge",
                args: (s.payer, number, PRICE).into_val(&s.env),
                sub_invokes: &[],
            }],
        },
    }]);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - PRICE);
    assert_eq!(in_berth(&s, s.shop), PRICE);
    // That signature was for 5. It is not one for the rest of the limit.
    assert!(s
        .purse
        .try_fund_and_charge(&s.payer, &number, &PRICE)
        .is_err());
    assert_eq!(in_wallet(&s), START - PRICE);
    empty(&s);
}

#[test]
fn after_leaving_nothing_moves() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    // Only the wallet that enrolled can leave.
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.purse.try_leave(&stranger, &s.payer),
        Err(Ok(Error::NotEnrolled))
    );
    s.purse.leave(&s.wallet, &s.payer);
    assert_eq!(s.purse.wallet_of(&s.payer), None);
    assert_eq!(
        s.purse.try_leave(&s.wallet, &s.payer),
        Err(Ok(Error::NotEnrolled))
    );
    // The allowance is still there and the limit has room. It moves nothing.
    assert!(TokenClient::new(&s.env, &s.token).allowance(&s.wallet, &s.purse.address) >= PRICE);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::NotEnrolled))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::NotEnrolled))
    );
    let plan = plan_for(&s);
    let planned = subscribe_to(&s, plan.terms().account, PRICE, 0, 0);
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &planned),
        Err(Ok(Error::NotEnrolled))
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    // The subscription itself is untouched: paid into by hand, it is charged as ever.
    s.berth.deposit(&s.wallet, &s.payer, &s.token, &PRICE);
    s.berth.charge(&s.payer, &number, &PRICE);
    // Enrolling again turns it back on.
    s.purse.enroll(&s.wallet, &s.payer);
    later(&s, DAY_S);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    empty(&s);
}

#[test]
fn anyone_bills_a_plan_from_the_wallet_once_a_period() {
    let s = setup();
    let plan = plan_for(&s);
    let account = plan.terms().account;
    let number = subscribe_to(&s, account, 2 * PRICE, 0, 0);
    untouched(&s);
    // Nobody signs: not the merchant, not the wallet, not whoever sends it.
    s.env.set_auths(&[]);
    assert_eq!(
        s.purse.fund_and_bill(&plan.address, &s.payer, &number),
        PRICE
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    assert_eq!(in_berth(&s, s.payer), 0);
    assert_eq!(in_berth(&s, account), PRICE);
    assert_eq!(plan.bill_of(&s.payer, &number).amount, PRICE);
    empty(&s);
    // The subscriber's limit would allow a second charge today. The plan does not, and nothing leaves the wallet.
    assert_eq!(s.purse.room(&s.payer, &number), PRICE);
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &number),
        Err(Err(InvokeError::Contract(103)))
    );
    later(&s, DAY_S - 1);
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &number),
        Err(Err(InvokeError::Contract(103)))
    );
    assert_eq!(in_wallet(&s), START - PRICE);
    assert_eq!(in_berth(&s, s.payer), 0);
    later(&s, 1);
    assert_eq!(
        s.purse.fund_and_bill(&plan.address, &s.payer, &number),
        PRICE
    );
    assert_eq!(in_wallet(&s), START - 2 * PRICE);
    assert_eq!(in_berth(&s, account), 2 * PRICE);
    empty(&s);
}

#[test]
fn a_plan_that_would_not_bill_takes_nothing_from_the_wallet() {
    let s = setup();
    let plan = plan_for(&s);
    let number = subscribe_to(&s, plan.terms().account, 2 * PRICE, 0, 0);
    // Paused by the subscriber.
    plan.pause(&s.payer, &number, &(s.env.ledger().timestamp() + HOUR));
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &number),
        Err(Err(InvokeError::Contract(104)))
    );
    untouched(&s);
    later(&s, HOUR);
    // Closed by the merchant.
    plan.close();
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &number),
        Err(Err(InvokeError::Contract(109)))
    );
    untouched(&s);
    // A price above what the subscriber signed never reaches the plan.
    let dear = plan_for(&s);
    let small = subscribe_to(&s, dear.terms().account, PRICE - 1, 0, 0);
    assert_eq!(
        s.purse.try_fund_and_bill(&dear.address, &s.payer, &small),
        Err(Ok(Error::AboveLimit))
    );
    untouched(&s);
}

#[test]
fn a_subscription_is_billed_only_through_the_plan_it_pays() {
    let s = setup();
    let plan = plan_for(&s);
    let other = plan_for(&s);
    let number = subscribe_to(&s, plan.terms().account, 2 * PRICE, 0, 0);
    let direct = subscribe(&s, 2 * PRICE);
    // Another plan of the same merchant, and a subscription that pays a key's account.
    assert_eq!(
        s.purse.try_fund_and_bill(&other.address, &s.payer, &number),
        Err(Ok(Error::NotThisPlan))
    );
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &direct),
        Err(Ok(Error::NotThisPlan))
    );
    // A plan that bills through another Berth contract.
    let elsewhere = berth_with(&s.env, 0);
    let foreign = s.env.register(
        plan::WASM,
        (
            elsewhere.address.clone(),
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
    );
    assert_eq!(
        s.purse.try_fund_and_bill(&foreign, &s.payer, &number),
        Err(Ok(Error::NotThisPlan))
    );
    untouched(&s);
}

#[test]
fn a_contract_that_only_says_it_is_a_plan_moves_nothing() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    // It names this Berth, the account the subscription pays and a price inside the limit, and bills nobody.
    let fake = s.env.register(
        idle::Idle,
        (plan::Terms {
            berth: s.berth.address.clone(),
            account: s.shop,
            token: s.token.clone(),
            merchant: s.merchant.clone(),
            price: PRICE,
            period: DAY_S,
            trial: 0,
            window: 0,
            notice: 0,
            max_pause: 0,
            next_price: 0,
            next_from: 0,
            closed: false,
            max_undos: 1,
        },),
    );
    assert_eq!(
        s.purse.try_fund_and_bill(&fake, &s.payer, &number),
        Err(Ok(Error::NotBilled))
    );
    untouched(&s);
}

#[test]
fn berths_fee_comes_out_of_the_charge_not_out_of_the_wallet() {
    // Berth keeps 1% of every charge.
    let s = setup_with(100);
    let number = subscribe(&s, PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - PRICE);
    assert_eq!(in_berth(&s, s.shop), PRICE - PRICE / 100);
    assert_eq!(in_berth(&s, 0), PRICE / 100);
    assert_eq!(in_berth(&s, s.payer), 0);
    empty(&s);
}

#[test]
fn an_account_whose_rule_passes_money_on_is_not_paid_into() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    // The subscriber's own account gives a fifth of what comes in to another account.
    let friend = s.berth.open_account(&Address::generate(&s.env));
    s.berth.set_rule(
        &s.payer,
        &berth::Rule {
            shares: vec![
                &s.env,
                berth::Share {
                    to: friend,
                    bps: 2_000,
                },
            ],
            forward: None,
        },
    );
    // Paying in would leave the charge uncovered, so nothing is paid in.
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::NotCovered))
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::NotCovered))
    );
    assert_eq!(in_berth(&s, friend), 0);
    untouched(&s);
}

#[test]
fn one_wallet_pays_for_each_account_it_enrolled_and_no_other() {
    let s = setup();
    let second = s.berth.open_account(&s.wallet);
    let terms = berth::Terms {
        merchant: s.shop,
        token: s.token.clone(),
        limit: PRICE,
        period: DAY_S,
        max_total: 0,
        expires_at: 0,
    };
    let number = s.berth.subscribe(&second, &terms);
    // The wallet owns the second account too, but enrolled only the first.
    assert_eq!(
        s.purse.try_fund_and_charge(&second, &number, &PRICE),
        Err(Ok(Error::NotEnrolled))
    );
    untouched(&s);
    s.purse.enroll(&s.wallet, &second);
    assert_eq!(s.purse.fund_and_charge(&second, &number, &PRICE), PRICE);
    assert_eq!(in_wallet(&s), START - PRICE);
    empty(&s);
}

#[test]
fn the_purse_and_the_record_of_a_wallet_stay_on_the_ledger() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let s = setup();
    let most = s.env.storage().max_ttl();
    let ttl = |s: &Setup| {
        s.env.as_contract(&s.purse.address, || {
            (
                s.env.storage().instance().get_ttl(),
                s.env.storage().persistent().get_ttl(&Key::Wallet(s.payer)),
            )
        })
    };
    // Two months for the purse from the moment it is made, and the longest the network gives for the record.
    assert_eq!(ttl(&s), (KEEP_FOR.min(most), most));
    let number = subscribe(&s, PRICE);
    // A charge a few months later finds both and keeps them for as long again.
    let ledgers = KEEP_FOR.min(most) - DAY;
    s.env
        .ledger()
        .set_sequence_number(s.env.ledger().sequence() + ledgers);
    TokenClient::new(&s.env, &s.token).approve(
        &s.wallet,
        &s.purse.address,
        &PRICE,
        &(s.env.ledger().sequence() + 100),
    );
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    assert_eq!(ttl(&s), (KEEP_FOR.min(most), most));
    empty(&s);
}

#[test]
fn every_step_is_published() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    s.berth.deposit(&s.wallet, &s.payer, &s.token, &10_000_000);
    s.purse.fund_and_charge(&s.payer, &number, &PRICE);
    let funded = Funded {
        payer: s.payer,
        number,
        wallet: s.wallet.clone(),
        token: s.token.clone(),
        amount: 40_000_000,
        charge: PRICE,
    };
    assert!(s
        .env
        .events()
        .all()
        .filter_by_contract(&s.purse.address)
        .events()
        .contains(&funded.to_xdr(&s.env, &s.purse.address)));
    s.purse.leave(&s.wallet, &s.payer);
    let left = Left {
        payer: s.payer,
        wallet: s.wallet.clone(),
    };
    assert_eq!(
        s.env
            .events()
            .all()
            .filter_by_contract(&s.purse.address)
            .events(),
        &[left.to_xdr(&s.env, &s.purse.address)]
    );
    s.purse.enroll(&s.wallet, &s.payer);
    let enrolled = Enrolled {
        payer: s.payer,
        wallet: s.wallet.clone(),
    };
    assert_eq!(
        s.env
            .events()
            .all()
            .filter_by_contract(&s.purse.address)
            .events(),
        &[enrolled.to_xdr(&s.env, &s.purse.address)]
    );
}

/// A second shop and a subscription of the same wallet's account to it.
fn second_shop(s: &Setup, limit: i128) -> (u64, u32) {
    let shop = s.berth.open_account(&s.merchant);
    (shop, subscribe_to(s, shop, limit, 0, 0))
}

#[test]
fn one_budget_bounds_every_subscription_of_the_wallet_together() {
    let s = setup();
    let first = subscribe(&s, 2 * PRICE);
    let (other_shop, second) = second_shop(&s, 2 * PRICE);
    // A second account of the same wallet, with a subscription of its own.
    let account = s.berth.open_account(&s.wallet);
    s.purse.enroll(&s.wallet, &account);
    let third = s.berth.subscribe(
        &account,
        &berth::Terms {
            merchant: s.shop,
            token: s.token.clone(),
            limit: 2 * PRICE,
            period: DAY_S,
            max_total: 0,
            expires_at: 0,
        },
    );
    // Each subscription would allow 10 a day, 30 in all. The wallet allows 12 a day to all of them.
    let limit = 2 * PRICE + PRICE / 5 * 2;
    s.purse.set_budget(&s.wallet, &s.token, &limit, &DAY_S);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &first, &PRICE), PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &second, &PRICE), PRICE);
    let budget = s.purse.budget(&s.wallet, &s.token).unwrap();
    assert_eq!((budget.limit, budget.used), (limit, 2 * PRICE));
    let before = in_wallet(&s);
    // A third charge of 5 would make 15: refused, on whichever account and to whichever merchant.
    for (payer, number) in [(s.payer, first), (s.payer, second), (account, third)] {
        assert_eq!(
            s.purse.try_fund_and_charge(&payer, &number, &PRICE),
            Err(Ok(Error::OverBudget))
        );
        assert_eq!(
            s.purse.try_shortfall(&payer, &number, &PRICE),
            Err(Ok(Error::OverBudget))
        );
    }
    assert_eq!(in_wallet(&s), before);
    // What the budget leaves still goes through, to the stroop, and then nothing does.
    assert_eq!(
        s.purse.fund_and_charge(&account, &third, &(PRICE / 5 * 2)),
        PRICE / 5 * 2
    );
    assert_eq!(
        s.purse.try_fund_and_charge(&account, &third, &1),
        Err(Ok(Error::OverBudget))
    );
    assert_eq!(in_wallet(&s), START - limit);
    assert_eq!(in_berth(&s, other_shop), PRICE);
    empty(&s);
}

#[test]
fn a_budget_starts_again_with_each_of_its_periods() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    // 5 every three days, under a subscription that would allow 5 a day.
    let set = s.env.ledger().timestamp();
    s.purse
        .set_budget(&s.wallet, &s.token, &PRICE, &(3 * DAY_S));
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    later(&s, DAY_S);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::OverBudget))
    );
    later(&s, 2 * DAY_S - 1);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::OverBudget))
    );
    later(&s, 1);
    let budget = s.purse.budget(&s.wallet, &s.token).unwrap();
    assert_eq!((budget.from, budget.used), (set + 3 * DAY_S, 0));
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    // Periods nobody charged in are not saved up: after ten days there is one period's worth, not three.
    later(&s, 10 * DAY_S);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
    later(&s, DAY_S);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::OverBudget))
    );
}

#[test]
fn a_charge_that_is_refused_uses_none_of_the_budget() {
    let s = setup();
    let plan = plan_for(&s);
    let number = subscribe_to(&s, plan.terms().account, 2 * PRICE, 0, 0);
    s.purse
        .set_budget(&s.wallet, &s.token, &(2 * PRICE), &DAY_S);
    s.purse.fund_and_bill(&plan.address, &s.payer, &number);
    // The plan refuses a second bill today. The budget stands where it stood.
    assert!(s
        .purse
        .try_fund_and_bill(&plan.address, &s.payer, &number)
        .is_err());
    assert_eq!(s.purse.budget(&s.wallet, &s.token).unwrap().used, PRICE);
}

#[test]
fn only_what_leaves_the_wallet_counts_against_the_budget() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    s.purse.set_budget(&s.wallet, &s.token, &PRICE, &DAY_S);
    // The account holds 2 of the 5: three leave the wallet, and three are counted.
    s.berth.deposit(&s.wallet, &s.payer, &s.token, &20_000_000);
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &PRICE),
        30_000_000
    );
    assert_eq!(
        s.purse.budget(&s.wallet, &s.token).unwrap().used,
        30_000_000
    );
}

#[test]
fn only_the_wallet_sets_changes_or_removes_its_budget() {
    let s = setup();
    let number = subscribe(&s, 2 * PRICE);
    let stranger = Address::generate(&s.env);
    s.purse.set_budget(&s.wallet, &s.token, &PRICE, &DAY_S);
    s.env.set_auths(&[]);
    // Nobody signs for the wallet: neither a larger budget nor its removal goes through.
    assert!(s
        .purse
        .try_set_budget(&s.wallet, &s.token, &(10 * PRICE), &DAY_S)
        .is_err());
    assert!(s.purse.try_clear_budget(&s.wallet, &s.token).is_err());
    assert!(s.purse.try_resume(&s.wallet).is_err());
    assert!(s.purse.try_stop(&s.wallet).is_err());
    // The merchant's signature, which a charge needs, changes none of it either.
    for signer in [&s.merchant, &stranger] {
        s.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &s.purse.address,
                fn_name: "set_budget",
                args: (s.wallet.clone(), s.token.clone(), 10 * PRICE, DAY_S).into_val(&s.env),
                sub_invokes: &[],
            },
        }]);
        assert!(s
            .purse
            .try_set_budget(&s.wallet, &s.token, &(10 * PRICE), &DAY_S)
            .is_err());
    }
    s.env.mock_all_auths();
    assert_eq!(s.purse.budget(&s.wallet, &s.token).unwrap().limit, PRICE);
    s.purse.fund_and_charge(&s.payer, &number, &PRICE);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
        Err(Ok(Error::OverBudget))
    );
    // The wallet raises it inside the same period: what was used stays counted.
    s.purse
        .set_budget(&s.wallet, &s.token, &(2 * PRICE), &DAY_S);
    assert_eq!(s.purse.budget(&s.wallet, &s.token).unwrap().used, PRICE);
    s.purse.fund_and_charge(&s.payer, &number, &PRICE);
    // And removes it: only the subscription's own limit and the allowance bound it now.
    s.purse.clear_budget(&s.wallet, &s.token);
    assert_eq!(s.purse.budget(&s.wallet, &s.token), None);
    assert_eq!(
        s.purse.try_set_budget(&s.wallet, &s.token, &-1, &DAY_S),
        Err(Ok(Error::BadBudget))
    );
    assert_eq!(
        s.purse.try_set_budget(&s.wallet, &s.token, &PRICE, &0),
        Err(Ok(Error::BadBudget))
    );
}

#[test]
fn a_budget_of_nothing_lets_nothing_through_and_another_token_has_its_own() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    let other = s
        .env
        .register_stellar_asset_contract_v2(Address::generate(&s.env))
        .address();
    // A budget in another token says nothing about this one.
    s.purse.set_budget(&s.wallet, &other, &0, &DAY_S);
    assert_eq!(
        s.purse.fund_and_charge(&s.payer, &number, &(PRICE / 2)),
        PRICE / 2
    );
    s.purse.set_budget(&s.wallet, &s.token, &0, &DAY_S);
    assert_eq!(
        s.purse.try_fund_and_charge(&s.payer, &number, &1),
        Err(Ok(Error::OverBudget))
    );
}

#[test]
fn one_call_stops_everything_paid_from_the_wallet_and_one_resumes_it() {
    let s = setup();
    let first = subscribe(&s, 2 * PRICE);
    let (_, second) = second_shop(&s, 2 * PRICE);
    let plan = plan_for(&s);
    let planned = subscribe_to(&s, plan.terms().account, 2 * PRICE, 0, 0);
    assert!(!s.purse.stopped(&s.wallet));
    s.purse.stop(&s.wallet);
    assert!(s.purse.stopped(&s.wallet));
    for number in [first, second] {
        assert_eq!(
            s.purse.try_fund_and_charge(&s.payer, &number, &PRICE),
            Err(Ok(Error::Stopped))
        );
        assert_eq!(
            s.purse.try_shortfall(&s.payer, &number, &PRICE),
            Err(Ok(Error::Stopped))
        );
    }
    assert_eq!(
        s.purse.try_fund_and_bill(&plan.address, &s.payer, &planned),
        Err(Ok(Error::Stopped))
    );
    untouched(&s);
    // The subscriptions were not ended: they stand in Berth as they were.
    assert!(s.berth.subscription(&s.payer, &first).unwrap().active);
    s.purse.resume(&s.wallet);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &first, &PRICE), PRICE);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &second, &PRICE), PRICE);
    assert_eq!(
        s.purse.fund_and_bill(&plan.address, &s.payer, &planned),
        PRICE
    );
    empty(&s);
}

#[test]
fn stopping_one_wallet_stops_no_other() {
    let s = setup();
    let number = subscribe(&s, PRICE);
    let other = Address::generate(&s.env);
    s.purse.stop(&other);
    assert_eq!(s.purse.fund_and_charge(&s.payer, &number, &PRICE), PRICE);
}

#[test]
fn the_purse_lists_the_accounts_a_wallet_enrolled() {
    let s = setup();
    let second = s.berth.open_account(&s.wallet);
    assert_eq!(s.purse.accounts_of(&s.wallet), vec![&s.env, s.payer]);
    s.purse.enroll(&s.wallet, &second);
    // Enrolling twice lists it once.
    s.purse.enroll(&s.wallet, &second);
    assert_eq!(
        s.purse.accounts_of(&s.wallet),
        vec![&s.env, s.payer, second]
    );
    s.purse.leave(&s.wallet, &s.payer);
    assert_eq!(s.purse.accounts_of(&s.wallet), vec![&s.env, second]);
    // An account that goes to another owner, who enrolls it, leaves the first wallet's list.
    let next = Address::generate(&s.env);
    s.berth.set_owner(&second, &next);
    s.purse.enroll(&next, &second);
    assert_eq!(s.purse.accounts_of(&s.wallet), vec![&s.env]);
    assert_eq!(s.purse.accounts_of(&next), vec![&s.env, second]);
}

#[test]
fn a_wallet_enrolls_no_more_accounts_than_the_list_holds() {
    let s = setup();
    for _ in 1..MOST_ACCOUNTS {
        let account = s.berth.open_account(&s.wallet);
        s.purse.enroll(&s.wallet, &account);
    }
    let one_more = s.berth.open_account(&s.wallet);
    assert_eq!(
        s.purse.try_enroll(&s.wallet, &one_more),
        Err(Ok(Error::TooManyAccounts))
    );
}

#[test]
fn a_plan_paid_from_the_wallet_returns_the_unused_share_to_the_wallet() {
    let s = setup();
    let plan = plan_for(&s);
    let number = subscribe_to(&s, plan.terms().account, 2 * PRICE, 0, 0);
    s.purse.fund_and_bill(&plan.address, &s.payer, &number);
    assert_eq!(in_wallet(&s), START - PRICE);
    // Twelve hours of the day it paid for are used; the window of six is over.
    later(&s, 12 * HOUR);
    // The subscriber asks the plan, not the purse: the share leaves Berth for the wallet that owns the account.
    assert_eq!(plan.cancel_out(&s.payer, &number), PRICE / 2);
    assert_eq!(in_wallet(&s), START - PRICE / 2);
    assert_eq!(in_berth(&s, s.payer), 0);
    assert!(!s.berth.subscription(&s.payer, &number).unwrap().active);
    empty(&s);
}
