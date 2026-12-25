# Security

Berth has not been audited. It runs on testnet, and nobody should put real money in it as it stands.

What was done instead of an audit is described in [docs/DESIGN.md](docs/DESIGN.md) under "Review": four
independent passes that tried to break the contract and the code around it, a randomised test of the solvency
invariant, and a load test on testnet. That lowers the number of faults. It does not prove there are none.

## What the contract is meant to guarantee

- The sum of all balances and escrows in a token never exceeds what the contract holds in that token, whatever
  attesters, payers or the tokens themselves do.
- One ledger event is credited at most once.
- Nobody moves an account's balance without its owner's signature, apart from limits the owner set (allowances,
  subscriptions, income rules).
- A payment to a drop address is credited only to the id the address belongs to, and only as much as arrived.

A way to break one of these is a vulnerability. So is a way to make the tooling report a payment that did not
happen, or to make the audit pass on books that are wrong.

## What it does not guarantee

The trust that remains is listed in [docs/GUIDE.md](docs/GUIDE.md#what-attesters-can-and-cannot-do) and [docs/LIMITS.md](docs/LIMITS.md). In short:
attesters at the threshold can credit an arrived deposit to the wrong id, the operator can upgrade the code, and
a token that misbehaves can only hurt balances kept in that token.

## Reporting

Use "Report a vulnerability" under the Security tab of this repository if it is switched on. Otherwise open an
issue that says only that you have a report and how you can be reached, without the details.
