#![cfg(test)]
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, MuxedAddress, String, Vec,
};

use crate::{
    Account, AttestOutcome, Berth, BerthClient, Claim, Config, DataKey, Error, EventRef,
    InvoiceStatus, ReceiptStatus, Rule, Share, Terms, HOUSE_ACCOUNT, INVOICE_FLAG, MAX_ACCOUNT_ID,
    MAX_INVOICE_NUMBER,
};

struct Fixture<'a> {
    env: Env,
    admin: Address,
    attesters: Vec<Address>,
    token: Address,
    berth: BerthClient<'a>,
    next_event: u32,
}

fn config(threshold: u32) -> Config {
    Config {
        threshold,
        maturity_ledgers: 0,
        open_registration: true,
        fee_bps: 0,
        fee_account: HOUSE_ACCOUNT,
    }
}

fn new_token(env: &Env) -> Address {
    let issuer = Address::generate(env);
    env.register_stellar_asset_contract_v2(issuer).address()
}

impl<'a> Fixture<'a> {
    fn new(config: Config, attester_count: u32) -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.sequence_number = 1_000;
            l.timestamp = 1_800_000_000;
        });
        let admin = Address::generate(&env);
        let mut attesters = Vec::new(&env);
        for _ in 0..attester_count {
            attesters.push_back(Address::generate(&env));
        }
        let token = new_token(&env);
        let id = env.register(Berth, (admin.clone(), attesters.clone(), config));
        let berth = BerthClient::new(&env, &id);
        Fixture {
            env,
            admin,
            attesters,
            token,
            berth,
            next_event: 0,
        }
    }

    fn fund(&self, who: &Address, amount: i128) {
        StellarAssetClient::new(&self.env, &self.token).mint(who, &amount);
    }

    fn held(&self) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(&self.berth.address)
    }

    /// Sends tokens to the deposit address of `id`, the way any wallet
    /// would, and returns the claim an attester would make about it.
    fn pay(&mut self, token: &Address, id: u64, amount: i128) -> Claim {
        let payer = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, token).mint(&payer, &amount);
        let to = MuxedAddress::new(self.berth.address.clone(), id);
        TokenClient::new(&self.env, token).transfer(&payer, &to, &amount);
        let mut claim = self.claim(token, id, amount);
        claim.from = Some(payer);
        claim
    }

    /// A claim about a new, distinct ledger event.
    fn claim(&mut self, token: &Address, id: u64, amount: i128) -> Claim {
        self.next_event += 1;
        let mut hash = [0u8; 32];
        hash[..4].copy_from_slice(&self.next_event.to_be_bytes());
        Claim {
            event: EventRef {
                ledger: 999,
                tx_hash: BytesN::from_array(&self.env, &hash),
                op_index: 0,
                event_index: 0,
            },
            token: token.clone(),
            id,
            amount,
            from: None,
        }
    }

    fn attester(&self, i: u32) -> Address {
        self.attesters.get_unchecked(i)
    }

    /// Pays and attests with the first attester.
    fn deposit(&mut self, id: u64, amount: i128) -> Claim {
        let token = self.token.clone();
        let claim = self.pay(&token, id, amount);
        self.berth.attest(&self.attester(0), &claim);
        claim
    }

    fn open(&self) -> (u64, Address) {
        let owner = Address::generate(&self.env);
        (self.berth.open_account(&owner), owner)
    }

    fn memo(&self) -> String {
        String::from_str(&self.env, "order-1")
    }
}

// ---- construction and configuration -----------------------------------

#[test]
fn constructor_rejects_bad_settings() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    let try_new = |attesters: Vec<Address>, config: Config| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            env.register(Berth, (admin.clone(), attesters, config))
        }))
        .is_ok()
    };
    assert!(try_new(vec![&env, a.clone(), b.clone()], config(2)));
    // No attester can reach a threshold of zero or one above their number.
    assert!(!try_new(vec![&env, a.clone()], config(0)));
    assert!(!try_new(vec![&env, a.clone()], config(2)));
    // The same attester twice would count as two.
    assert!(!try_new(vec![&env, a.clone(), a.clone()], config(2)));
    let mut greedy = config(1);
    greedy.fee_bps = 501;
    assert!(!try_new(vec![&env, a.clone()], greedy));
    let mut missing = config(1);
    missing.fee_account = 7;
    assert!(!try_new(vec![&env, a], missing));
}

#[test]
fn stores_what_the_constructor_was_given() {
    let f = Fixture::new(config(2), 3);
    assert_eq!(f.berth.admin(), f.admin);
    assert_eq!(f.berth.attesters(), f.attesters);
    assert_eq!(f.berth.config(), config(2));
    assert!(!f.berth.paused());
    assert_eq!(f.berth.account_count(), 0);
    assert_eq!(f.berth.invoice_count(&HOUSE_ACCOUNT), 0);
}

// ---- accounts -----------------------------------------------------------

#[test]
fn accounts_get_sequential_ids_starting_at_one() {
    let f = Fixture::new(config(1), 1);
    let (first, owner) = f.open();
    let (second, _) = f.open();
    assert_eq!((first, second), (1, 2));
    assert_eq!(
        f.berth.account(&first),
        Some(Account {
            owner,
            created_ledger: 1_000,
            handovers: 0,
        })
    );
    assert_eq!(f.berth.account(&3), None);
    assert_eq!(f.berth.account_count(), 2);
}

#[test]
fn open_account_is_signed_by_the_owner_when_registration_is_open() {
    let f = Fixture::new(config(1), 1);
    let owner = Address::generate(&f.env);
    f.berth.open_account(&owner);
    assert_eq!(f.env.auths()[0].0, owner);
}

#[test]
fn open_account_is_signed_by_the_admin_when_registration_is_closed() {
    let mut closed = config(1);
    closed.open_registration = false;
    let f = Fixture::new(closed, 1);
    let owner = Address::generate(&f.env);
    f.berth.open_account(&owner);
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, f.admin);
}

#[test]
fn owner_can_hand_the_account_over() {
    let mut f = Fixture::new(config(1), 1);
    let (id, old_owner) = f.open();
    f.deposit(id, 100);
    let new_owner = Address::generate(&f.env);
    f.berth.set_owner(&id, &new_owner);
    assert_eq!(f.env.auths()[0].0, old_owner);
    assert_eq!(f.berth.account(&id).unwrap().owner, new_owner);

    f.berth.withdraw(&id, &f.token, &new_owner, &100);
    assert_eq!(f.env.auths()[0].0, new_owner);
    assert_eq!(
        f.berth.try_set_owner(&HOUSE_ACCOUNT, &new_owner),
        Err(Ok(Error::InvalidId))
    );
}

// ---- the mechanism Berth is built on -----------------------------------

#[test]
fn a_transfer_to_a_muxed_contract_address_reaches_the_contract_with_the_id_in_the_event() {
    let f = Fixture::new(config(1), 1);
    let payer = Address::generate(&f.env);
    f.fund(&payer, 500);
    let to = MuxedAddress::new(f.berth.address.clone(), 77);
    assert_eq!(to.address(), f.berth.address);
    assert_eq!(to.id(), Some(77));

    TokenClient::new(&f.env, &f.token).transfer(&payer, &to, &500);
    let events = std::format!("{:?}", f.env.events().all());

    assert_eq!(f.held(), 500);
    // The contract was not called, so nothing is credited yet.
    assert_eq!(f.berth.liabilities(&f.token), 0);
    assert_eq!(f.berth.surplus(&f.token), 500);
    assert!(events.contains("to_muxed_id"), "{events}");
}

// ---- direct deposits ----------------------------------------------------

#[test]
fn direct_deposit_credits_in_the_same_call() {
    let f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let payer = Address::generate(&f.env);
    f.fund(&payer, 1_000);

    assert_eq!(f.berth.deposit(&payer, &id, &f.token, &400), 400);

    assert_eq!(f.berth.balance(&id, &f.token), 400);
    assert_eq!(f.berth.liabilities(&f.token), 400);
    assert_eq!(f.berth.surplus(&f.token), 0);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&payer), 600);
}

#[test]
fn direct_deposit_refuses_a_wrong_target_instead_of_parking_the_money() {
    let f = Fixture::new(config(1), 1);
    let payer = Address::generate(&f.env);
    f.fund(&payer, 1_000);
    assert_eq!(
        f.berth.try_deposit(&payer, &9, &f.token, &400),
        Err(Ok(Error::AccountNotFound))
    );
    assert_eq!(
        f.berth
            .try_deposit(&payer, &(INVOICE_FLAG | 9), &f.token, &400),
        Err(Ok(Error::InvoiceNotFound))
    );
    assert_eq!(
        f.berth.try_deposit(&payer, &1, &f.token, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(f.held(), 0);
}

// ---- attested deposits --------------------------------------------------

#[test]
fn one_attester_credits_when_the_threshold_is_one() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 250);

    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Credited
    );

    assert_eq!(f.berth.balance(&id, &f.token), 250);
    assert_eq!(f.berth.liabilities(&f.token), 250);
    assert_eq!(f.berth.surplus(&f.token), 0);
    let receipt = f.berth.receipt(&claim.event).unwrap();
    assert_eq!(receipt.status, ReceiptStatus::Credited);
    assert_eq!(receipt.claim_hash, f.berth.claim_hash(&claim));
    assert_eq!((receipt.id, receipt.amount), (id, 250));
}

#[test]
fn the_same_event_is_never_credited_twice() {
    let mut f = Fixture::new(config(1), 2);
    let (id, _) = f.open();
    let claim = f.deposit(id, 250);
    // More tokens arrive, so a second credit would be backed. It still
    // must not happen for the same event.
    let token = f.token.clone();
    f.pay(&token, id, 250);

    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Credited
    );
    assert_eq!(
        f.berth.attest(&f.attester(1), &claim),
        AttestOutcome::Credited
    );
    assert_eq!(f.berth.balance(&id, &f.token), 250);

    // Not with a different amount or a different id either.
    let mut bigger = claim.clone();
    bigger.amount = 500;
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &bigger),
        Err(Ok(Error::ConflictingReceipt))
    );
    let mut elsewhere = claim.clone();
    elsewhere.id = id + 1;
    assert_eq!(
        f.berth.try_attest(&f.attester(1), &elsewhere),
        Err(Ok(Error::ConflictingReceipt))
    );
    assert_eq!(f.berth.liabilities(&f.token), 250);
}

#[test]
fn a_threshold_of_two_needs_two_different_attesters() {
    let mut f = Fixture::new(config(2), 3);
    let (id, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 300);

    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Recorded
    );
    // The same attester again does not count twice.
    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Recorded
    );
    assert_eq!(f.berth.approvals(&claim), vec![&f.env, f.attester(0)]);
    assert_eq!(f.berth.balance(&id, &f.token), 0);

    assert_eq!(
        f.berth.attest(&f.attester(2), &claim),
        AttestOutcome::Credited
    );
    assert_eq!(f.berth.balance(&id, &f.token), 300);
    assert_eq!(f.berth.approvals(&claim).len(), 0);
}

#[test]
fn a_dishonest_attester_cannot_block_or_redirect_a_deposit() {
    let mut f = Fixture::new(config(2), 3);
    let (victim, _) = f.open();
    let (thief, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, victim, 300);

    // One attester reports the event with its own account as recipient.
    let mut forged = claim.clone();
    forged.id = thief;
    assert_eq!(
        f.berth.attest(&f.attester(0), &forged),
        AttestOutcome::Recorded
    );
    // The honest majority still gets the true claim through.
    f.berth.attest(&f.attester(1), &claim);
    assert_eq!(
        f.berth.attest(&f.attester(2), &claim),
        AttestOutcome::Credited
    );
    assert_eq!(f.berth.balance(&victim, &f.token), 300);
    assert_eq!(f.berth.balance(&thief, &f.token), 0);
    // And the forged claim is dead from then on.
    assert_eq!(
        f.berth.try_attest(&f.attester(1), &forged),
        Err(Ok(Error::ConflictingReceipt))
    );
}

#[test]
fn only_attesters_can_attest() {
    let mut f = Fixture::new(config(1), 1);
    let (id, owner) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 100);
    assert_eq!(
        f.berth.try_attest(&owner, &claim),
        Err(Ok(Error::NotAttester))
    );
    assert_eq!(
        f.berth.try_attest(&f.admin, &claim),
        Err(Ok(Error::NotAttester))
    );
}

#[test]
fn a_claim_that_is_not_backed_by_tokens_is_refused() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let token = f.token.clone();

    // Nothing was paid at all.
    let invented = f.claim(&token, id, 100);
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &invented),
        Err(Ok(Error::NotBacked))
    );

    // 100 was paid. It can be credited once, by whichever claim comes
    // first, and never beyond what the contract holds.
    f.pay(&token, id, 100);
    let inflated = f.claim(&token, id, 101);
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &inflated),
        Err(Ok(Error::NotBacked))
    );
    let first = f.claim(&token, id, 60);
    let second = f.claim(&token, id, 60);
    f.berth.attest(&f.attester(0), &first);
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &second),
        Err(Ok(Error::NotBacked))
    );
    assert_eq!(f.berth.liabilities(&f.token), 60);
    assert_eq!(f.berth.surplus(&f.token), 40);
}

#[test]
fn bad_claims_are_refused() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let token = f.token.clone();
    f.pay(&token, id, 100);

    let zero = f.claim(&token, id, 0);
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &zero),
        Err(Ok(Error::InvalidAmount))
    );
    let mut future = f.claim(&token, id, 100);
    future.event.ledger = 1_001;
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &future),
        Err(Ok(Error::EventFromFuture))
    );
}

