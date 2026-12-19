//! # Berth drop
//!
//! A deposit box. Berth can work out the address of the drop for any
//! account or invoice before the drop exists, and a token transfer to that
//! address is held there by the token itself. When someone asks Berth to
//! collect, Berth creates the drop at that address and the drop hands over
//! everything it holds.
//!
//! Money in a drop can only go to the Berth contract that owns it, so
//! nobody has to vouch for a deposit made this way: the balance is the
//! proof.
#![no_std]

use soroban_sdk::{contract, contractimpl, symbol_short, token, Address, Env, Symbol};

const OWNER: Symbol = symbol_short!("owner");

#[contract]
pub struct Drop;

#[contractimpl]
impl Drop {
    /// Runs once, when Berth creates the drop. `owner` is that Berth
    /// contract.
    pub fn __constructor(env: Env, owner: Address) {
        env.storage().instance().set(&OWNER, &owner);
    }

    /// Sends everything the drop holds of `token` to the owner and returns
    /// the amount. Only the owner may call it.
    pub fn sweep(env: Env, token: Address) -> i128 {
        let owner: Address = env.storage().instance().get(&OWNER).unwrap();
        owner.require_auth();
        let client = token::TokenClient::new(&env, &token);
        let this = env.current_contract_address();
        let amount = client.balance(&this);
        if amount > 0 {
            client.transfer(&this, &owner, &amount);
        }
        env.storage()
            .instance()
            .extend_ttl(17_280 * 15, 17_280 * 30);
        amount
    }

    /// The Berth contract this drop pays into.
    pub fn owner(env: Env) -> Address {
        env.storage().instance().get(&OWNER).unwrap()
    }
}
