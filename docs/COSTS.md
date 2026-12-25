# What Berth costs

The usual way to give every customer an address of their own on Stellar is an account for each. An account must
hold a minimum balance for as long as it exists, more for every token it can hold, and it has a key that somebody
has to keep. A Berth account is a number in one contract. It is not free either: the network charges for every
new entry a contract stores, and that charge is most of each fee below.

Every fee in these tables is what a transaction of the reference deployment paid on testnet. Each of those
transactions is in the list under [On testnet](../README.md#on-testnet) with a link to the explorer, and
`node scripts/reference.mjs` writes the tables from them.

<!-- costs:start -->

| For 10,000 customers        | A Stellar account for each                                                                             | Berth                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| To have the addresses       | 10,000 XLM set aside, 1 XLM minimum balance each, returned only when an account is closed with its key | 1,791 XLM paid once, 0.1790986 for each account opened, most of it the network's charge for storing a new entry |
| To hold USDC as well        | 5,000 XLM more, 0.5 XLM for each trustline                                                             | nothing more: the contract holds the token, an account is a number                                              |
| Keys to keep safe           | 10,000                                                                                                 | none: an address is the contract and the id                                                                     |
| Sweeping the money together | a transaction from each account                                                                        | none: one contract holds it, and each balance is a number in it                                                 |

| What happens                                                                                                    | Who pays the network | The first time, XLM | Every time after, XLM |
| --------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------- | --------------------- |
| An account is opened (the first on a new deployment, then each one after)                                       | its owner            | 0.1963132           | 0.1790986             |
| A merchant creates an invoice (the same)                                                                        | the merchant         | 0.4422239           | 0.3544582             |
| A customer signs a subscription limit (the same)                                                                | the customer         | 0.5424948           | 0.451599              |
| A customer pays a W deposit address (the first payment a deployment ever gets, then each one after)             | the customer         | 0.0884162           | 0.0006496             |
| A customer pays a drop address (the first payment to that address, then later ones to it)                       | the customer         | 0.0883977           | 0.0006311             |
| A payment to a drop address is collected, no attester (the first collection from that address, then later ones) | whoever collects     | 0.1442594           | 0.0013101             |
| A period of a subscription is charged                                                                           | the merchant         | 0.0012935           | 0.0012935             |
| An attester reports a deposit                                                                                   | the attester         | 0.0019743           | not measured apart    |
| A merchant withdraws                                                                                            | the merchant         | 0.0010815           | not measured apart    |
| A guardian key is set                                                                                           | the operator         | 0.0504926           | not measured apart    |

<!-- costs:end -->

Five things to read with them. The fees are testnet's when they were measured, in the evening of 21 December
2026 (UTC), and most of each is the network's price for storage, which is not fixed: it follows how much contract
data the network holds against a target, gently below the target and steeply above it. That evening testnet was
just under its target of 7 GB. The next morning it was over it, and opening an account on the same deployment
cost 5.48 XLM, thirty times the table's figure (transaction
`a36350e04b8990a69e627ad2bc0218f34d510794f05c6f562eaa21f65df38ab4`); whoever runs the demos while that lasts will
see fees like that, paid in test XLM from the faucet. Mainnet's numbers are its own: read the same day, it held
1.63 GB against a target of 3 GB, so by the same rule its price for storage was below what testnet charged when
the table was measured. The table is testnet's; what the same calls paid on mainnet on 23 December is under [On mainnet](../README.md#on-mainnet):
first-time calls there cost between a fifth and a half of the table's figures. The first time
costs more than every time after, and both are shown: the first call of a kind on a new deployment, the first
payment to an address and the first collection from a drop address each set something up on the ledger. That
matters most for drop addresses: every invoice has a drop address of its own, so a payer who uses it meets the
first-time fee, while a payer who uses the `W...` address of the same invoice does not. A first collection costs more again when the account has never held that token, because its balance is then a new entry too; the payment on the landing page is such a case, and its links show what it paid. A charge, a withdrawal
or a report costs a hundredth of what creating something does, because nothing new is stored. And the dearest
lines are paid once: an account is opened once, a limit is signed once. What that buys is storage
ahead of time: the contract keeps every entry it writes alive for the next 30 to 60 days and extends it whenever
it is used, and the network charges for that time when the entry is written.

## Paid from the wallet

A subscriber who uses a purse ([`contracts/purse`](../contracts/purse/src/lib.rs)) pays nothing in ahead: each
charge moves its amount from the wallet. These are the fees of the run listed in the README under
[Paid from the wallet](../README.md#paid-from-the-wallet-nothing-paid-in-ahead), with two calls of the way
without a purse made in the same run for comparison.

| What happens                                                                | Who pays the network | Fee, XLM  |
| --------------------------------------------------------------------------- | -------------------- | --------- |
| The purse's code is uploaded, once for a network                            | whoever uploads it   | 0.9950711 |
| A purse is made, once for a Berth deployment                                | whoever makes it     | 7.5137129 |
| A subscriber signs a limit, as without a purse                              | the subscriber       | 0.0586716 |
| The wallet enrolls the account with the purse, once                         | the subscriber       | 0.0355775 |
| The wallet gives the purse an allowance for 90 days                         | the subscriber       | 0.0190667 |
| The first charge from the wallet                                            | the merchant         | 0.038223  |
| A later charge from the wallet                                              | the merchant         | 0.002511  |
| A plan's price billed from the wallet, the first time                       | whoever sends it     | 0.0823468 |
| The wallet leaves the purse                                                 | the subscriber       | 0.0008167 |
| For comparison, without a purse: the subscriber pays 4 XLM in ahead of time | the subscriber       | 0.0011942 |
| For comparison, without a purse: a charge from money that was paid in       | the merchant         | 0.0010769 |

They were measured on 24 December 2026 (UTC), when testnet's price for storage was lower than on the evening
of the tables above: signing a limit cost 0.0586716 XLM that day and 0.451599 there. So this table is to be read
by itself, not line by line against the other.

Most of what a purse costs is rent. Making it pays for 60 days of its code and its own entry at once, so that
the first subscriber does not meet that charge. Enrolling writes one entry, the wallet the purse names for
the account, and pays for it for as long as the network lets an entry be paid ahead; each charge extends it. An
allowance is an entry of the token, paid for the days it lasts. The first charge costs more than a later one
because the account's balance in that token and the merchant's are new entries then. After that a charge from
the wallet stores nothing new and cost 0.002511 XLM, against 0.0022711 for the two transactions it replaces,
the subscriber paying in and the merchant charging: about the same for the network, with no transaction left
for the subscriber to make.