#[test]
fn a_deposit_to_an_unknown_id_goes_to_the_house_account() {
    let mut f = Fixture::new(config(1), 1);
    f.deposit(4242, 90);
    f.deposit(INVOICE_FLAG | 5, 10);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 100);
    assert_eq!(f.berth.liabilities(&f.token), 100);

    // The admin controls the house account and can send the money back.
    let payer = Address::generate(&f.env);
    f.berth.withdraw(&HOUSE_ACCOUNT, &f.token, &payer, &90);
    assert_eq!(f.env.auths()[0].0, f.admin);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&payer), 90);

    // An account opened later with that id does not inherit old money.
    assert_eq!(f.berth.balance(&4242, &f.token), 0);
}

// ---- challenge window ---------------------------------------------------

fn with_window(ledgers: u32) -> Config {
    let mut c = config(1);
    c.maturity_ledgers = ledgers;
    c
}

#[test]
fn a_pending_receipt_is_credited_only_after_the_window() {
    let mut f = Fixture::new(with_window(10), 1);
    let (id, owner) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 500);

    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Pending
    );
    let receipt = f.berth.receipt(&claim.event).unwrap();
    assert_eq!(receipt.status, ReceiptStatus::Pending);
    assert_eq!(receipt.ready_ledger, 1_010);
    // Reserved, but not spendable.
    assert_eq!(f.berth.liabilities(&f.token), 500);
    assert_eq!(f.berth.balance(&id, &f.token), 0);
    assert_eq!(
        f.berth.try_withdraw(&id, &f.token, &owner, &1),
        Err(Ok(Error::InsufficientBalance))
    );
    assert_eq!(
        f.berth.try_finalize(&claim.event),
        Err(Ok(Error::NotMature))
    );
    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Pending
    );

    f.env.ledger().with_mut(|l| l.sequence_number = 1_010);
    f.berth.finalize(&claim.event);
    assert_eq!(f.berth.balance(&id, &f.token), 500);
    assert_eq!(f.berth.liabilities(&f.token), 500);
    assert_eq!(
        f.berth.try_finalize(&claim.event),
        Err(Ok(Error::ReceiptNotPending))
    );
}

#[test]
fn the_admin_can_veto_a_pending_receipt_and_the_true_claim_still_goes_through() {
    let mut f = Fixture::new(with_window(10), 1);
    let (victim, _) = f.open();
    let (thief, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, victim, 500);
    let mut forged = claim.clone();
    forged.id = thief;

    f.berth.attest(&f.attester(0), &forged);
    f.berth.reject(&forged.event);
    assert_eq!(f.env.auths()[0].0, f.admin);

    assert_eq!(f.berth.receipt(&forged.event), None);
    assert_eq!(f.berth.liabilities(&f.token), 0);
    assert_eq!(f.berth.surplus(&f.token), 500);
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &forged),
        Err(Ok(Error::ClaimRejected))
    );
    assert_eq!(
        f.berth.try_finalize(&forged.event),
        Err(Ok(Error::ReceiptNotFound))
    );

    f.berth.attest(&f.attester(0), &claim);
    f.env.ledger().with_mut(|l| l.sequence_number += 10);
    f.berth.finalize(&claim.event);
    assert_eq!(f.berth.balance(&victim, &f.token), 500);
    assert_eq!(f.berth.balance(&thief, &f.token), 0);
    // A credited receipt is final.
    assert_eq!(
        f.berth.try_reject(&claim.event),
        Err(Ok(Error::ReceiptNotPending))
    );
}

// ---- withdrawals, transfers, allowances --------------------------------

#[test]
fn withdraw_pays_out_and_is_signed_by_the_owner() {
    let mut f = Fixture::new(config(1), 1);
    let (id, owner) = f.open();
    f.deposit(id, 1_000);
    let dest = Address::generate(&f.env);

    f.berth.withdraw(&id, &f.token, &dest, &300);

    assert_eq!(f.env.auths()[0].0, owner);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&dest), 300);
    assert_eq!(f.berth.balance(&id, &f.token), 700);
    assert_eq!(f.berth.liabilities(&f.token), 700);
    assert_eq!(f.held(), 700);
    assert_eq!(
        f.berth.try_withdraw(&id, &f.token, &dest, &701),
        Err(Ok(Error::InsufficientBalance))
    );
    assert_eq!(
        f.berth.try_withdraw(&id, &f.token, &dest, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        f.berth.try_withdraw(&99, &f.token, &dest, &1),
        Err(Ok(Error::AccountNotFound))
    );
}

#[test]
fn withdraw_can_target_a_muxed_address() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    f.deposit(id, 1_000);
    let exchange = Address::generate(&f.env);
    let deposit_address = MuxedAddress::new(exchange.clone(), 123_456);

    f.berth.withdraw(&id, &f.token, &deposit_address, &400);

    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&exchange), 400);
}

#[test]
fn nobody_but_the_owner_can_move_an_account() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let (other, _) = f.open();
    f.deposit(id, 1_000);
    let dest = Address::generate(&f.env);

    // Without any signature every moving call fails.
    f.env.set_auths(&[]);
    assert!(f.berth.try_withdraw(&id, &f.token, &dest, &1).is_err());
    assert!(f.berth.try_transfer(&id, &other, &f.token, &1).is_err());
    assert!(f
        .berth
        .try_approve(&id, &dest, &f.token, &1, &2_000)
        .is_err());
    assert!(f.berth.try_set_owner(&id, &dest).is_err());
    assert!(f
        .berth
        .try_transfer_from(&dest, &id, &other, &f.token, &1)
        .is_err());
    assert_eq!(f.berth.balance(&id, &f.token), 1_000);
}

#[test]
fn internal_transfer_moves_a_balance_without_touching_the_token() {
    let mut f = Fixture::new(config(1), 1);
    let (a, owner_a) = f.open();
    let (b, _) = f.open();
    f.deposit(a, 1_000);

    f.berth.transfer(&a, &b, &f.token, &250);

    assert_eq!(f.env.auths()[0].0, owner_a);
    assert_eq!(f.berth.balance(&a, &f.token), 750);
    assert_eq!(f.berth.balance(&b, &f.token), 250);
    assert_eq!(f.berth.liabilities(&f.token), 1_000);
    assert_eq!(f.held(), 1_000);
    assert_eq!(
        f.berth.try_transfer(&a, &9, &f.token, &1),
        Err(Ok(Error::AccountNotFound))
    );
    assert_eq!(
        f.berth.try_transfer(&a, &b, &f.token, &751),
        Err(Ok(Error::InsufficientBalance))
    );
    assert_eq!(
        f.berth.try_transfer(&(INVOICE_FLAG | 1), &b, &f.token, &1),
        Err(Ok(Error::InvalidId))
    );
}

#[test]
fn an_allowance_limits_what_a_spender_can_move() {
    let mut f = Fixture::new(config(1), 1);
    let (a, _) = f.open();
    let (b, _) = f.open();
    f.deposit(a, 1_000);
    let agent = Address::generate(&f.env);

    assert_eq!(
        f.berth.try_transfer_from(&agent, &a, &b, &f.token, &1),
        Err(Ok(Error::AllowanceExceeded))
    );
    f.berth.approve(&a, &agent, &f.token, &100, &1_050);
    assert_eq!(f.berth.allowance(&a, &agent, &f.token), 100);

    f.berth.transfer_from(&agent, &a, &b, &f.token, &60);
    assert_eq!(f.env.auths()[0].0, agent);
    assert_eq!(f.berth.balance(&b, &f.token), 60);
    assert_eq!(f.berth.allowance(&a, &agent, &f.token), 40);
    assert_eq!(
        f.berth.try_transfer_from(&agent, &a, &b, &f.token, &41),
        Err(Ok(Error::AllowanceExceeded))
    );

    // The allowance ends with its last ledger.
    f.env.ledger().with_mut(|l| l.sequence_number = 1_050);
    f.berth.transfer_from(&agent, &a, &b, &f.token, &10);
    f.env.ledger().with_mut(|l| l.sequence_number = 1_051);
    assert_eq!(f.berth.allowance(&a, &agent, &f.token), 0);
    assert_eq!(
        f.berth.try_transfer_from(&agent, &a, &b, &f.token, &1),
        Err(Ok(Error::AllowanceExceeded))
    );

    // Approving 0 revokes.
    f.berth.approve(&a, &agent, &f.token, &50, &2_000);
    f.berth.approve(&a, &agent, &f.token, &0, &2_000);
    assert_eq!(
        f.berth.try_transfer_from(&agent, &a, &b, &f.token, &1),
        Err(Ok(Error::AllowanceExceeded))
    );
    assert_eq!(
        f.berth.try_approve(&a, &agent, &f.token, &-1, &2_000),
        Err(Ok(Error::InvalidAmount))
    );
}

// ---- invoices -----------------------------------------------------------

fn with_fee(bps: u32) -> Config {
    let mut c = config(1);
    c.fee_bps = bps;
    c
}

#[test]
fn an_invoice_settles_when_its_address_is_paid_in_full() {
    let mut f = Fixture::new(with_fee(100), 1);
    let (merchant, owner) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &10_000, &0, &f.memo(), &false);
    assert_eq!(f.env.auths()[0].0, owner);
    assert_eq!(invoice, INVOICE_FLAG | (merchant << 32) | 1);
    assert_eq!(f.berth.invoice_count(&merchant), 1);

    f.deposit(invoice, 10_000);

    let inv = f.berth.invoice(&invoice).unwrap();
    assert_eq!(inv.status, InvoiceStatus::Paid);
    assert_eq!((inv.received, inv.escrow), (10_000, 0));
    assert_eq!(inv.memo, f.memo());
    // 1% fee goes to the fee account, here the house account.
    assert_eq!(f.berth.balance(&merchant, &f.token), 9_900);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 100);
    assert_eq!(f.berth.liabilities(&f.token), 10_000);
}

#[test]
fn every_account_numbers_its_own_invoices() {
    let f = Fixture::new(config(1), 1);
    let (a, _) = f.open();
    let (b, _) = f.open();
    let memo = f.memo();
    let make = |merchant: &u64| {
        f.berth
            .create_invoice(merchant, &f.token, &10, &0, &memo, &false)
    };

    // What one merchant does never moves another merchant's numbers, so
    // their invoices can be created in the same ledger without colliding.
    assert_eq!(make(&a), INVOICE_FLAG | (a << 32) | 1);
    assert_eq!(make(&b), INVOICE_FLAG | (b << 32) | 1);
    assert_eq!(make(&a), INVOICE_FLAG | (a << 32) | 2);
    assert_eq!(make(&HOUSE_ACCOUNT), INVOICE_FLAG | 1);
    assert_eq!(f.berth.invoice_count(&a), 2);
    assert_eq!(f.berth.invoice_count(&b), 1);
    assert_eq!(f.berth.invoice_count(&HOUSE_ACCOUNT), 1);

    assert_eq!(f.berth.invoice_id(&a, &2), INVOICE_FLAG | (a << 32) | 2);
    assert_eq!(
        f.berth
            .invoice(&f.berth.invoice_id(&a, &2))
            .unwrap()
            .merchant,
        a
    );
    assert!(f.berth.invoice(&f.berth.invoice_id(&a, &3)).is_none());
    assert_eq!(f.berth.try_invoice_id(&a, &0), Err(Ok(Error::InvalidId)));
    assert_eq!(
        f.berth.try_invoice_id(&a, &(1 << 32)),
        Err(Ok(Error::InvalidId))
    );
    assert_eq!(
        f.berth.try_invoice_id(&(1 << 31), &1),
        Err(Ok(Error::InvalidId))
    );
}

#[test]
fn ids_run_out_instead_of_overlapping() {
    let f = Fixture::new(config(1), 1);
    let (a, owner) = f.open();
    let memo = f.memo();
    f.env.as_contract(&f.berth.address, || {
        f.env
            .storage()
            .persistent()
            .set(&DataKey::InvoiceCount(a), &(MAX_INVOICE_NUMBER - 1));
        f.env
            .storage()
            .instance()
            .set(&DataKey::NextAccount, &MAX_ACCOUNT_ID);
    });

    // The last number is still given out, the one after it is not.
    assert_eq!(
        f.berth.create_invoice(&a, &f.token, &10, &0, &memo, &false),
        INVOICE_FLAG | (a << 32) | MAX_INVOICE_NUMBER
    );
    assert_eq!(
        f.berth
            .try_create_invoice(&a, &f.token, &10, &0, &memo, &false),
        Err(Ok(Error::OutOfIds))
    );
    assert_eq!(f.berth.open_account(&owner), MAX_ACCOUNT_ID);
    assert_eq!(f.berth.try_open_account(&owner), Err(Ok(Error::OutOfIds)));
}

#[test]
fn partial_payments_add_up() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &false);

    f.deposit(invoice, 400);
    let inv = f.berth.invoice(&invoice).unwrap();
    assert_eq!(inv.status, InvoiceStatus::Open);
    assert_eq!((inv.received, inv.escrow), (400, 400));
    assert_eq!(f.berth.balance(&merchant, &f.token), 0);
    // An open invoice keeps what it holds until it is paid or closed.
    let payer = Address::generate(&f.env);
    assert_eq!(
        f.berth.try_refund_invoice(&invoice, &payer, &400),
        Err(Ok(Error::InvoiceOpen))
    );
    assert_eq!(
        f.berth.try_sweep_invoice(&invoice),
        Err(Ok(Error::InvoiceOpen))
    );

    f.deposit(invoice, 600);
    let inv = f.berth.invoice(&invoice).unwrap();
    assert_eq!(inv.status, InvoiceStatus::Paid);
    assert_eq!((inv.received, inv.escrow), (1_000, 0));
    assert_eq!(f.berth.balance(&merchant, &f.token), 1_000);
}

#[test]
fn an_overpayment_stays_in_escrow_and_can_be_refunded() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, owner) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &false);

    f.deposit(invoice, 1_300);
    // A payment after settlement is escrowed too.
    f.deposit(invoice, 50);

    let inv = f.berth.invoice(&invoice).unwrap();
    assert_eq!(inv.status, InvoiceStatus::Paid);
    assert_eq!((inv.received, inv.escrow), (1_350, 350));
    assert_eq!(f.berth.balance(&merchant, &f.token), 1_000);

    let payer = Address::generate(&f.env);
    f.berth.refund_invoice(&invoice, &payer, &300);
    assert_eq!(f.env.auths()[0].0, owner);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&payer), 300);
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 50);
    assert_eq!(f.berth.liabilities(&f.token), 1_050);
    assert_eq!(
        f.berth.try_refund_invoice(&invoice, &payer, &51),
        Err(Ok(Error::InsufficientEscrow))
    );

    // The merchant keeps the rest.
    assert_eq!(f.berth.sweep_invoice(&invoice), 50);
    assert_eq!(f.berth.balance(&merchant, &f.token), 1_050);
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 0);
    assert_eq!(
        f.berth.try_sweep_invoice(&invoice),
        Err(Ok(Error::InsufficientEscrow))
    );
}

#[test]
fn an_expired_invoice_does_not_settle() {
    let mut f = Fixture::new(with_fee(200), 1);
    let (merchant, _) = f.open();
    let now = f.env.ledger().timestamp();
    assert_eq!(
        f.berth
            .try_create_invoice(&merchant, &f.token, &1_000, &now, &f.memo(), &false),
        Err(Ok(Error::InvalidExpiry))
    );
    let invoice =
        f.berth
            .create_invoice(&merchant, &f.token, &1_000, &(now + 600), &f.memo(), &false);

    // On time, but only part of it.
    f.deposit(invoice, 400);
    f.env.ledger().with_mut(|l| l.timestamp = now + 601);
    assert_eq!(
        f.berth.invoice(&invoice).unwrap().status,
        InvoiceStatus::Expired
    );

    // The rest arrives too late.
    f.deposit(invoice, 600);
    let inv = f.berth.invoice(&invoice).unwrap();
    assert_eq!(inv.status, InvoiceStatus::Expired);
    assert_eq!((inv.received, inv.escrow), (1_000, 1_000));
    assert_eq!(f.berth.balance(&merchant, &f.token), 0);

    // The merchant decides: accept the late payment, with the fee.
    assert_eq!(f.berth.sweep_invoice(&invoice), 980);
    assert_eq!(f.berth.balance(&merchant, &f.token), 980);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 20);
}

#[test]
fn a_cancelled_invoice_refunds_what_it_received() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, owner) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &false);
    f.deposit(invoice, 400);

    f.berth.cancel_invoice(&invoice);
    assert_eq!(f.env.auths()[0].0, owner);
    assert_eq!(
        f.berth.invoice(&invoice).unwrap().status,
        InvoiceStatus::Cancelled
    );
    assert_eq!(
        f.berth.try_cancel_invoice(&invoice),
        Err(Ok(Error::InvoiceClosed))
    );

    let payer = Address::generate(&f.env);
    f.berth.refund_invoice(&invoice, &payer, &400);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&payer), 400);
    assert_eq!(f.berth.liabilities(&f.token), 0);
    assert_eq!(f.held(), 0);
}

#[test]
fn an_invoice_can_be_paid_from_a_balance_or_by_direct_deposit() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let (customer, _) = f.open();
    f.deposit(customer, 5_000);
    let first = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &false);
    let second = f
        .berth
        .create_invoice(&merchant, &f.token, &2_000, &0, &f.memo(), &false);

    f.berth.transfer(&customer, &first, &f.token, &1_000);
    let wallet = Address::generate(&f.env);
    f.fund(&wallet, 2_000);
    f.berth.deposit(&wallet, &second, &f.token, &2_000);

    assert_eq!(f.berth.invoice(&first).unwrap().status, InvoiceStatus::Paid);
    assert_eq!(
        f.berth.invoice(&second).unwrap().status,
        InvoiceStatus::Paid
    );
    assert_eq!(f.berth.balance(&merchant, &f.token), 3_000);
    assert_eq!(f.berth.balance(&customer, &f.token), 4_000);
    assert_eq!(f.berth.liabilities(&f.token), 7_000);
}

#[test]
fn a_spender_with_an_allowance_can_pay_an_invoice() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let (treasury, _) = f.open();
    f.deposit(treasury, 5_000);
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &700, &0, &f.memo(), &false);
    let agent = Address::generate(&f.env);
    f.berth.approve(&treasury, &agent, &f.token, &1_000, &2_000);

    f.berth
        .transfer_from(&agent, &treasury, &invoice, &f.token, &700);

    assert_eq!(
        f.berth.invoice(&invoice).unwrap().status,
        InvoiceStatus::Paid
    );
    assert_eq!(f.berth.balance(&merchant, &f.token), 700);
    assert_eq!(f.berth.allowance(&treasury, &agent, &f.token), 300);
}

#[test]
fn an_invoice_paid_in_the_wrong_token_is_not_settled() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &false);
    let other = new_token(&f.env);

    // Through the contract the mistake is refused.
    let wallet = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &other).mint(&wallet, &1_000);
    assert_eq!(
        f.berth.try_deposit(&wallet, &invoice, &other, &1_000),
        Err(Ok(Error::WrongToken))
    );

    // Sent straight to the address it cannot be refused, so it is parked
    // in the house account for the admin to return.
    let claim = f.pay(&other, invoice, 1_000);
    f.berth.attest(&f.attester(0), &claim);
    assert_eq!(
        f.berth.invoice(&invoice).unwrap().status,
        InvoiceStatus::Open
    );
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &other), 1_000);
    assert_eq!(f.berth.balance(&merchant, &other), 0);
}

#[test]
fn only_the_merchant_controls_an_invoice() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &false);
    f.deposit(invoice, 1_500);
    let anyone = Address::generate(&f.env);

    f.env.set_auths(&[]);
    assert!(f.berth.try_refund_invoice(&invoice, &anyone, &500).is_err());
    assert!(f.berth.try_sweep_invoice(&invoice).is_err());
    assert!(f.berth.try_cancel_invoice(&invoice).is_err());
    assert!(f
        .berth
        .try_create_invoice(&merchant, &f.token, &1, &0, &f.memo(), &false)
        .is_err());
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 500);
}

#[test]
fn invoice_calls_reject_ids_that_are_not_invoices() {
    let f = Fixture::new(config(1), 1);
    let (merchant, owner) = f.open();
    assert_eq!(
        f.berth.try_cancel_invoice(&merchant),
        Err(Ok(Error::InvalidId))
    );
    assert_eq!(
        f.berth.try_sweep_invoice(&(INVOICE_FLAG | 9)),
        Err(Ok(Error::InvoiceNotFound))
    );
    assert_eq!(
        f.berth
            .try_create_invoice(&9, &f.token, &1, &0, &f.memo(), &false),
        Err(Ok(Error::AccountNotFound))
    );
    assert_eq!(
        f.berth
            .try_create_invoice(&merchant, &f.token, &0, &0, &f.memo(), &false),
        Err(Ok(Error::InvalidAmount))
    );
    let _ = owner;
}

// ---- administration -----------------------------------------------------

#[test]
fn pausing_stops_users_but_not_the_admin() {
    let mut f = Fixture::new(with_window(5), 1);
    let (id, owner) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 100);
    f.berth.attest(&f.attester(0), &claim);

    f.berth.set_paused(&true);
    assert_eq!(f.env.auths()[0].0, f.admin);
    assert!(f.berth.paused());

    let dest: MuxedAddress = owner.clone().into();
    assert_eq!(f.berth.try_open_account(&owner), Err(Ok(Error::Paused)));
    assert_eq!(
        f.berth.try_deposit(&owner, &id, &f.token, &1),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &claim),
        Err(Ok(Error::Paused))
    );
    assert_eq!(f.berth.try_finalize(&claim.event), Err(Ok(Error::Paused)));
    assert_eq!(
        f.berth.try_withdraw(&id, &f.token, &dest, &1),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.berth.try_transfer(&id, &id, &f.token, &1),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        f.berth
            .try_create_invoice(&id, &f.token, &1, &0, &f.memo(), &false),
        Err(Ok(Error::Paused))
    );

    // The admin can still veto while paused, then resume.
    f.berth.reject(&claim.event);
    f.berth.set_paused(&false);
    f.berth.open_account(&owner);
}

#[test]
fn admin_handover_takes_two_steps() {
    let f = Fixture::new(config(1), 1);
    let next = Address::generate(&f.env);
    assert_eq!(f.berth.try_accept_admin(), Err(Ok(Error::NoPendingAdmin)));

    f.berth.propose_admin(&next);
    assert_eq!(f.env.auths()[0].0, f.admin);
    assert_eq!(f.berth.admin(), f.admin);
    assert_eq!(f.berth.pending_admin(), Some(next.clone()));

    f.berth.accept_admin();
    assert_eq!(f.env.auths()[0].0, next);
    assert_eq!(f.berth.admin(), next);
    assert_eq!(f.berth.pending_admin(), None);

    f.berth.set_paused(&true);
    assert_eq!(f.env.auths()[0].0, next);
}

#[test]
fn admin_calls_need_the_admin() {
    let f = Fixture::new(config(1), 1);
    let anyone = Address::generate(&f.env);
    f.env.set_auths(&[]);
    assert!(f.berth.try_set_paused(&true).is_err());
    assert!(f.berth.try_set_config(&config(1)).is_err());
    assert!(f
        .berth
        .try_set_attesters(&vec![&f.env, anyone.clone()], &1)
        .is_err());
    assert!(f.berth.try_propose_admin(&anyone).is_err());
    assert!(f
        .berth
        .try_upgrade(&BytesN::from_array(&f.env, &[0; 32]), &None)
        .is_err());
    assert!(!f.berth.paused());
}

#[test]
fn an_allowance_ends_when_the_account_changes_owner() {
    let mut f = Fixture::new(config(1), 1);
    let (id, old_owner) = f.open();
    let (other, _) = f.open();
    let new_owner = Address::generate(&f.env);
    f.berth
        .approve(&id, &old_owner, &f.token, &i128::MAX, &u32::MAX);
    f.berth.set_owner(&id, &new_owner);
    f.deposit(id, 1_000);

    assert_eq!(
        f.berth
            .try_transfer_from(&old_owner, &id, &other, &f.token, &1_000),
        Err(Ok(Error::AllowanceExceeded))
    );
    assert_eq!(f.berth.balance(&id, &f.token), 1_000);

    // The new owner's own allowances work as usual.
    f.berth.approve(&id, &old_owner, &f.token, &400, &u32::MAX);
    f.berth
        .transfer_from(&old_owner, &id, &other, &f.token, &400);
    assert_eq!(f.berth.balance(&other, &f.token), 400);
}

#[test]
fn the_same_event_cannot_be_credited_under_another_ledger_number() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 100);
    // Someone else's deposit is on the ledger, not yet reported.
    let _waiting = f.pay(&token, id, 100);
    f.berth.attest(&f.attester(0), &claim);

    let mut again = claim.clone();
    again.event.ledger -= 1;
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &again),
        Err(Ok(Error::ConflictingReceipt))
    );
    assert_eq!(f.berth.balance(&id, &f.token), 100);
    assert_eq!(f.berth.surplus(&f.token), 100);
    // The receipt is found whatever ledger number the caller gives.
    assert!(f.berth.receipt(&again.event).is_some());
}

#[test]
fn settings_and_claims_that_would_overflow_are_refused_cleanly() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let mut bad = with_window(crate::types::MAX_MATURITY_LEDGERS + 1);
    assert_eq!(f.berth.try_set_config(&bad), Err(Ok(Error::InvalidConfig)));
    bad.maturity_ledgers = crate::types::MAX_MATURITY_LEDGERS;
    f.berth.set_config(&bad);

    f.deposit(id, 50);
    let token = f.token.clone();
    let huge = f.claim(&token, id, i128::MAX);
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &huge),
        Err(Ok(Error::NotBacked))
    );
}

#[test]
fn an_overdue_invoice_is_closed_once() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let expires = f.env.ledger().timestamp() + 10;
    let inv = f
        .berth
        .create_invoice(&merchant, &f.token, &500, &expires, &f.memo(), &false);
    f.env.ledger().with_mut(|l| l.timestamp += 11);
    f.deposit(inv, 200);
    let stored = f.berth.invoice(&inv).unwrap();
    assert_eq!(stored.status, InvoiceStatus::Expired);
    assert_eq!(stored.escrow, 200);
    f.deposit(inv, 100);
    assert_eq!(f.berth.invoice(&inv).unwrap().escrow, 300);
}

#[test]
fn a_mistaken_veto_can_be_undone() {
    let mut f = Fixture::new(with_window(10), 1);
    let (id, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 500);
    let hash = f.berth.claim_hash(&claim);

    assert_eq!(
        f.berth.try_reinstate(&hash),
        Err(Ok(Error::ClaimNotRejected))
    );
    f.berth.attest(&f.attester(0), &claim);
    f.berth.reject(&claim.event);
    assert!(f.berth.is_rejected(&hash));
    assert_eq!(
        f.berth.try_attest(&f.attester(0), &claim),
        Err(Ok(Error::ClaimRejected))
    );

    f.berth.reinstate(&hash);
    assert_eq!(f.env.auths()[0].0, f.admin);
    assert!(!f.berth.is_rejected(&hash));
    // Reinstating credits nothing by itself.
    assert_eq!(f.berth.receipt(&claim.event), None);
    assert_eq!(f.berth.liabilities(&f.token), 0);

    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Pending
    );
    f.env.ledger().with_mut(|l| l.sequence_number += 10);
    f.berth.finalize(&claim.event);
    assert_eq!(f.berth.balance(&id, &f.token), 500);
}

#[test]
fn approvals_of_removed_attesters_do_not_count() {
    let mut f = Fixture::new(config(2), 3);
    let (id, _) = f.open();
    let token = f.token.clone();
    let claim = f.pay(&token, id, 500);
    let (a, b, c) = (f.attester(0), f.attester(1), f.attester(2));

    assert_eq!(f.berth.attest(&a, &claim), AttestOutcome::Recorded);
    // The first attester is removed before a second one agrees.
    f.berth
        .set_attesters(&vec![&f.env, b.clone(), c.clone()], &2);
    assert_eq!(f.berth.approvals(&claim).len(), 0);
    assert_eq!(f.berth.attest(&b, &claim), AttestOutcome::Recorded);
    assert_eq!(f.berth.balance(&id, &f.token), 0);
    assert_eq!(f.berth.attest(&c, &claim), AttestOutcome::Credited);
    assert_eq!(f.berth.balance(&id, &f.token), 500);
}

#[test]
fn attesters_and_threshold_change_together() {
    let mut f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let old = f.attester(0);
    let a = Address::generate(&f.env);
    let b = Address::generate(&f.env);

    assert_eq!(
        f.berth
            .try_set_attesters(&vec![&f.env, a.clone(), b.clone()], &3),
        Err(Ok(Error::InvalidConfig))
    );
    f.berth
        .set_attesters(&vec![&f.env, a.clone(), b.clone()], &2);
    assert_eq!(f.berth.config().threshold, 2);

    let token = f.token.clone();
    let claim = f.pay(&token, id, 100);
    assert_eq!(
        f.berth.try_attest(&old, &claim),
        Err(Ok(Error::NotAttester))
    );
    assert_eq!(f.berth.attest(&a, &claim), AttestOutcome::Recorded);
    assert_eq!(f.berth.attest(&b, &claim), AttestOutcome::Credited);

    // The threshold cannot be raised above the number of attesters.
    assert_eq!(
        f.berth.try_set_config(&config(3)),
        Err(Ok(Error::InvalidConfig))
    );
}

#[test]
fn fees_can_go_to_a_dedicated_account() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let (treasury, _) = f.open();
    let mut c = with_fee(250);
    c.fee_account = treasury;
    f.berth.set_config(&c);
    let mut bad = c.clone();
    bad.fee_account = INVOICE_FLAG | 1;
    assert_eq!(f.berth.try_set_config(&bad), Err(Ok(Error::InvalidConfig)));

    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &10_000, &0, &f.memo(), &false);
    f.deposit(invoice, 10_000);

    assert_eq!(f.berth.balance(&merchant, &f.token), 9_750);
    assert_eq!(f.berth.balance(&treasury, &f.token), 250);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 0);
}

// ---- the invariant ------------------------------------------------------

/// Runs a long pseudo-random sequence of every money-moving call and checks
/// after each step that the books balance: the liabilities equal the sum of
/// all balances, escrows and pending receipts, and never exceed the tokens
/// the contract holds.
#[test]
fn the_books_always_balance() {
    // The run must actually have exercised the interesting paths.
    let run = books_balance(0x5eed_cafe);
    assert!(run.invoices > 20);
    assert!(run.forged_accepted > 0 && run.forged_refused > 0);
    assert!(run.charges > 5);
    assert!(run.collected > 5);
}

/// The same check from many other starting points. Slow, so it runs only
/// on request: `cargo test -- --ignored`.
#[test]
#[ignore]
fn the_books_always_balance_from_many_seeds() {
    let (mut accepted, mut refused) = (0, 0);
    for seed in 1..=40u64 {
        let run = books_balance(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        accepted += run.forged_accepted;
        refused += run.forged_refused;
    }
    assert!(accepted > 0 && refused > 0);
}

struct Run {
    charges: u32,
    collected: u32,
    invoices: usize,
    forged_accepted: u32,
    forged_refused: u32,
}

fn books_balance(start: u64) -> Run {
    let mut f = Fixture::new(
        Config {
            threshold: 1,
            maturity_ledgers: 3,
            open_registration: true,
            fee_bps: 150,
            fee_account: HOUSE_ACCOUNT,
        },
        1,
    );
    let token = f.token.clone();
    let drop_code = f.env.deployer().upload_contract_wasm(DROP_WASM);
    f.berth.set_drop_code(&drop_code);
    let mut accounts = std::vec::Vec::new();
    for _ in 0..4 {
        accounts.push(f.open().0);
    }
    let mut invoices: std::vec::Vec<u64> = std::vec::Vec::new();
    let mut pending: std::vec::Vec<Claim> = std::vec::Vec::new();
    let mut collected = 0u32;
    let outside = Address::generate(&f.env);

    let (mut forged_accepted, mut forged_refused) = (0u32, 0u32);
    let mut subscriptions: std::vec::Vec<(u64, u32)> = std::vec::Vec::new();
    let mut charges = 0u32;

    let mut seed: u64 = start;
    let mut next = |bound: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % bound
    };

    for step in 0..700 {
        let a = accounts[next(4) as usize];
        let b = accounts[next(4) as usize];
        let amount = 1 + next(900) as i128;
        match next(21) {
            11 => {
                // A dishonest attester claims a payment that never
                // happened. It may be accepted only while the contract
                // holds tokens nobody has been credited for, and never
                // beyond them.
                let forged = f.claim(&token, a, amount);
                let room = f.berth.surplus(&token);
                match f.berth.try_attest(&f.attester(0), &forged) {
                    Ok(_) => {
                        assert!(amount <= room, "step {step}");
                        forged_accepted += 1;
                        pending.push(forged);
                    }
                    Err(e) => {
                        assert_eq!(e, Ok(Error::NotBacked), "step {step}");
                        assert!(amount > room, "step {step}");
                        forged_refused += 1;
                    }
                }
            }
            12 => {
                // Tokens arrive that no attester reports yet.
                let payer = Address::generate(&f.env);
                f.fund(&payer, amount);
                TokenClient::new(&f.env, &token).transfer(&payer, &f.berth.address, &amount);
            }
            0 | 1 => {
                // A deposit to an account, an invoice or an unknown id.
                let target = match next(4) {
                    0 if !invoices.is_empty() => invoices[next(invoices.len() as u64) as usize],
                    1 => 9_999,
                    _ => a,
                };
                let claim = f.pay(&token, target, amount);
                f.berth.attest(&f.attester(0), &claim);
                pending.push(claim);
            }
            2 => {
                let wallet = Address::generate(&f.env);
                f.fund(&wallet, amount);
                f.berth.deposit(&wallet, &a, &token, &amount);
            }
            3 => {
                let _ = f.berth.try_withdraw(&a, &token, &outside, &amount);
            }
            4 => {
                let _ = f.berth.try_transfer(&a, &b, &token, &amount);
            }
            5 => {
                let expires = if next(2) == 0 {
                    0
                } else {
                    f.env.ledger().timestamp() + 1 + next(40)
                };
                invoices.push(f.berth.create_invoice(
                    &a,
                    &token,
                    &amount,
                    &expires,
                    &f.memo(),
                    &(next(2) == 0),
                ));
            }
            6 if !invoices.is_empty() => {
                let inv = invoices[next(invoices.len() as u64) as usize];
                let _ = f.berth.try_transfer(&a, &inv, &token, &amount);
            }
            7 if !invoices.is_empty() => {
                let inv = invoices[next(invoices.len() as u64) as usize];
                let _ = f.berth.try_cancel_invoice(&inv);
                let _ = f.berth.try_refund_invoice(&inv, &outside, &amount);
            }
            8 if !invoices.is_empty() => {
                let inv = invoices[next(invoices.len() as u64) as usize];
                let _ = f.berth.try_sweep_invoice(&inv);
            }
            13 if a != b => {
                // An account starts splitting or forwarding its income.
                let mut shares = Vec::new(&f.env);
                if next(3) != 0 {
                    shares.push_back(Share {
                        to: b,
                        bps: 1 + next(6_000) as u32,
                    });
                    if next(2) == 0 {
                        shares.push_back(Share {
                            to: HOUSE_ACCOUNT,
                            bps: 1 + next(3_000) as u32,
                        });
                    }
                }
                let forward = if shares.is_empty() || next(2) == 0 {
                    Some(outside.clone())
                } else {
                    None
                };
                f.berth.set_rule(&a, &Rule { shares, forward });
            }
            14 => {
                f.berth.clear_rule(&a);
            }
            15 if a != b => {
                let number = f.berth.subscribe(
                    &a,
                    &Terms {
                        merchant: b,
                        token: token.clone(),
                        limit: amount,
                        period: 20 + next(60),
                        max_total: if next(2) == 0 { 0 } else { amount * 3 },
                        expires_at: 0,
                    },
                );
                subscriptions.push((a, number));
            }
            16 | 17 if !subscriptions.is_empty() => {
                let (payer, number) = subscriptions[next(subscriptions.len() as u64) as usize];
                if next(8) == 0 {
                    let owner = f.berth.account(&payer).unwrap().owner;
                    f.berth.cancel_subscription(&owner, &payer, &number);
                }
                let before = f.berth.subscription(&payer, &number).unwrap();
                let room = f.berth.chargeable(&payer, &number);
                let charged = f.berth.try_charge(&payer, &number, &amount).is_ok();
                // A charge goes through exactly when the subscriber's
                // limits and balance leave room for it.
                assert_eq!(charged, amount <= room, "step {step}");
                let after = f.berth.subscription(&payer, &number).unwrap();
                assert!(after.charged_in_period <= after.limit, "step {step}");
                assert!(
                    after.max_total == 0 || after.charged_total <= after.max_total,
                    "step {step}"
                );
                assert!(after.charged_total >= before.charged_total, "step {step}");
                charges += charged as u32;
            }
            9 if !pending.is_empty() => {
                let claim = pending.remove(next(pending.len() as u64) as usize);
                if next(5) == 0 {
                    let _ = f.berth.try_reject(&claim.event);
                } else if f.berth.try_finalize(&claim.event).is_err() {
                    pending.push(claim);
                }
            }
            19 => {
                // A plain transfer to the drop address of an account or an
                // invoice, now and then of nothing at all. Nothing is credited
                // until someone collects.
                let id = match next(5) {
                    0 | 1 if !invoices.is_empty() => invoices[next(invoices.len() as u64) as usize],
                    // An id that names nothing: the house account gets it.
                    2 => 5_000 + next(3),
                    _ => a,
                };
                f.drop_in(id, amount);
            }
            20 => {
                let id = match next(5) {
                    0 | 1 if !invoices.is_empty() => invoices[next(invoices.len() as u64) as usize],
                    // An id that names nothing: the house account gets it.
                    2 => 5_000 + next(3),
                    _ => a,
                };
                let waiting = f.berth.collectable(&id, &token);
                match f.berth.try_collect(&id, &token) {
                    Ok(Ok(got)) => {
                        assert_eq!(got, waiting, "step {step}");
                        collected += 1;
                    }
                    _ => assert_eq!(waiting, 0, "step {step}"),
                }
            }
            _ => {
                f.env.ledger().with_mut(|l| {
                    l.sequence_number += 2;
                    l.timestamp += 10;
                });
            }
        }

        let mut owed = f.berth.balance(&HOUSE_ACCOUNT, &token);
        for id in &accounts {
            owed += f.berth.balance(id, &token);
        }
        for inv in &invoices {
            owed += f.berth.invoice(inv).unwrap().escrow;
        }
        for claim in &pending {
            if let Some(receipt) = f.berth.receipt(&claim.event) {
                if receipt.status == ReceiptStatus::Pending {
                    owed += receipt.amount;
                }
            }
        }
        assert_eq!(owed, f.berth.liabilities(&token), "step {step}");
        assert!(f.berth.surplus(&token) >= 0, "step {step}");
    }
    Run {
        invoices: invoices.len(),
        forged_accepted,
        forged_refused,
        charges,
        collected,
    }
}

// ---- rules ----------------------------------------------------------------

fn share(to: u64, bps: u32) -> Share {
    Share { to, bps }
}

fn rule(env: &Env, shares: &[Share], forward: Option<Address>) -> Rule {
    Rule {
        shares: Vec::from_slice(env, shares),
        forward,
    }
}

#[test]
fn a_split_rule_divides_every_deposit_the_moment_it_is_credited() {
    let mut f = Fixture::new(config(1), 1);
    let (shop, owner) = f.open();
    let (supplier, _) = f.open();
    f.berth.set_rule(
        &shop,
        &rule(
            &f.env,
            &[share(supplier, 2_500), share(HOUSE_ACCOUNT, 500)],
            None,
        ),
    );
    assert_eq!(f.env.auths()[0].0, owner);

    f.deposit(shop, 1_000);
    assert_eq!(f.berth.balance(&shop, &f.token), 700);
    assert_eq!(f.berth.balance(&supplier, &f.token), 250);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 50);
    assert_eq!(f.berth.liabilities(&f.token), 1_000);

    // Shares round down and the remainder stays with the account.
    f.deposit(shop, 3);
    assert_eq!(f.berth.balance(&shop, &f.token), 703);
    assert_eq!(f.berth.balance(&supplier, &f.token), 250);

    // A direct deposit is income as well.
    let wallet = Address::generate(&f.env);
    f.fund(&wallet, 400);
    f.berth.deposit(&wallet, &shop, &f.token, &400);
    assert_eq!(f.berth.balance(&supplier, &f.token), 350);
    assert_eq!(f.berth.liabilities(&f.token), f.held());
}

#[test]
fn a_forward_rule_sends_deposits_straight_out_of_the_contract() {
    let mut f = Fixture::new(config(1), 1);
    let (shop, _) = f.open();
    let (partner, _) = f.open();
    let wallet = Address::generate(&f.env);
    f.berth
        .set_rule(&shop, &rule(&f.env, &[], Some(wallet.clone())));

    f.deposit(shop, 1_000);
    let token = TokenClient::new(&f.env, &f.token);
    assert_eq!(token.balance(&wallet), 1_000);
    assert_eq!(f.berth.balance(&shop, &f.token), 0);
    assert_eq!(f.berth.liabilities(&f.token), 0);
    assert_eq!(f.held(), 0);

    // Shares first, then whatever is left is forwarded.
    f.berth.set_rule(
        &shop,
        &rule(&f.env, &[share(partner, 3_000)], Some(wallet.clone())),
    );
    f.deposit(shop, 1_000);
    assert_eq!(f.berth.balance(&partner, &f.token), 300);
    assert_eq!(token.balance(&wallet), 1_700);
    assert_eq!(f.berth.balance(&shop, &f.token), 0);
    assert_eq!(f.berth.liabilities(&f.token), 300);
    assert_eq!(f.held(), 300);
}

#[test]
fn a_rule_acts_on_income_only_and_never_chains() {
    let mut f = Fixture::new(with_fee(100), 1);
    let (shop, _) = f.open();
    let (partner, _) = f.open();
    let (other, _) = f.open();
    f.berth
        .set_rule(&shop, &rule(&f.env, &[share(partner, 5_000)], None));
    // The partner has a rule of its own. A share it receives is not income,
    // so that rule does not act on it.
    f.berth
        .set_rule(&partner, &rule(&f.env, &[share(other, 5_000)], None));

    f.deposit(shop, 1_000);
    assert_eq!(f.berth.balance(&shop, &f.token), 500);
    assert_eq!(f.berth.balance(&partner, &f.token), 500);
    assert_eq!(f.berth.balance(&other, &f.token), 0);

    // Moving money between accounts is not income either.
    f.berth.transfer(&partner, &shop, &f.token, &200);
    assert_eq!(f.berth.balance(&shop, &f.token), 700);
    assert_eq!(f.berth.balance(&partner, &f.token), 300);

    // Invoice proceeds are: the fee comes off first, the rule splits the rest.
    let invoice = f
        .berth
        .create_invoice(&shop, &f.token, &1_000, &0, &f.memo(), &false);
    f.deposit(invoice, 1_000);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 10);
    assert_eq!(f.berth.balance(&shop, &f.token), 700 + 495);
    assert_eq!(f.berth.balance(&partner, &f.token), 300 + 495);
    assert_eq!(f.berth.liabilities(&f.token), f.held());
}

#[test]
fn a_rule_must_make_sense_and_belongs_to_the_owner() {
    let f = Fixture::new(config(1), 1);
    let (a, _) = f.open();
    let (b, _) = f.open();
    let wallet = Address::generate(&f.env);
    let bad = |r: Rule| f.berth.try_set_rule(&a, &r);

    assert_eq!(bad(rule(&f.env, &[], None)), Err(Ok(Error::InvalidRule)));
    assert_eq!(
        bad(rule(&f.env, &[share(b, 0)], None)),
        Err(Ok(Error::InvalidRule))
    );
    assert_eq!(
        bad(rule(
            &f.env,
            &[share(b, 6_000), share(HOUSE_ACCOUNT, 4_001)],
            None
        )),
        Err(Ok(Error::InvalidRule))
    );
    assert_eq!(
        bad(rule(&f.env, &[share(a, 100)], None)),
        Err(Ok(Error::InvalidRule))
    );
    assert_eq!(
        bad(rule(&f.env, &[share(b, 100), share(b, 100)], None)),
        Err(Ok(Error::InvalidRule))
    );
    assert_eq!(
        bad(rule(&f.env, &[share(INVOICE_FLAG | 1, 100)], None)),
        Err(Ok(Error::InvalidRule))
    );
    assert_eq!(
        bad(rule(&f.env, &[share(77, 100)], None)),
        Err(Ok(Error::AccountNotFound))
    );
    assert_eq!(
        bad(rule(&f.env, &[], Some(f.berth.address.clone()))),
        Err(Ok(Error::InvalidRule))
    );
    let mut many = std::vec::Vec::new();
    for _ in 0..9 {
        many.push(share(f.open().0, 100));
    }
    assert_eq!(bad(rule(&f.env, &many, None)), Err(Ok(Error::InvalidRule)));
    assert_eq!(
        f.berth
            .try_set_rule(&HOUSE_ACCOUNT, &rule(&f.env, &[share(b, 100)], None)),
        Err(Ok(Error::InvalidId))
    );

    // Everything at once is fine: all of it shared, nothing left to forward.
    let all = rule(&f.env, &[share(b, 10_000)], Some(wallet));
    f.berth.set_rule(&a, &all);
    assert_eq!(f.berth.rule(&a), Some(all));
    f.berth.clear_rule(&a);
    assert_eq!(f.berth.rule(&a), None);
}

#[test]
fn a_rule_does_not_outlive_its_owner() {
    let mut f = Fixture::new(config(1), 1);
    let (shop, _) = f.open();
    let old_wallet = Address::generate(&f.env);
    f.berth
        .set_rule(&shop, &rule(&f.env, &[], Some(old_wallet.clone())));

    f.berth.set_owner(&shop, &Address::generate(&f.env));
    assert_eq!(f.berth.rule(&shop), None);
    f.deposit(shop, 500);
    assert_eq!(f.berth.balance(&shop, &f.token), 500);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&old_wallet), 0);
}

/// A token that refuses to pay one address, like an asset whose receiver
/// has no trustline.
mod fussy {
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, MuxedAddress};

    #[contracttype]
    enum Key {
        Balance(Address),
        Blocked,
    }

    #[contract]
    pub struct FussyToken;

    #[contractimpl]
    impl FussyToken {
        pub fn mint(env: Env, to: Address, amount: i128) {
            let key = Key::Balance(to);
            let now: i128 = env.storage().persistent().get(&key).unwrap_or(0);
            env.storage().persistent().set(&key, &(now + amount));
        }

        pub fn block(env: Env, who: Address) {
            env.storage().persistent().set(&Key::Blocked, &who);
        }

        pub fn balance(env: Env, id: Address) -> i128 {
            env.storage()
                .persistent()
                .get(&Key::Balance(id))
                .unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
            let to = to.address();
            let blocked: Option<Address> = env.storage().persistent().get(&Key::Blocked);
            if blocked == Some(to.clone()) {
                panic!("this address cannot receive the token");
            }
            let have = Self::balance(env.clone(), from.clone());
            assert!(have >= amount, "balance too low");
            env.storage()
                .persistent()
                .set(&Key::Balance(from), &(have - amount));
            Self::mint(env, to, amount);
        }
    }
}

#[test]
fn a_deposit_is_still_credited_when_the_token_refuses_to_forward_it() {
    let mut f = Fixture::new(config(1), 1);
    let fussy_id = f.env.register(fussy::FussyToken, ());
    let fussy = fussy::FussyTokenClient::new(&f.env, &fussy_id);
    let (shop, _) = f.open();
    let wallet = Address::generate(&f.env);
    f.berth
        .set_rule(&shop, &rule(&f.env, &[], Some(wallet.clone())));
    fussy.block(&wallet);

    // 600 of the fussy token arrive at the shop's address.
    fussy.mint(&f.berth.address, &600);
    let claim = f.claim(&fussy_id, shop, 600);
    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Credited
    );
    assert_eq!(f.berth.balance(&shop, &fussy_id), 600);
    assert_eq!(f.berth.liabilities(&fussy_id), 600);
    assert_eq!(fussy.balance(&f.berth.address), 600);
    assert_eq!(fussy.balance(&wallet), 0);

    // An invoice that returns excess keeps it when the sender cannot be paid.
    let invoice = f
        .berth
        .create_invoice(&shop, &fussy_id, &100, &0, &f.memo(), &true);
    fussy.mint(&f.berth.address, &150);
    let mut claim = f.claim(&fussy_id, invoice, 150);
    claim.from = Some(wallet.clone());
    f.berth.attest(&f.attester(0), &claim);
    let state = f.berth.invoice(&invoice).unwrap();
    assert_eq!(state.status, InvoiceStatus::Paid);
    assert_eq!((state.received, state.escrow), (150, 50));
    assert_eq!(f.berth.liabilities(&fussy_id), 750);
}

// ---- invoices that return what they did not ask for ------------------------

#[test]
fn an_exact_invoice_returns_the_overpayment_to_the_sender() {
    let mut f = Fixture::new(with_fee(100), 1);
    let (merchant, _) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &true);
    let token = TokenClient::new(&f.env, &f.token);

    // A part payment is kept: it was asked for.
    let first = f.pay(&f.token.clone(), invoice, 400);
    f.berth.attest(&f.attester(0), &first);
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 400);

    // 900 more settles it and 300 goes back to whoever sent the 900.
    let second = f.pay(&f.token.clone(), invoice, 900);
    let sender = second.from.clone().unwrap();
    f.berth.attest(&f.attester(0), &second);
    let state = f.berth.invoice(&invoice).unwrap();
    assert_eq!(state.status, InvoiceStatus::Paid);
    assert_eq!((state.received, state.escrow), (1_000, 0));
    assert_eq!(token.balance(&sender), 300);
    assert_eq!(f.berth.balance(&merchant, &f.token), 990);
    assert_eq!(f.berth.liabilities(&f.token), 1_000);
    assert_eq!(f.held(), 1_000);

    // Once it is paid, anything more goes back whole.
    let third = f.pay(&f.token.clone(), invoice, 250);
    let late = third.from.clone().unwrap();
    f.berth.attest(&f.attester(0), &third);
    assert_eq!(token.balance(&late), 250);
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 0);
    assert_eq!(f.held(), 1_000);
}

#[test]
fn an_exact_invoice_returns_late_and_internal_payments_too() {
    let mut f = Fixture::new(config(1), 1);
    let (merchant, _) = f.open();
    let (buyer, _) = f.open();
    let token = TokenClient::new(&f.env, &f.token);
    let expires = f.env.ledger().timestamp() + 60;
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &500, &expires, &f.memo(), &true);

    // Paid from a balance inside the contract: the excess returns to that
    // balance.
    f.deposit(buyer, 1_000);
    f.berth.transfer(&buyer, &invoice, &f.token, &800);
    assert_eq!(f.berth.balance(&buyer, &f.token), 500);
    assert_eq!(f.berth.balance(&merchant, &f.token), 500);

    // A second invoice expires before its payment is credited. With a
    // challenge window the return happens when the credit becomes final.
    let mut windowed = with_window(5);
    windowed.threshold = 1;
    f.berth.set_config(&windowed);
    let late_invoice =
        f.berth
            .create_invoice(&merchant, &f.token, &500, &expires, &f.memo(), &true);
    let claim = f.pay(&f.token.clone(), late_invoice, 500);
    let sender = claim.from.clone().unwrap();
    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Pending
    );
    f.env.ledger().with_mut(|l| {
        l.sequence_number += 5;
        l.timestamp += 120;
    });
    f.berth.finalize(&claim.event);
    let state = f.berth.invoice(&late_invoice).unwrap();
    assert_eq!(state.status, InvoiceStatus::Expired);
    assert_eq!((state.received, state.escrow), (0, 0));
    assert_eq!(token.balance(&sender), 500);
    assert_eq!(f.berth.liabilities(&f.token), f.held());

    // A payment whose sender is unknown stays in escrow for the merchant.
    let mut unknown = f.pay(&f.token.clone(), late_invoice, 70);
    unknown.from = None;
    f.berth.attest(&f.attester(0), &unknown);
    f.env.ledger().with_mut(|l| l.sequence_number += 5);
    f.berth.finalize(&unknown.event);
    assert_eq!(f.berth.invoice(&late_invoice).unwrap().escrow, 70);
}

#[test]
fn the_sender_is_part_of_what_attesters_agree_on() {
    let mut f = Fixture::new(config(2), 2);
    let (merchant, _) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &100, &0, &f.memo(), &true);
    let claim = f.pay(&f.token.clone(), invoice, 300);
    let thief = Address::generate(&f.env);

    // One attester names itself as the sender to collect the return.
    let mut forged = claim.clone();
    forged.from = Some(thief.clone());
    assert_eq!(
        f.berth.attest(&f.attester(0), &forged),
        AttestOutcome::Recorded
    );
    // The honest one reports the real sender. The two claims differ, so
    // neither has two approvals yet.
    assert_eq!(
        f.berth.attest(&f.attester(1), &claim),
        AttestOutcome::Recorded
    );
    assert_eq!(
        f.berth.attest(&f.attester(0), &claim),
        AttestOutcome::Credited
    );
    let token = TokenClient::new(&f.env, &f.token);
    assert_eq!(token.balance(&thief), 0);
    assert_eq!(token.balance(&claim.from.unwrap()), 200);
}

// ---- subscriptions ---------------------------------------------------------

fn terms(f: &Fixture, merchant: u64, limit: i128, period: u64, max_total: i128) -> Terms {
    Terms {
        merchant,
        token: f.token.clone(),
        limit,
        period,
        max_total,
        expires_at: 0,
    }
}

const MONTH: u64 = 30 * 24 * 3600;

fn pass(f: &Fixture, seconds: u64) {
    f.env.ledger().with_mut(|l| {
        l.timestamp += seconds;
        l.sequence_number += 1;
    });
}

#[test]
fn a_subscription_lets_the_merchant_charge_up_to_the_limit_each_period() {
    let mut f = Fixture::new(config(1), 1);
    let (buyer, buyer_owner) = f.open();
    let (merchant, merchant_owner) = f.open();
    f.deposit(buyer, 1_000);

    let number = f
        .berth
        .subscribe(&buyer, &terms(&f, merchant, 100, MONTH, 0));
    assert_eq!(f.env.auths()[0].0, buyer_owner);
    assert_eq!(number, 1);
    assert_eq!(f.berth.subscription_count(&buyer), 1);
    assert_eq!(f.berth.chargeable(&buyer, &number), 100);

    // The merchant charges with its own key, in parts if it likes.
    f.berth.charge(&buyer, &number, &60);
    assert_eq!(f.env.auths()[0].0, merchant_owner);
    f.berth.charge(&buyer, &number, &40);
    assert_eq!(f.berth.balance(&merchant, &f.token), 100);
    assert_eq!(f.berth.balance(&buyer, &f.token), 900);
    assert_eq!(f.berth.chargeable(&buyer, &number), 0);
    assert_eq!(
        f.berth.try_charge(&buyer, &number, &1),
        Err(Ok(Error::LimitExceeded))
    );

    // A new period gives a new limit. Skipped periods are not owed.
    pass(&f, 3 * MONTH + 5);
    assert_eq!(f.berth.chargeable(&buyer, &number), 100);
    assert_eq!(
        f.berth.try_charge(&buyer, &number, &101),
        Err(Ok(Error::LimitExceeded))
    );
    f.berth.charge(&buyer, &number, &100);
    let sub = f.berth.subscription(&buyer, &number).unwrap();
    assert_eq!((sub.charged_in_period, sub.charged_total), (100, 200));
    // Periods stay aligned to when the subscription began.
    assert_eq!(sub.period_start, 1_800_000_000 + 3 * MONTH);
    assert_eq!(f.berth.liabilities(&f.token), 1_000);
}

#[test]
fn a_subscription_never_takes_more_than_the_subscriber_allowed_in_total() {
    let mut f = Fixture::new(config(1), 1);
    let (buyer, _) = f.open();
    let (merchant, _) = f.open();
    f.deposit(buyer, 1_000);
    let mut t = terms(&f, merchant, 100, MONTH, 250);
    t.expires_at = f.env.ledger().timestamp() + 10 * MONTH;
    let number = f.berth.subscribe(&buyer, &t);

    f.berth.charge(&buyer, &number, &100);
    pass(&f, MONTH);
    f.berth.charge(&buyer, &number, &100);
    pass(&f, MONTH);
    // 50 is all the total leaves, whatever the period allows.
    assert_eq!(f.berth.chargeable(&buyer, &number), 50);
    assert_eq!(
        f.berth.try_charge(&buyer, &number, &51),
        Err(Ok(Error::LimitExceeded))
    );
    f.berth.charge(&buyer, &number, &50);
    pass(&f, MONTH);
    assert_eq!(f.berth.chargeable(&buyer, &number), 0);
    assert_eq!(
        f.berth.try_charge(&buyer, &number, &1),
        Err(Ok(Error::LimitExceeded))
    );

    // A second subscription has its own limits, and ends on its date.
    let mut short = terms(&f, merchant, 100, MONTH, 0);
    short.expires_at = f.env.ledger().timestamp() + 100;
    let second = f.berth.subscribe(&buyer, &short);
    assert_eq!(second, 2);
    f.berth.charge(&buyer, &second, &10);
    pass(&f, 101);
    assert_eq!(f.berth.chargeable(&buyer, &second), 0);
    assert_eq!(
        f.berth.try_charge(&buyer, &second, &10),
        Err(Ok(Error::SubscriptionEnded))
    );
}

#[test]
fn a_charge_cannot_exceed_the_balance_and_only_the_merchant_charges() {
    let mut f = Fixture::new(config(1), 1);
    let (buyer, _) = f.open();
    let (merchant, merchant_owner) = f.open();
    f.deposit(buyer, 30);
    let number = f
        .berth
        .subscribe(&buyer, &terms(&f, merchant, 100, MONTH, 0));

    assert_eq!(f.berth.chargeable(&buyer, &number), 30);
    assert_eq!(
        f.berth.try_charge(&buyer, &number, &31),
        Err(Ok(Error::InsufficientBalance))
    );
    // A failed charge used none of the limit.
    assert_eq!(
        f.berth
            .subscription(&buyer, &number)
            .unwrap()
            .charged_in_period,
        0
    );
    assert_eq!(
        f.berth.try_charge(&buyer, &9, &1),
        Err(Ok(Error::SubscriptionNotFound))
    );
    assert_eq!(
        f.berth.try_charge(&buyer, &number, &0),
        Err(Ok(Error::InvalidAmount))
    );

    // With real signatures, the buyer cannot charge its own subscription
    // on the merchant's behalf, and a stranger cannot either.
    f.env.set_auths(&[]);
    assert!(f.berth.try_charge(&buyer, &number, &10).is_err());
    f.env.mock_all_auths();
    f.berth.charge(&buyer, &number, &10);
    assert_eq!(f.env.auths()[0].0, merchant_owner);
}

#[test]
fn either_side_can_end_a_subscription_and_nobody_else() {
    let mut f = Fixture::new(config(1), 1);
    let (buyer, buyer_owner) = f.open();
    let (merchant, merchant_owner) = f.open();
    f.deposit(buyer, 1_000);
    let stranger = Address::generate(&f.env);
    let t = terms(&f, merchant, 100, MONTH, 0);

    let first = f.berth.subscribe(&buyer, &t);
    assert_eq!(
        f.berth.try_cancel_subscription(&stranger, &buyer, &first),
        Err(Ok(Error::NotParty))
    );
    f.berth.cancel_subscription(&buyer_owner, &buyer, &first);
    assert!(!f.berth.subscription(&buyer, &first).unwrap().active);
    assert_eq!(
        f.berth.try_charge(&buyer, &first, &1),
        Err(Ok(Error::SubscriptionEnded))
    );

    let second = f.berth.subscribe(&buyer, &t);
    f.berth
        .cancel_subscription(&merchant_owner, &buyer, &second);
    assert_eq!(f.berth.chargeable(&buyer, &second), 0);

    // Selling the account ends what its old owner agreed to.
    let third = f.berth.subscribe(&buyer, &t);
    f.berth.set_owner(&buyer, &Address::generate(&f.env));
    assert_eq!(f.berth.chargeable(&buyer, &third), 0);
    assert_eq!(
        f.berth.try_charge(&buyer, &third, &1),
        Err(Ok(Error::SubscriptionEnded))
    );
    // Cancelling works even while the contract is paused.
    f.berth.set_paused(&true);
    f.berth.cancel_subscription(&merchant_owner, &buyer, &third);
}

#[test]
fn bad_subscription_terms_are_refused() {
    let f = Fixture::new(config(1), 1);
    let (buyer, _) = f.open();
    let (merchant, _) = f.open();
    let now = f.env.ledger().timestamp();
    let try_with = |change: &dyn Fn(&mut Terms)| {
        let mut t = terms(&f, merchant, 100, MONTH, 0);
        change(&mut t);
        f.berth.try_subscribe(&buyer, &t)
    };

    assert_eq!(try_with(&|t| t.limit = 0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(try_with(&|t| t.period = 0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(
        try_with(&|t| t.max_total = -1),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        try_with(&|t| t.expires_at = now),
        Err(Ok(Error::InvalidExpiry))
    );
    assert_eq!(try_with(&|t| t.merchant = buyer), Err(Ok(Error::InvalidId)));
    assert_eq!(
        try_with(&|t| t.merchant = 99),
        Err(Ok(Error::AccountNotFound))
    );
    assert_eq!(
        try_with(&|t| t.merchant = INVOICE_FLAG | 1),
        Err(Ok(Error::InvalidId))
    );
    assert_eq!(
        f.berth
            .try_subscribe(&99, &terms(&f, merchant, 100, MONTH, 0)),
        Err(Ok(Error::AccountNotFound))
    );
    assert_eq!(f.berth.subscription_count(&buyer), 0);
}

#[test]
fn a_subscription_charge_is_income_for_the_merchant() {
    let mut f = Fixture::new(config(1), 1);
    let (buyer, _) = f.open();
    let (merchant, _) = f.open();
    let (platform, _) = f.open();
    f.deposit(buyer, 1_000);
    f.berth
        .set_rule(&merchant, &rule(&f.env, &[share(platform, 1_000)], None));
    let number = f
        .berth
        .subscribe(&buyer, &terms(&f, merchant, 500, MONTH, 0));

    f.berth.charge(&buyer, &number, &500);
    assert_eq!(f.berth.balance(&merchant, &f.token), 450);
    assert_eq!(f.berth.balance(&platform, &f.token), 50);
    assert_eq!(f.berth.liabilities(&f.token), 1_000);
}

/// A token whose `transfer` answers with a value, as tokens modelled on
/// other chains do.
mod odd {
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, MuxedAddress};
    #[contracttype]
    enum Key {
        Balance(Address),
    }
    #[contract]
    pub struct OddToken;
    #[contractimpl]
    impl OddToken {
        pub fn mint(env: Env, to: Address, amount: i128) {
            let key = Key::Balance(to);
            let now: i128 = env.storage().persistent().get(&key).unwrap_or(0);
            env.storage().persistent().set(&key, &(now + amount));
        }
        pub fn balance(env: Env, id: Address) -> i128 {
            env.storage()
                .persistent()
                .get(&Key::Balance(id))
                .unwrap_or(0)
        }
        // returns bool like an ERC-20
        pub fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) -> bool {
            let to = to.address();
            let have = Self::balance(env.clone(), from.clone());
            assert!(have >= amount);
            env.storage()
                .persistent()
                .set(&Key::Balance(from), &(have - amount));
            Self::mint(env, to, amount);
            true
        }
    }
}

#[test]
fn a_token_whose_transfer_returns_a_value_is_still_accounted_for() {
    let mut f = Fixture::new(config(1), 1);
    let odd_id = f.env.register(odd::OddToken, ());
    let odd = odd::OddTokenClient::new(&f.env, &odd_id);
    let (shop, _) = f.open();
    let wallet = Address::generate(&f.env);
    f.berth
        .set_rule(&shop, &rule(&f.env, &[], Some(wallet.clone())));
    odd.mint(&f.berth.address, &600);
    let claim = f.claim(&odd_id, shop, 600);
    f.berth.attest(&f.attester(0), &claim);
    // The money left, and the books say so.
    assert_eq!(odd.balance(&wallet), 600);
    assert_eq!(f.berth.balance(&shop, &odd_id), 0);
    assert_eq!(f.berth.liabilities(&odd_id), 0);
    assert_eq!(odd.balance(&f.berth.address), 0);
}

#[test]
fn what_an_owner_allowed_stays_dead_when_the_account_comes_back() {
    let mut f = Fixture::new(config(1), 1);
    let (payer, first_owner) = f.open();
    let (shop, _) = f.open();
    f.deposit(payer, 1_000);
    let number = f.berth.subscribe(&payer, &terms(&f, shop, 100, 60, 0));
    let spender = Address::generate(&f.env);
    f.berth.approve(&payer, &spender, &f.token, &500, &2_000);

    let other = Address::generate(&f.env);
    f.berth.set_owner(&payer, &other);
    assert_eq!(
        f.berth.try_charge(&payer, &number, &10),
        Err(Ok(Error::SubscriptionEnded))
    );

    // Back to the address that agreed to both. Neither comes back to life.
    f.berth.set_owner(&payer, &first_owner);
    assert_eq!(f.berth.account(&payer).unwrap().handovers, 2);
    assert_eq!(
        f.berth.try_charge(&payer, &number, &10),
        Err(Ok(Error::SubscriptionEnded))
    );
    assert_eq!(f.berth.chargeable(&payer, &number), 0);
    assert_eq!(
        f.berth
            .try_transfer_from(&spender, &payer, &shop, &f.token, &10),
        Err(Ok(Error::AllowanceExceeded))
    );
    assert_eq!(f.berth.balance(&payer, &f.token), 1_000);
}

#[test]
fn a_subscription_charge_pays_the_same_fee_as_an_invoice() {
    let mut f = Fixture::new(
        Config {
            fee_bps: 250,
            ..config(1)
        },
        1,
    );
    let (payer, _) = f.open();
    let (shop, _) = f.open();
    f.deposit(payer, 1_000);
    let number = f.berth.subscribe(&payer, &terms(&f, shop, 400, 60, 0));
    f.berth.charge(&payer, &number, &400);
    assert_eq!(f.berth.balance(&payer, &f.token), 600);
    assert_eq!(f.berth.balance(&shop, &f.token), 390);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 10);
}

#[test]
fn every_direct_deposit_says_so_whatever_it_pays_for() {
    let f = Fixture::new(config(1), 1);
    let (shop, _) = f.open();
    let invoice = f
        .berth
        .create_invoice(&shop, &f.token, &100, &0, &f.memo(), &false);
    let payer = Address::generate(&f.env);
    f.fund(&payer, 300);
    let said_so = |f: &Fixture| std::format!("{:?}", f.env.events().all()).contains("deposited");
    f.berth.deposit(&payer, &shop, &f.token, &50);
    assert!(said_so(&f));
    // Into an invoice, which publishes no `credited` with source 0.
    f.berth.deposit(&payer, &invoice, &f.token, &100);
    assert!(said_so(&f));
    assert_eq!(
        f.berth.invoice(&invoice).unwrap().status,
        InvoiceStatus::Paid
    );
}

// ---- drop addresses ------------------------------------------------------

/// The built `berth-drop` contract, vendored so the tests need no build step.
const DROP_WASM: &[u8] = include_bytes!("../../drop/wasm/berth_drop.wasm");

impl<'a> Fixture<'a> {
    /// A fixture with no attester at all and drop addresses turned on.
    fn with_drops() -> Self {
        let f = Fixture::new(config(1), 1);
        let hash = f.env.deployer().upload_contract_wasm(DROP_WASM);
        f.berth.set_drop_code(&hash);
        f
    }

    /// Sends tokens to the drop address of `id` with a plain transfer.
    fn drop_in(&self, id: u64, amount: i128) -> Address {
        let payer = Address::generate(&self.env);
        self.fund(&payer, amount);
        let drop = self.berth.drop_address(&id);
        TokenClient::new(&self.env, &self.token).transfer(&payer, &drop, &amount);
        payer
    }
}

#[test]
fn a_transfer_to_a_drop_address_is_credited_with_no_attester() {
    let f = Fixture::with_drops();
    let (id, _) = f.open();
    f.drop_in(id, 700);
    // The money sits at the drop address; the contract holds nothing yet.
    assert_eq!(f.berth.collectable(&id, &f.token), 700);
    assert_eq!(f.held(), 0);
    assert_eq!(f.berth.balance(&id, &f.token), 0);

    assert_eq!(f.berth.collect(&id, &f.token), 700);
    // The contract says so, which lets a reader of the ledger tell this
    // transfer from one that still needs an attester.
    assert!(std::format!("{:?}", f.env.events().all()).contains("deposited"));
    assert_eq!(f.berth.balance(&id, &f.token), 700);
    assert_eq!(f.berth.liabilities(&f.token), 700);
    assert_eq!(f.held(), 700);
    assert_eq!(f.berth.collectable(&id, &f.token), 0);
}

#[test]
fn a_drop_is_collected_again_and_again_and_never_twice_for_one_payment() {
    let f = Fixture::with_drops();
    let (id, _) = f.open();
    f.drop_in(id, 100);
    f.berth.collect(&id, &f.token);
    // Nothing new arrived: there is nothing to collect, and nothing changes.
    assert_eq!(
        f.berth.try_collect(&id, &f.token),
        Err(Ok(Error::NothingToCollect))
    );
    assert_eq!(f.berth.balance(&id, &f.token), 100);
    // A second and third payment to the same address, collected together.
    f.drop_in(id, 30);
    f.drop_in(id, 12);
    assert_eq!(f.berth.collect(&id, &f.token), 42);
    assert_eq!(f.berth.balance(&id, &f.token), 142);
    assert_eq!(f.berth.liabilities(&f.token), f.held());
}

#[test]
fn each_id_has_a_drop_of_its_own() {
    let f = Fixture::with_drops();
    let (a, _) = f.open();
    let (b, _) = f.open();
    assert_ne!(f.berth.drop_address(&a), f.berth.drop_address(&b));
    assert_ne!(f.berth.drop_address(&a), f.berth.address);
    f.drop_in(a, 5);
    f.drop_in(b, 9);
    f.berth.collect(&b, &f.token);
    assert_eq!(f.berth.balance(&a, &f.token), 0);
    assert_eq!(f.berth.balance(&b, &f.token), 9);
    f.berth.collect(&a, &f.token);
    assert_eq!(f.berth.balance(&a, &f.token), 5);
}

#[test]
fn an_invoice_is_paid_through_its_drop_and_the_fee_and_rule_apply() {
    let mut f = Fixture::with_drops();
    let (merchant, _) = f.open();
    let (partner, _) = f.open();
    f.berth.set_config(&Config {
        fee_bps: 100,
        ..config(1)
    });
    let mut shares = Vec::new(&f.env);
    shares.push_back(Share {
        to: partner,
        bps: 2_000,
    });
    f.berth.set_rule(
        &merchant,
        &Rule {
            shares,
            forward: None,
        },
    );
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &10_000, &0, &f.memo(), &false);
    f.drop_in(invoice, 4_000);
    f.berth.collect(&invoice, &f.token);
    assert_eq!(
        f.berth.invoice(&invoice).unwrap().status,
        InvoiceStatus::Open
    );
    f.drop_in(invoice, 6_500);
    f.berth.collect(&invoice, &f.token);
    let inv = f.berth.invoice(&invoice).unwrap();
    assert_eq!(inv.status, InvoiceStatus::Paid);
    // 1% fee, then 20% of the rest to the partner. The 500 too many stay
    // with the invoice for the merchant to refund.
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 100);
    assert_eq!(f.berth.balance(&partner, &f.token), 1_980);
    assert_eq!(f.berth.balance(&merchant, &f.token), 7_920);
    assert_eq!(inv.escrow, 500);
    assert_eq!(f.berth.liabilities(&f.token), f.held());
    let _ = &mut f;
}

#[test]
fn money_at_the_drop_of_an_id_that_names_nothing_goes_to_the_house_account() {
    let f = Fixture::with_drops();
    let (id, owner) = f.open();
    // An account nobody has opened. Were the money to wait for the id, the
    // next stranger to open an account could take it, so it goes where an
    // attested deposit to an unknown id goes.
    f.drop_in(77, 50);
    assert_eq!(f.berth.collect(&77, &f.token), 50);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 50);
    assert_eq!(f.berth.collectable(&77, &f.token), 0);
    // Ids no account or invoice can ever have.
    for never in [1u64 << 31, 1 << 40, INVOICE_FLAG, u64::MAX] {
        f.drop_in(never, 3);
        assert_eq!(f.berth.collect(&never, &f.token), 3);
    }
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 62);
    // An invoice in another token will never take this one.
    let other = new_token(&f.env);
    let invoice = f
        .berth
        .create_invoice(&id, &other, &10, &0, &f.memo(), &false);
    f.drop_in(invoice, 10);
    assert_eq!(f.berth.collect(&invoice, &f.token), 10);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 72);
    assert_eq!(f.berth.invoice(&invoice).unwrap().received, 0);
    assert_eq!(f.berth.collectable(&invoice, &f.token), 0);
    // An invoice number nobody has issued yet. The invoice issued later
    // under that number starts empty.
    let next = invoice + 1;
    f.drop_in(next, 25);
    assert_eq!(f.berth.collect(&next, &f.token), 25);
    assert_eq!(f.berth.balance(&HOUSE_ACCOUNT, &f.token), 97);
    assert_eq!(
        f.berth
            .create_invoice(&id, &f.token, &25, &0, &f.memo(), &false),
        next
    );
    assert_eq!(f.berth.invoice(&next).unwrap().received, 0);
    // The admin sends the stray money on, here to the account it was for.
    f.berth.transfer(&HOUSE_ACCOUNT, &id, &f.token, &97);
    assert_eq!(f.berth.balance(&id, &f.token), 97);
    assert_eq!(f.berth.liabilities(&f.token), f.held());
    let _ = owner;
}

#[test]
fn collecting_stops_while_the_contract_is_paused() {
    let f = Fixture::with_drops();
    let (id, _) = f.open();
    f.drop_in(id, 8);
    f.berth.set_paused(&true);
    assert_eq!(f.berth.try_collect(&id, &f.token), Err(Ok(Error::Paused)));
    assert_eq!(f.berth.collectable(&id, &f.token), 8);
    f.berth.set_paused(&false);
    assert_eq!(f.berth.collect(&id, &f.token), 8);
    assert_eq!(f.berth.balance(&id, &f.token), 8);
}

#[test]
fn an_exact_invoice_keeps_what_a_drop_overpaid_for_the_merchant_to_refund() {
    let f = Fixture::with_drops();
    let (merchant, owner) = f.open();
    let invoice = f
        .berth
        .create_invoice(&merchant, &f.token, &1_000, &0, &f.memo(), &true);
    // The contract does not learn who paid a drop, so it cannot send the
    // extra back by itself. Nothing is lost: it waits in the invoice.
    let payer = f.drop_in(invoice, 1_300);
    assert_eq!(f.berth.collect(&invoice, &f.token), 1_300);
    let state = f.berth.invoice(&invoice).unwrap();
    assert_eq!(state.status, InvoiceStatus::Paid);
    assert_eq!(state.escrow, 300);
    assert_eq!(f.berth.balance(&merchant, &f.token), 1_000);
    assert_eq!(f.berth.liabilities(&f.token), 1_300);
    // A second payment after it settled waits there too.
    f.drop_in(invoice, 50);
    assert_eq!(f.berth.collect(&invoice, &f.token), 50);
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 350);
    // The merchant sends it back to whoever paid.
    f.berth.refund_invoice(&invoice, &payer, &350);
    assert_eq!(f.berth.invoice(&invoice).unwrap().escrow, 0);
    assert_eq!(TokenClient::new(&f.env, &f.token).balance(&payer), 350);
    assert_eq!(f.berth.liabilities(&f.token), 1_000);
    let _ = owner;
}

#[test]
fn drops_are_off_until_the_admin_names_their_code_and_it_is_named_once() {
    let f = Fixture::new(config(1), 1);
    let (id, _) = f.open();
    let payer = Address::generate(&f.env);
    f.fund(&payer, 10);
    TokenClient::new(&f.env, &f.token).transfer(&payer, f.berth.drop_address(&id), &10);
    assert_eq!(
        f.berth.try_collect(&id, &f.token),
        Err(Ok(Error::DropsNotEnabled))
    );
    let hash = f.env.deployer().upload_contract_wasm(DROP_WASM);
    f.berth.set_drop_code(&hash);
    assert_eq!(
        f.berth.try_set_drop_code(&hash),
        Err(Ok(Error::DropsAlreadyEnabled))
    );
    // What was sent before drops were on is not lost.
    assert_eq!(f.berth.collect(&id, &f.token), 10);
}

#[test]
fn only_the_berth_that_made_a_drop_can_empty_it() {
    let f = Fixture::with_drops();
    let (id, _) = f.open();
    f.drop_in(id, 10);
    f.berth.collect(&id, &f.token);
    f.drop_in(id, 25);
    // A stranger calls the drop directly. Without the owner's authorisation
    // it refuses, and the money is still there for `collect`.
    let drop = f.berth.drop_address(&id);
    f.env.set_auths(&[]);
    let stolen = f.env.try_invoke_contract::<i128, soroban_sdk::Error>(
        &drop,
        &soroban_sdk::symbol_short!("sweep"),
        soroban_sdk::vec![&f.env, f.token.to_val()],
    );
    assert!(stolen.is_err());
    assert_eq!(f.berth.collectable(&id, &f.token), 25);
    assert_eq!(f.berth.collect(&id, &f.token), 25);
    assert_eq!(f.berth.balance(&id, &f.token), 35);
}

#[test]
fn the_contract_remembers_the_ledger_it_was_deployed_in() {
    let f = Fixture::new(config(1), 1);
    assert_eq!(f.berth.since(), 1_000);
    f.env.ledger().with_mut(|l| l.sequence_number += 50);
    f.open();
    assert_eq!(f.berth.since(), 1_000);
}

// ---- guardian key --------------------------------------------------------

use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{xdr::ToXdr, Bytes};

use crate::{guardian_action, GuardianProof, MAX_RECOVERY_DELAY};

/// An ML-DSA-65 key pair made from a seed, the way a wallet would hold one.
struct GuardianKey {
    key: ExpandedSigningKey<MlDsa65>,
}

impl GuardianKey {
    fn new(seed: u8) -> Self {
        GuardianKey {
            key: ExpandedSigningKey::<MlDsa65>::from_seed(&[seed; 32].into()),
        }
    }

    fn public(&self, env: &Env) -> BytesN<1952> {
        let bytes: [u8; 1952] = self.key.verifying_key().encode().into();
        BytesN::from_array(env, &bytes)
    }

    fn hash(&self, env: &Env) -> BytesN<32> {
        env.crypto()
            .sha256(&Bytes::from_array(env, &self.public(env).to_array()))
            .into()
    }

    fn sign_bytes(&self, env: &Env, message: &Bytes) -> BytesN<3309> {
        let mut buffer = std::vec![0u8; message.len() as usize];
        message.copy_into_slice(&mut buffer);
        let signature = self.key.sign_deterministic(&buffer, b"berth").unwrap();
        let bytes: [u8; 3309] = signature.encode().into();
        BytesN::from_array(env, &bytes)
    }

    /// Signs what the contract expects now for an action, and gives the
    /// key with it.
    fn sign(&self, f: &Fixture, action: u8, payload: &Bytes) -> GuardianProof {
        let message = f.berth.guardian_message(&(action as u32), payload);
        GuardianProof {
            key: self.public(&f.env),
            signature: self.sign_bytes(&f.env, &message),
        }
    }

    fn for_upgrade(&self, f: &Fixture, hash: &BytesN<32>) -> GuardianProof {
        self.sign(
            f,
            guardian_action::UPGRADE,
            &Bytes::from_array(&f.env, &hash.to_array()),
        )
    }

    fn for_change(
        &self,
        f: &Fixture,
        next: Option<&BytesN<32>>,
        delay_ledgers: u32,
    ) -> GuardianProof {
        let mut payload = match next {
            Some(hash) => Bytes::from_array(&f.env, &hash.to_array()),
            None => Bytes::from_array(&f.env, &[0; 32]),
        };
        payload.extend_from_array(&delay_ledgers.to_be_bytes());
        self.sign(f, guardian_action::SET_GUARDIAN, &payload)
    }

    fn for_recovery(&self, f: &Fixture, new_admin: &Address) -> GuardianProof {
        self.sign(
            f,
            guardian_action::RECOVER,
            &new_admin.clone().to_xdr(&f.env),
        )
    }
}

impl<'a> Fixture<'a> {
    /// A fixture whose contract has a guardian key with the given delay.
    fn with_guardian(delay_ledgers: u32) -> (Self, GuardianKey) {
        let f = Fixture::new(config(1), 1);
        let guardian = GuardianKey::new(7);
        f.berth
            .set_guardian(&Some(guardian.hash(&f.env)), &delay_ledgers, &None);
        (f, guardian)
    }

    fn skip(&self, ledgers: u32) {
        self.env.ledger().with_mut(|l| l.sequence_number += ledgers);
    }
}

#[test]
fn a_contract_without_a_guardian_is_upgraded_by_the_admin_alone() {
    let f = Fixture::new(config(1), 1);
    assert_eq!(f.berth.guardian(), None);
    assert_eq!(f.berth.recovery(), None);
    let hash = f.env.deployer().upload_contract_wasm(DROP_WASM);
    f.berth.upgrade(&hash, &None);
}

#[test]
fn the_first_guardian_key_is_set_by_the_admin_alone() {
    let f = Fixture::new(config(1), 1);
    let guardian = GuardianKey::new(7);
    let hash = guardian.hash(&f.env);
    f.berth.set_guardian(&Some(hash.clone()), &100, &None);
    let info = f.berth.guardian().unwrap();
    assert_eq!(info.key_hash, hash);
    assert_eq!(info.delay_ledgers, 100);
    assert_eq!(info.nonce, 0);

    f.env.set_auths(&[]);
    assert!(f.berth.try_set_guardian(&None, &0, &None).is_err());
}

#[test]
fn a_delay_longer_than_the_limit_is_refused() {
    let f = Fixture::new(config(1), 1);
    let key = GuardianKey::new(7).hash(&f.env);
    assert_eq!(
        f.berth
            .try_set_guardian(&Some(key.clone()), &(MAX_RECOVERY_DELAY + 1), &None),
        Err(Ok(Error::InvalidConfig))
    );
    f.berth.set_guardian(&Some(key), &MAX_RECOVERY_DELAY, &None);
}

#[test]
fn with_a_guardian_the_admin_alone_cannot_replace_the_code() {
    let (f, guardian) = Fixture::with_guardian(100);
    let hash = f.env.deployer().upload_contract_wasm(DROP_WASM);
    assert_eq!(
        f.berth.try_upgrade(&hash, &None),
        Err(Ok(Error::GuardianSignatureNeeded))
    );

    // Signed for another piece of code.
    let other = BytesN::from_array(&f.env, &[9; 32]);
    let wrong = guardian.for_upgrade(&f, &other);
    assert!(f.berth.try_upgrade(&hash, &Some(wrong)).is_err());

    // Signed by a key that is not the guardian.
    let stranger = GuardianKey::new(8).for_upgrade(&f, &hash);
    assert_eq!(
        f.berth.try_upgrade(&hash, &Some(stranger.clone())),
        Err(Ok(Error::WrongGuardianKey))
    );
    // The stranger's signature under the guardian's key.
    let dressed = GuardianProof {
        key: guardian.public(&f.env),
        signature: stranger.signature,
    };
    assert!(f.berth.try_upgrade(&hash, &Some(dressed)).is_err());

    // A refused attempt uses nothing up.
    assert_eq!(f.berth.guardian().unwrap().nonce, 0);

    // The guardian's signature without the admin's is not enough either.
    let signature = guardian.for_upgrade(&f, &hash);
    f.env.set_auths(&[]);
    assert!(f
        .berth
        .try_upgrade(&hash, &Some(signature.clone()))
        .is_err());

    f.env.mock_all_auths();
    f.berth.upgrade(&hash, &Some(signature));
}

#[test]
fn a_guardian_signature_works_once() {
    let (f, guardian) = Fixture::with_guardian(100);
    let next = GuardianKey::new(8);
    let signature = guardian.for_change(&f, Some(&guardian.hash(&f.env)), 50);
    f.berth
        .set_guardian(&Some(guardian.hash(&f.env)), &50, &Some(signature.clone()));
    assert_eq!(f.berth.guardian().unwrap().delay_ledgers, 50);
    assert_eq!(f.berth.guardian().unwrap().nonce, 1);

    // The same signature again, for the same change.
    assert!(f
        .berth
        .try_set_guardian(&Some(guardian.hash(&f.env)), &50, &Some(signature))
        .is_err());

    // A signature for one kind of action does not pass as another.
    let hash = f.env.deployer().upload_contract_wasm(DROP_WASM);
    let payload = Bytes::from_array(&f.env, &hash.to_array());
    let as_change = guardian.sign(&f, guardian_action::SET_GUARDIAN, &payload);
    assert!(f.berth.try_upgrade(&hash, &Some(as_change)).is_err());
    let _ = next;
}

#[test]
fn the_guardian_key_is_replaced_or_removed_only_with_its_own_signature() {
    let (f, old) = Fixture::with_guardian(100);
    let new = GuardianKey::new(8);
    let new_key = new.hash(&f.env);

    assert_eq!(
        f.berth.try_set_guardian(&Some(new_key.clone()), &10, &None),
        Err(Ok(Error::GuardianSignatureNeeded))
    );
    assert_eq!(
        f.berth.try_set_guardian(&None, &0, &None),
        Err(Ok(Error::GuardianSignatureNeeded))
    );
    // The new key cannot let itself in.
    let by_new = new.for_change(&f, Some(&new_key), 10);
    assert_eq!(
        f.berth
            .try_set_guardian(&Some(new_key.clone()), &10, &Some(by_new)),
        Err(Ok(Error::WrongGuardianKey))
    );
    // All zeros means "no key", so it is not taken as the hash of one.
    assert_eq!(
        f.berth
            .try_set_guardian(&Some(BytesN::from_array(&f.env, &[0; 32])), &10, &None),
        Err(Ok(Error::InvalidConfig))
    );
    // A signature for one delay does not carry another.
    let for_ten = old.for_change(&f, Some(&new_key), 10);
    assert!(f
        .berth
        .try_set_guardian(&Some(new_key.clone()), &11, &Some(for_ten.clone()))
        .is_err());

    f.berth
        .set_guardian(&Some(new_key.clone()), &10, &Some(for_ten));
    let info = f.berth.guardian().unwrap();
    assert_eq!(info.delay_ledgers, 10);
    assert_eq!(info.nonce, 1);

    // The old key is out.
    let hash = f.env.deployer().upload_contract_wasm(DROP_WASM);
    let stale = old.for_upgrade(&f, &hash);
    assert_eq!(
        f.berth.try_upgrade(&hash, &Some(stale)),
        Err(Ok(Error::WrongGuardianKey))
    );

    // Removed with the signature of the key in place.
    let removal = new.for_change(&f, None, 0);
    f.berth.set_guardian(&None, &0, &Some(removal));
    assert_eq!(f.berth.guardian(), None);
    f.berth.upgrade(&hash, &None);
}

#[test]
fn the_guardian_moves_the_admin_role_after_the_delay() {
    let (f, guardian) = Fixture::with_guardian(100);
    let new_admin = Address::generate(&f.env);
    let signature = guardian.for_recovery(&f, &new_admin);

    // Nobody signs the transaction: the guardian's signature is what counts.
    f.env.set_auths(&[]);
    let ready = f.berth.start_recovery(&new_admin, &signature);
    assert_eq!(ready, 1_100);
    let recovery = f.berth.recovery().unwrap();
    assert_eq!(recovery.new_admin, new_admin);
    assert_eq!(recovery.ready_ledger, 1_100);

    assert_eq!(
        f.berth.try_finish_recovery(),
        Err(Ok(Error::RecoveryNotReady))
    );
    f.skip(99);
    assert_eq!(
        f.berth.try_finish_recovery(),
        Err(Ok(Error::RecoveryNotReady))
    );
    assert_eq!(f.berth.admin(), f.admin);
    f.skip(1);
    f.berth.finish_recovery();
    assert_eq!(f.berth.admin(), new_admin);
    assert_eq!(f.berth.recovery(), None);
    assert_eq!(f.berth.try_finish_recovery(), Err(Ok(Error::NoRecovery)));

    // The signature that started it does not start another.
    assert!(f.berth.try_start_recovery(&new_admin, &signature).is_err());
    // The guardian stays, for the new admin.
    assert_eq!(f.berth.guardian().unwrap().nonce, 1);
}

#[test]
fn a_recovery_needs_the_guardian() {
    let f = Fixture::new(config(1), 1);
    let stranger = GuardianKey::new(8);
    let new_admin = Address::generate(&f.env);
    let signature = stranger.for_recovery(&f, &new_admin);
    assert_eq!(
        f.berth.try_start_recovery(&new_admin, &signature),
        Err(Ok(Error::GuardianNotSet))
    );
    assert_eq!(f.berth.try_finish_recovery(), Err(Ok(Error::NoRecovery)));

    let (f, guardian) = Fixture::with_guardian(100);
    let new_admin = Address::generate(&f.env);
    let signature = stranger.for_recovery(&f, &new_admin);
    assert_eq!(
        f.berth.try_start_recovery(&new_admin, &signature),
        Err(Ok(Error::WrongGuardianKey))
    );
    // Signed for someone else.
    let other = Address::generate(&f.env);
    let signature = guardian.for_recovery(&f, &other);
    assert!(f.berth.try_start_recovery(&new_admin, &signature).is_err());
    assert_eq!(f.berth.recovery(), None);
}

#[test]
fn replacing_the_guardian_key_ends_a_recovery() {
    let (f, guardian) = Fixture::with_guardian(100);
    let thief = Address::generate(&f.env);
    f.berth
        .start_recovery(&thief, &guardian.for_recovery(&f, &thief));
    assert!(f.berth.recovery().is_some());

    // The owner, who holds both keys, puts a fresh guardian key in.
    let fresh = GuardianKey::new(9);
    let fresh_key = fresh.hash(&f.env);
    let signature = guardian.for_change(&f, Some(&fresh_key), 100);
    f.berth
        .set_guardian(&Some(fresh_key), &100, &Some(signature));
    assert_eq!(f.berth.recovery(), None);
    f.skip(200);
    assert_eq!(f.berth.try_finish_recovery(), Err(Ok(Error::NoRecovery)));
    assert_eq!(f.berth.admin(), f.admin);
}

#[test]
fn a_recovery_ends_a_handover_that_was_waiting() {
    let (f, guardian) = Fixture::with_guardian(0);
    let proposed = Address::generate(&f.env);
    f.berth.propose_admin(&proposed);
    let new_admin = Address::generate(&f.env);
    f.berth
        .start_recovery(&new_admin, &guardian.for_recovery(&f, &new_admin));
    // A delay of zero: it can be finished in the same ledger.
    f.berth.finish_recovery();
    assert_eq!(f.berth.admin(), new_admin);
    assert_eq!(f.berth.pending_admin(), None);
    assert!(f.berth.try_accept_admin().is_err());
}

#[test]
fn a_later_recovery_replaces_an_earlier_one() {
    let (f, guardian) = Fixture::with_guardian(100);
    let first = Address::generate(&f.env);
    let second = Address::generate(&f.env);
    f.berth
        .start_recovery(&first, &guardian.for_recovery(&f, &first));
    f.skip(60);
    f.berth
        .start_recovery(&second, &guardian.for_recovery(&f, &second));
    f.skip(60);
    // The clock started again with the second.
    assert_eq!(
        f.berth.try_finish_recovery(),
        Err(Ok(Error::RecoveryNotReady))
    );
    f.skip(40);
    f.berth.finish_recovery();
    assert_eq!(f.berth.admin(), second);
}

#[test]
fn a_guardian_signature_is_for_one_contract_on_one_network() {
    let (a, guardian) = Fixture::with_guardian(100);
    let (b, _) = Fixture::with_guardian(100);
    let hash = [5u8; 32];
    let payload_a = Bytes::from_array(&a.env, &hash);
    let payload_b = Bytes::from_array(&b.env, &hash);
    let on_a = a
        .berth
        .guardian_message(&(guardian_action::UPGRADE as u32), &payload_a);
    let other_contract = a
        .env
        .register(Berth, (a.admin.clone(), a.attesters.clone(), config(1)));
    let on_other = BerthClient::new(&a.env, &other_contract)
        .guardian_message(&(guardian_action::UPGRADE as u32), &payload_a);
    assert_ne!(on_a, on_other);

    b.env.ledger().with_mut(|l| l.network_id = [3; 32]);
    let on_b = b
        .berth
        .guardian_message(&(guardian_action::UPGRADE as u32), &payload_b);
    let mut x = std::vec![0u8; on_a.len() as usize];
    let mut y = std::vec![0u8; on_b.len() as usize];
    on_a.copy_into_slice(&mut x);
    on_b.copy_into_slice(&mut y);
    assert_ne!(x, y);
    let _ = guardian;
}

/// The bytes the SDK builds in TypeScript are tested against this same
/// vector (packages/sdk/test/guardian.test.ts).
#[test]
fn the_guardian_message_is_laid_out_as_documented() {
    let env = Env::default();
    env.mock_all_auths();
    // The id of the test network.
    let network: [u8; 32] = [
        0xce, 0xe0, 0x30, 0x2d, 0x59, 0x84, 0x4d, 0x32, 0xbd, 0xca, 0x91, 0x5c, 0x82, 0x03, 0xdd,
        0x44, 0xb3, 0x3f, 0xbb, 0x7e, 0xdc, 0x19, 0x05, 0x1e, 0xa3, 0x7a, 0xbe, 0xdf, 0x28, 0xec,
        0xd4, 0x72,
    ];
    env.ledger().with_mut(|l| l.network_id = network);
    let at = Address::from_str(
        &env,
        "CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM",
    );
    let admin = Address::generate(&env);
    let attesters = vec![&env, Address::generate(&env)];
    env.register_at(&at, Berth, (admin, attesters, config(1)));
    let berth = BerthClient::new(&env, &at);

    let payload = Bytes::from_array(&env, &[0xab; 32]);
    let message = berth.guardian_message(&(guardian_action::UPGRADE as u32), &payload);
    let mut bytes = std::vec![0u8; message.len() as usize];
    message.copy_into_slice(&mut bytes);

    let mut expected = std::vec::Vec::new();
    expected.extend_from_slice(b"berth guardian v1");
    expected.extend_from_slice(&network);
    // An address as XDR: the kind (18, an address), the sort (1, a
    // contract), and the 32 bytes of its id.
    expected.extend_from_slice(&[0, 0, 0, 18, 0, 0, 0, 1]);
    expected.extend((1u8..=32).collect::<std::vec::Vec<u8>>());
    expected.push(1);
    expected.extend_from_slice(&[0, 0, 0, 0]);
    expected.extend_from_slice(&[0xab; 32]);
    assert_eq!(bytes, expected);
    assert_eq!(bytes.len(), 126);
}

#[test]
fn a_recovery_cannot_name_the_contract_itself() {
    let (f, guardian) = Fixture::with_guardian(0);
    let itself = f.berth.address.clone();
    assert_eq!(
        f.berth
            .try_start_recovery(&itself, &guardian.for_recovery(&f, &itself)),
        Err(Ok(Error::InvalidConfig))
    );
    assert_eq!(f.berth.recovery(), None);
    // The refused call did not use up the guardian's number.
    assert_eq!(f.berth.guardian().unwrap().nonce, 0);
}

#[test]
fn naming_the_next_admin_is_published() {
    let f = Fixture::new(config(1), 1);
    let proposed = Address::generate(&f.env);
    f.berth.propose_admin(&proposed);
    assert!(std::format!("{:?}", f.env.events().all()).contains("admin_proposed"));
}
