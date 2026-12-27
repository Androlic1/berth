# Deployments

Every transaction the README refers to, on testnet and on mainnet, as links to the explorer. `npm run judge` checks all of it against the networks, reading only; the records it reads are in [`packages/cli`](../packages/cli).

## On testnet

A reference deployment, created by `npm run demo` from the code in this repository. Every transaction is a link
to the explorer:

<!-- reference:start -->

| What                                       | Value                                                                                                                                                                             | Fee paid, XLM |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Contract                                   | [`CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A`](https://stellar.expert/explorer/testnet/contract/CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A)           |               |
| Code hash                                  | `db501e376ce270b41b94589ad4e9aebad9dbd755e024b570bf51666bc67096c4`                                                                                                                |               |
| Code hash of a drop                        | `38b3ffc7d9364e9c2874f56ee33b83ee3c42794e9967d75c821a1c733e22f1bc`                                                                                                                |               |
| Deployment                                 | [`0e37d7d787e2200768e25b61cfb9178eb40f312464e72204579ce2a33a7f136a`](https://stellar.expert/explorer/testnet/tx/0e37d7d787e2200768e25b61cfb9178eb40f312464e72204579ce2a33a7f136a) | 0.0499523     |
| An account is opened                       | [`ea47950c89cd68ee9e93a4730ed2cce2d78889c3e1ced3d7ca1001d5a391239b`](https://stellar.expert/explorer/testnet/tx/ea47950c89cd68ee9e93a4730ed2cce2d78889c3e1ced3d7ca1001d5a391239b) | 0.1963132     |
| Payment to a W address                     | [`5971998293723fd3c67df445e982c1b705716e9f3e98b167240025185b1d5607`](https://stellar.expert/explorer/testnet/tx/5971998293723fd3c67df445e982c1b705716e9f3e98b167240025185b1d5607) | 0.0884162     |
| An invoice is created                      | [`efdbb0a9724dd795466f8c35780ea5487655a838f8d75b735147ef35b303a522`](https://stellar.expert/explorer/testnet/tx/efdbb0a9724dd795466f8c35780ea5487655a838f8d75b735147ef35b303a522) | 0.4422239     |
| Part of the invoice is paid                | [`d92f8335a731ee9e539c09c0ae2873cd25780015c02224e4d243c7d4a4bee043`](https://stellar.expert/explorer/testnet/tx/d92f8335a731ee9e539c09c0ae2873cd25780015c02224e4d243c7d4a4bee043) | 0.0006496     |
| Refund from an invoice                     | [`f8fa43914e4931e3234b4ef75587a5c50c3df3735b05640f3bc02943e6c2aa32`](https://stellar.expert/explorer/testnet/tx/f8fa43914e4931e3234b4ef75587a5c50c3df3735b05640f3bc02943e6c2aa32) | 0.0010661     |
| The partner opens an account               | [`233eaf1fbf12066bf0170cfe7a61ac9729ef99f01733f6cdaaa9bcc946d80cf4`](https://stellar.expert/explorer/testnet/tx/233eaf1fbf12066bf0170cfe7a61ac9729ef99f01733f6cdaaa9bcc946d80cf4) | 0.1790986     |
| Income rule set                            | [`449ff809b63607bba412444651dd3fd744042d7ebed97f757301a88c21819835`](https://stellar.expert/explorer/testnet/tx/449ff809b63607bba412444651dd3fd744042d7ebed97f757301a88c21819835) | 0.1633555     |
| An exact invoice is created                | [`cd3b5cd6b154e655ce49cbe7e562d6969251d2e3dc38c08b704c4297388dc64d`](https://stellar.expert/explorer/testnet/tx/cd3b5cd6b154e655ce49cbe7e562d6969251d2e3dc38c08b704c4297388dc64d) | 0.3544582     |
| The customer signs a limit                 | [`fc7c78f549b0b0f22f44ccb6783903566f74daa30fd3d82f95f4059fb523003d`](https://stellar.expert/explorer/testnet/tx/fc7c78f549b0b0f22f44ccb6783903566f74daa30fd3d82f95f4059fb523003d) | 0.5424948     |
| Subscription charge                        | [`3a5ad18600d3f9b8401fb8ba6258ed8d4155cbb2606416ddc6f40c1f2dd4ff22`](https://stellar.expert/explorer/testnet/tx/3a5ad18600d3f9b8401fb8ba6258ed8d4155cbb2606416ddc6f40c1f2dd4ff22) | 0.0012935     |
| The customer signs up for a plan           | [`abfdb2e4783ec9696db8fcf111ff89c708485220dae216fbe36668a647006b67`](https://stellar.expert/explorer/testnet/tx/abfdb2e4783ec9696db8fcf111ff89c708485220dae216fbe36668a647006b67) | 0.451599      |
| Billing, first period                      | [`cce3e2625f1ac4ea2cc402d7039d02e591b1e0588071cf859b69c202788dbc2e`](https://stellar.expert/explorer/testnet/tx/cce3e2625f1ac4ea2cc402d7039d02e591b1e0588071cf859b69c202788dbc2e) | 0.0012935     |
| Billing, next period                       | [`8279c26fb7d543ab4b2ac0c1c9aa1be975d5af61ff3b106533b7c2a41e38dbbf`](https://stellar.expert/explorer/testnet/tx/8279c26fb7d543ab4b2ac0c1c9aa1be975d5af61ff3b106533b7c2a41e38dbbf) | 0.0012935     |
| Payment to a drop address                  | [`9565b89b6b3500ad287e88630b43862d6459bdcb5f6c0819d0cc23168981bd8c`](https://stellar.expert/explorer/testnet/tx/9565b89b6b3500ad287e88630b43862d6459bdcb5f6c0819d0cc23168981bd8c) | 0.0883977     |
| Its collection by a bystander              | [`426ece79552cc17d94233ad30832a2555f01f028eaa61b3b66a2349864af1adb`](https://stellar.expert/explorer/testnet/tx/426ece79552cc17d94233ad30832a2555f01f028eaa61b3b66a2349864af1adb) | 0.1447063     |
| First payment to an account's drop address | [`582fc0d3ef5c325858fbf84d8958c44bcb293e7cfd2ce6a28b6d756d7a3eb8a6`](https://stellar.expert/explorer/testnet/tx/582fc0d3ef5c325858fbf84d8958c44bcb293e7cfd2ce6a28b6d756d7a3eb8a6) | 0.0883977     |
| Its first collection                       | [`db957814bb4472e6cc18d34c329554b9cfbea2b75d18fd799a0a8a709c729bca`](https://stellar.expert/explorer/testnet/tx/db957814bb4472e6cc18d34c329554b9cfbea2b75d18fd799a0a8a709c729bca) | 0.1442594     |
| A later payment to the same drop address   | [`3e0d2d8e9ad0b34b1208b290194a9d6c839bb9579efce18436b5c7c404dae0a3`](https://stellar.expert/explorer/testnet/tx/3e0d2d8e9ad0b34b1208b290194a9d6c839bb9579efce18436b5c7c404dae0a3) | 0.0006311     |
| A later collection from it                 | [`1e5e2f05e1ee72a2cc565cc08ddd7e6082fa15260c8fddb906f57606b88416bc`](https://stellar.expert/explorer/testnet/tx/1e5e2f05e1ee72a2cc565cc08ddd7e6082fa15260c8fddb906f57606b88416bc) | 0.0013101     |
| A false report by one attester             | [`3581e3b55679b2e808dc52972e34b0f69c08c745b68067adde1505e8aff87e2c`](https://stellar.expert/explorer/testnet/tx/3581e3b55679b2e808dc52972e34b0f69c08c745b68067adde1505e8aff87e2c) | 0.0019743     |
| Withdrawal                                 | [`08757bbff731291023b6db394f7624f0d40f80a979889e1707614d34943605ea`](https://stellar.expert/explorer/testnet/tx/08757bbff731291023b6db394f7624f0d40f80a979889e1707614d34943605ea) | 0.0010815     |
| The guardian key is set                    | [`542d87f59f0ba7608464f0c925b3ef31bc06279e69e74e6dc335d7c4a333432b`](https://stellar.expert/explorer/testnet/tx/542d87f59f0ba7608464f0c925b3ef31bc06279e69e74e6dc335d7c4a333432b) | 0.0504926     |
| The guardian starts a recovery             | [`392d9ad1cd8ff8dc06feb2bb71a4bbbf18daef492b19d9eca2177391e55e2333`](https://stellar.expert/explorer/testnet/tx/392d9ad1cd8ff8dc06feb2bb71a4bbbf18daef492b19d9eca2177391e55e2333) | 0.0705059     |
| The recovery is finished                   | [`d13b74ef0a4e06252f4ed49b86ed366c10eed7608c765409548f713cf93d602c`](https://stellar.expert/explorer/testnet/tx/d13b74ef0a4e06252f4ed49b86ed366c10eed7608c765409548f713cf93d602c) | 0.0003756     |
| Charge by the paid-API server              | [`31181a145426139931c5e3977dc5e41b22103aef4e8d1545c6221743592d2fa6`](https://stellar.expert/explorer/testnet/tx/31181a145426139931c5e3977dc5e41b22103aef4e8d1545c6221743592d2fa6) | 0.0012941     |

<!-- reference:end -->

`npm run verify` checks all of it against the network, with no key: the code hashes, every transaction, what the
demo left behind and that the contract holds what it owes. The list it checks is
`packages/cli/reference.json`. To look by hand:

```
npm run build
BERTH_CONTRACT=CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A npm run berth -- info
BERTH_CONTRACT=CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A npm run berth -- audit
```

### In USDC

The same contract with a stablecoin: Circle's USDC on testnet, sent to it by ordinary transfers from an ordinary account. An invoice for 5 USDC, a payment to a drop address, and a subscription of "at most 5 USDC every 30 days" charged once:

| Step                                                                                                     | Transaction                                                                                                                |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A customer opens an account                                                                              | [`012d6c76…`](https://stellar.expert/explorer/testnet/tx/012d6c7624132ac5bd9879a11ea00c5a059eaa45bce8255fc8646a0450b56632) |
| The merchant creates an invoice for 5 USDC                                                               | [`72ae3eb9…`](https://stellar.expert/explorer/testnet/tx/72ae3eb97d52e7b153c7b92337d90b842ea3f05021e5a5574a59ec8b3e80d4ef) |
| The invoice is paid in USDC by a plain transfer to its `W...` address; two attesters report it           | [`f887436f…`](https://stellar.expert/explorer/testnet/tx/f887436f0614c2a35597186b41fb34610841cfb1e46edf21c41880e57b4d0977) |
| 10 USDC are sent to the customer's drop address                                                          | [`270d1a3c…`](https://stellar.expert/explorer/testnet/tx/270d1a3c4c237946658410c0197bca0ec87c825ef9ee05bd8d6686dd1564aae3) |
| They are collected, with no attester's word                                                              | [`33eb0e44…`](https://stellar.expert/explorer/testnet/tx/33eb0e44b148e3c335043ecd7a102a17e6c7546ea122f9fe2e1d25821ec68ad2) |
| The customer signs a limit: at most 5 USDC every 30 days                                                 | [`86ea1948…`](https://stellar.expert/explorer/testnet/tx/86ea1948ddf4a3a04fd04cb1dbacffb6020fe2b3aae39fc1a91a7d8cc46d6f95) |
| The merchant charges 5 USDC under it; a second charge in the same period is refused with `LimitExceeded` | [`daea47a8…`](https://stellar.expert/explorer/testnet/tx/daea47a880fa983b7cff80de9062dfafdb8797844ef78e2dc71b37aff20097d8) |

`npm run verify:usdc` reads each of these from the network, and that the contract holds exactly the USDC it owes. The list it checks is `packages/cli/usdc.json`.

The code on the ledger is the code in this repository. `berth deploy` uploads the built contract kept in
`packages/cli/wasm`, and its hash is the one in the table:

```
sha256sum packages/cli/wasm/berth.wasm packages/cli/wasm/berth_drop.wasm
stellar contract fetch --id CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A --network testnet --out-file onchain.wasm
sha256sum onchain.wasm
```

`npm run bindings` rebuilds both files from the Rust sources.

Two things to know. Testnet is reset from time to time, which removes every contract on it; `npm run demo` makes a
new deployment at any moment and `npm run berth -- verify .berth/record.json` checks that one. And the public RPC
keeps events for about seven days, so the deposit list and the audit of an older deployment show only its last
week; `verify` then says how many deposits it could still see, and looks transactions up in Horizon, which keeps
them longer.

### With no wallet: a passkey

A customer who has no Stellar wallet can still subscribe. Their phone or computer makes a passkey, the kind used to sign in to websites with a fingerprint or a face. A small contract, [`contracts/passkey`](../contracts/passkey/src/lib.rs), holds the passkey's public key and becomes the owner of a Berth account: it authorizes exactly what the passkey signed, checked with the network's own P-256 host function, and nothing else. It holds no money, its key cannot be changed and its code cannot be replaced.

Money reaches the account at its drop address by a plain payment, from any wallet or service that can pay a contract address. So the customer needs no wallet of their own: someone sends to the address, and the customer approves the limit with a fingerprint. Whether a given exchange can withdraw to a contract address is up to that exchange, and we have not tested one. The key that pays the network's fee is the merchant's or anyone's; it can decide nothing about the account.

The account takes a signature only if it was made for the site the passkey was made on: the authenticator writes that site's hash into everything it signs, and the contract compares it. It can also be made to ask for more than a touch: created as verified, it refuses any signature that does not say the device checked a fingerprint, a face or a PIN, so a phone or a security key in somebody else's hands signs nothing. The live page makes such an account whenever the device checked one while making the passkey.

This run on testnet used a passkey made in software, the same way a device makes one, on a verified account; in it the owner's own passkey, touched but not verified, is refused:

| Step                                                                 | Transaction                                                                                                                |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| An account contract is made for a passkey                            | [`8aa8942b…`](https://stellar.expert/explorer/testnet/tx/8aa8942b3b43b4c42cc123d8e962602a32c96c646619176b4fbcbcd0f359d943) |
| The passkey opens an account; a key that is not its own pays the fee | [`dcf8eec9…`](https://stellar.expert/explorer/testnet/tx/dcf8eec9eaadc0e5433e23f3feb6a37c6c9f40e8445905ab8ad154f9e4b6a2de) |
| 30 XLM are sent to the account’s drop address, by a plain payment    | [`44172084…`](https://stellar.expert/explorer/testnet/tx/441720840ecd9920b9342196e71eb9054102caa70bda86ab2c8b13d6612defc3) |
| They are collected                                                   | [`b92957e7…`](https://stellar.expert/explorer/testnet/tx/b92957e77009f3bd3eedefb61af7dd88311b00a650cb8941df8f8d274580e90d) |
| The passkey agrees to at most 10 XLM an hour                         | [`84ed5e79…`](https://stellar.expert/explorer/testnet/tx/84ed5e795fd8948aed52ed74466887ed0b0fd1fb9453a5b5ec215120db59605a) |
| The shop charges 4 XLM under it                                      | [`f2015b68…`](https://stellar.expert/explorer/testnet/tx/f2015b682ffd39763ed3e944901d27c08fab776c2ec7b6311c7be1b548303771) |
| The passkey cancels                                                  | [`6aaa1f61…`](https://stellar.expert/explorer/testnet/tx/6aaa1f617c6f7f4b996816914684b95ffd9707e130b39ab35bfc4dfa24968080) |
| The passkey takes the remaining 26 XLM out                           | [`5a215bae…`](https://stellar.expert/explorer/testnet/tx/5a215bae9e60eea77a9129e86a28affa1abd808d43862c07c6e304e870cb6299) |

Account 285 is owned by `CA4GBTUUJIHE5PK4DF4KEVG3WGPBBAXXQZXAPS3TZ3OFFOVMB2YH2VRA`, which is that contract and not a wallet. `npm run verify:passkey` reads all of this from the network: that each transaction did what the table says, that the owner runs the passkey account code in this repository, and that it holds a P-256 key. `node scripts/passkey.mjs` runs the whole flow again on testnet with a new passkey, and also shows a stranger's passkey and a signature for another call refused. In a browser, the last card on the first page does it with a passkey of your own device; `node scripts/web-passkey.mjs` drives that card with Chromium's virtual authenticator.

The same run was repeated in Circle's test USDC, the coin a customer is most likely to hold: account 287 is owned by the passkey account `CDG2KRDNGI3R5H7YSFCBLQ7FMBLRPNAYPET6TGITN2SGYNRUGT2O5BEV`, received 3 USDC at its drop address, agreed to at most 1 USDC an hour, was [charged 0.4 USDC](https://stellar.expert/explorer/testnet/tx/9c8207b5d7aa07aee46af4b098d58ae0694a533ccb4095607cc657672a770b04) by the shop's key alone, and [took the remaining 2.6 USDC out](https://stellar.expert/explorer/testnet/tx/4541cb81d6a7a73df8511fd3db11d29212998b8a5740d46e4af4872aeee7fba9). That record is [`packages/cli/passkey-usdc.json`](../packages/cli/passkey-usdc.json), and `npm run judge` checks it with the rest.

The device's prompt does not show what is being signed, as a wallet's does: the page tells the passkey what to sign. The limits of that are in [docs/LIMITS.md](LIMITS.md).

### A plan the merchant cannot break

A signed ceiling protects the customer from the worst case. It does not say what the merchant will do under it: with a ceiling of 10 a month, a merchant that promised 5 can still take 10, and a refund is a favour.

[`contracts/plan`](../contracts/plan/src/lib.rs) closes that. A merchant makes a plan by deploying it, and the plan opens the merchant account in Berth for itself, so the account never has another owner. Berth lets only an account's owner charge, move or withdraw, and that owner is now code with these rules:

- `bill` takes exactly the plan's price, at most once a period, and anyone can send it. No key is needed to bill, so there is no billing key to leak. A bill that comes late does not move the schedule: the next is due one period after this one was due.
- `cancel`, signed by the subscriber at any moment, ends the subscription and returns the share of the latest charge that pays for the time not yet used, rounded to the subscriber's side. `cancel_out` does the same and sends the share out to the wallet that owns the account. The merchant is not asked, and cannot have taken that share out before: every charge is set aside, and only what passing time has earned is freed.
- `undo`, signed by the subscriber, returns the whole latest charge and ends the subscription, for as long as the plan says and as often for one paying account as the plan says (once, unless the merchant chose otherwise).
- A trial is given once to a paying account, not once to a subscription: cancelling and subscribing again starts no second one.
- `pause`, signed by the subscriber, stops billing until a time they name. The longest pause the plan allows is counted from the day the next charge falls due, so pausing again and again does not put a charge off for longer.
- A lower price holds at once. A higher one is only announced, and is charged after the notice written in the plan. It still has to fit under the ceiling the subscriber signed.
- `pay_out`, signed by the merchant, sends out only what has been earned and freed.
- `record` is the plan's own count of what it has done: charges, charges undone, cancellations with a refund, price rises and cuts, and since when it exists. Only the plan's own calls add to it.

The merchant keeps one right over the money, to be paid what time has earned, and one over the terms, to lower the price or announce a higher one.

On the site the subscribe page of a merchant whose account is owned by a plan reads the plan from the ledger and shows its price, the trial, the time to undo, the refund on cancelling, the pause, the notice and the plan's record before the customer signs; for a merchant owned by a key it says that nothing but the limit binds it. [My subscriptions](https://androlic1.github.io/berth/#/mine) lists what a wallet has across merchants with what cancelling now would return. This run on testnet used a period of two minutes so that it fits in a few:

| Step                                                                                                                              | Transaction                                                                                                                | Fee paid, XLM |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------- |
| A plan is made: 5 XLM every two minutes, 20 seconds of trial, 30 seconds to undo, one undo for each account, 45 seconds of notice | [`645a3041…`](https://stellar.expert/explorer/testnet/tx/645a3041747a09e2c06049babda03fc7170a044e07011dccb0214f3280f6c2ea) | 13.0408948    |
| A subscriber with a wallet agrees to at most 10 XLM every two minutes                                                             | [`a59f2a8d…`](https://stellar.expert/explorer/testnet/tx/a59f2a8decab5f832c806061de308ecf0bcf934e1aea1c96f9896a9bafebe017) | 0.0586716     |
| The merchant puts 1 XLM of its own into the account                                                                               | [`acc50bad…`](https://stellar.expert/explorer/testnet/tx/acc50bad365e9d5dc6ab8f59a53d94bc85aed11a201a59bc5401d52ff9ffd4cd) | 0.0143209     |
| A stranger’s key bills the subscriber 5 XLM                                                                                       | [`1e7fd6a9…`](https://stellar.expert/explorer/testnet/tx/1e7fd6a928d5580d84dbad77a66dae6ca621646180bb83550580b52d4a9d04ec) | 0.0274535     |
| The merchant notes the new subscriber: its one trial has begun                                                                    | [`9d57fad6…`](https://stellar.expert/explorer/testnet/tx/9d57fad63085bba9033fc4e0884e51b4cfc651e9f66f7220f064b71ab54b15f3) | 0.0415162     |
| The subscriber undoes the charge and gets 5 XLM back                                                                              | [`425531c6…`](https://stellar.expert/explorer/testnet/tx/425531c698bb4a131713471c79b1c72067cd51949aba0283ef8956e6223b00a2) | 0.0014735     |
| The same account subscribes again                                                                                                 | [`f85698d1…`](https://stellar.expert/explorer/testnet/tx/f85698d1aafdc2a138f6c7f19dcec59c6e1f830f878de3c865e009d352861ffd) | 0.0488793     |
| It is billed at once: no second trial                                                                                             | [`50612063…`](https://stellar.expert/explorer/testnet/tx/50612063b9d89324c925b6a5fe6992b39b79a1cc144f9aab2c91345ccd3ae225) | 0.0274535     |
| It cancels in the middle of the period: 3.3333334 of 5 XLM come back, 1.6666666 are the merchant’s                                | [`099ada66…`](https://stellar.expert/explorer/testnet/tx/099ada66593760990be744a02e7a1912ef45df0e4706445a3d7b5a3556c382b3) | 0.0015067     |
| A subscriber with only a passkey agrees to at most 10 XLM every two minutes                                                       | [`7bad3a4d…`](https://stellar.expert/explorer/testnet/tx/7bad3a4d1cc1e2f7a0892df0ed569606541bf757dbd71520d7e299683d5f69e5) | 0.0588232     |
| The merchant announces a price of 8 XLM                                                                                           | [`3f84f60f…`](https://stellar.expert/explorer/testnet/tx/3f84f60f9d7f817ec9506b6002dd44c5901b4e37382d3d02c8aa65e3dc9df27f) | 0.0003965     |
| Billed at once, the subscriber pays the old price                                                                                 | [`bec4f8ff…`](https://stellar.expert/explorer/testnet/tx/bec4f8ffccb553b87f9dc6ac33df9d0ba8a71a7f501c36e40f210e60631e291e) | 0.0685793     |
| The subscriber pauses with a passkey                                                                                              | [`b6c09f47…`](https://stellar.expert/explorer/testnet/tx/b6c09f474a8b5e5bcc26b555d96b62bf57d745efb9fd4a1070dce656dc950dda) | 0.0009795     |
| After the pause and the notice, 8 XLM are billed                                                                                  | [`c0d056c2…`](https://stellar.expert/explorer/testnet/tx/c0d056c2089e85aba2debcc646eeab66e627225cba06a6d321a505d48e5ebfd7) | 0.0016602     |
| The merchant takes out what was earned                                                                                            | [`a8e34dd0…`](https://stellar.expert/explorer/testnet/tx/a8e34dd0159a4ccdd7a39b35da80d928e5e96350957723e2c5d947456e789419) | 0.0011607     |
| What the last charge has earned so far is freed once its time to undo has passed                                                  | [`8322ff98…`](https://stellar.expert/explorer/testnet/tx/8322ff987166a7cc8a196651fc22276d5c4963fda465dada3b7662496f40dc23) | 0.0004962     |

Merchant account 441 is owned by [`CDDIQTUVMU2HA2RNFKRVTJS3ZNUTJRW7HMMBIEZBRPYNCAD646WPKT46`](https://stellar.expert/explorer/testnet/contract/CDDIQTUVMU2HA2RNFKRVTJS3ZNUTJRW7HMMBIEZBRPYNCAD646WPKT46), which is the plan and not a key; its code hash is `a82226d98327ba15e73458d2707bca097a48d3458d6aaf62e2130e35078a9746`. Making the first plan from newly uploaded code cost 13.04 XLM that day, because it keeps the code on the ledger for sixty days; a plan made from code that is already kept cost 0.029 XLM. `npm run verify:plan` reads all of this from the network: that each transaction called what the table says, that the owner of the account runs the plan code in this repository and bills through this contract, what the subscriptions were charged, and that the plan's own record counts one charge undone, one cancellation with 8.3333334 XLM returned in all and one price rise. The passkey subscriber, account 443, was billed 8 XLM twice more by the biller's run further down, so its total is 29 XLM, the 13 of this table and those 16. `node scripts/plan.mjs` runs it again with a new plan and also shows the refusals: the merchant's own key charging, a second bill in a period, a second trial and a second undo for the same account, a bill during a pause, a pause that is too long, a wallet that is not the subscriber's asked to undo or cancel, and a payout of money that is not yet earned.

Where Berth keeps a fee from each charge, the merchant account receives a little less than the price, and a refund is counted on the whole price. The plan therefore bills only while the account holds everything it has set aside, and the merchant keeps a small float in it: on a charge that is undone the merchant bears Berth's whole fee on it, and on a cancellation its fee on the share returned. What a plan does not do is in [docs/LIMITS.md](LIMITS.md).

The first card of the site runs one subscription from start to refund on a plan that stands on testnet, [`CDCVADNYKHBQ7GWMAMMQOKAKRQ5O3VCFO5BVO4AINPJNC22TOZXHKFWI`](https://stellar.expert/explorer/testnet/contract/CDCVADNYKHBQ7GWMAMMQOKAKRQ5O3VCFO5BVO4AINPJNC22TOZXHKFWI) (2 XLM every ten minutes, merchant account 447, made by `node scripts/story.mjs`). Its record grows with every visitor.

### Paid from the wallet: nothing paid in ahead, one budget, one switch

Berth charges a subscription out of what the paying account holds in the contract, so a subscriber would have to pay in before the first charge and keep the account funded. [`contracts/purse`](../contracts/purse/src/lib.rs) removes that step and keeps the ceiling. The subscriber signs the limit as before, names their wallet to the purse (`enroll`) and gives the purse an ordinary token allowance. At a charge the purse moves from the wallet into the subscriber's own account exactly what the charge is short of, and Berth charges it, in one transaction:

- `fund_and_charge` is signed by the owner of the merchant account, as a charge in Berth is. `fund_and_bill` is for a merchant bound by a plan and anyone can send it; it moves money only if the plan itself then bills its price. The purse has no other call that moves money: nothing leaves the wallet except in the transaction of a charge.
- The purse never moves more than the subscriber's limit still leaves in the period, whatever the allowance says, and it pays into no account but the one the wallet enrolled.
- `set_budget`, signed by the wallet, is one ceiling across every subscription and merchant paid from it: at most so much of a token per period. A charge that would take the wallet above it is refused whole. Only the wallet sets, changes or removes it.
- `stop`, signed by the wallet, refuses every charge from it, for every merchant, in one transaction; `resume` lifts it. The subscriptions themselves stand.
- A charge that is refused, for any reason, takes nothing from the wallet and uses nothing of the budget, because the move and the charge are one transaction.
- The subscriber ends it from the wallet alone: by `stop`, by setting the allowance to zero, by `leave`, or by cancelling the subscription. A plan cancelled with `cancel_out` returns the unused share to the wallet.

The merchant holds no allowance at any point. The allowance is the token's own and expires (the SDK asks for 90 days), so the wallet signs it again from time to time. A biller run with `berth bill run --purse <contract>` charges a short account from its wallet in the same round. This run on testnet used a period of two minutes, in XLM and then in Circle's test USDC:

| Step                                                                                  | Transaction                                                                                                                | Fee paid, XLM |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------- |
| A purse is made for this contract                                                     | [`0a37fa72…`](https://stellar.expert/explorer/testnet/tx/0a37fa72889add159b81d539fb27b0b59e4e565227a3fd450df9fe96b98d34dc) | 0.0141701     |
| A subscriber agrees to at most 10 XLM every two minutes and pays nothing in           | [`fcc1b037…`](https://stellar.expert/explorer/testnet/tx/fcc1b0376646c59b873a89d4866e9b9a2510bb7d5557047a7884f25f54b3ef8f) | 0.0586716     |
| The subscriber’s wallet enrolls the account with the purse                            | [`40eeb710…`](https://stellar.expert/explorer/testnet/tx/40eeb71062f93f25fda0eaaeed2b35c266e6825cdcef72febe209c3b1b3e2632) | 0.0868682     |
| The wallet allows the purse up to 40 XLM for 90 days                                  | [`a9cc10e3…`](https://stellar.expert/explorer/testnet/tx/a9cc10e3ee5c2c839fbb4c5548ac3a095a6d90749af803913344c9b583ff4ec1) | 0.0190667     |
| The merchant charges 5 XLM and they leave the wallet in this transaction              | [`aefdb872…`](https://stellar.expert/explorer/testnet/tx/aefdb87233ace3c5db293bbfdcf578b18833c095dc5174f4eb4ee28b61c34fbd) | 0.0382884     |
| A stranger’s key bills a plan’s 3 XLM from the wallet                                 | [`235f6363…`](https://stellar.expert/explorer/testnet/tx/235f6363d653bace15b0394000b556f576934862566ec839b18fd0c4d7ee1a92) | 0.070079      |
| The merchant’s biller charges 4 XLM from the wallet of an account that holds nothing  | [`01898bb0…`](https://stellar.expert/explorer/testnet/tx/01898bb0aba4dbb041e8b5cd7a3b0f5dc5c7623bd81a51b4350b753d56fe9e18) | 0.0025756     |
| The subscriber sets the allowance to zero                                             | [`7f615594…`](https://stellar.expert/explorer/testnet/tx/7f6155944c141c2ba281bd072992ef35b0242fa0283abda493dde16404def838) | 0.0008757     |
| The subscriber leaves the purse                                                       | [`2efea588…`](https://stellar.expert/explorer/testnet/tx/2efea5884f7331f36ce1a72db63b63ca244a201a9c425a545af0921114f73369) | 0.0009802     |
| The subscriber enrolls again                                                          | [`1e635004…`](https://stellar.expert/explorer/testnet/tx/1e635004f5315448654606730d7a827d15875a1d6c3c83d9d3f9e5c732858f9f) | 0.0391783     |
| The wallet sets one budget: 6 XLM every two minutes to all its subscriptions together | [`5b62c183…`](https://stellar.expert/explorer/testnet/tx/5b62c1833791542315d7b96a3f4abb5a47f68c613eb31fe00650c4ef301ba75a) | 0.075592      |
| A period later the merchant charges 5 XLM from the wallet again, inside the budget    | [`1cabd939…`](https://stellar.expert/explorer/testnet/tx/1cabd93934dd96fa4bfaebc0302cf473915a62bdcd8b47663e479750e3b7960b) | 0.0027174     |
| Another subscription takes the 1 XLM the budget still leaves                          | [`42886b26…`](https://stellar.expert/explorer/testnet/tx/42886b26395ff00504fa37ddd7b4650f31f2fa33f5c60d9305b35eda46629781) | 0.0027174     |
| The wallet raises its budget to 20 XLM                                                | [`2bfac8bc…`](https://stellar.expert/explorer/testnet/tx/2bfac8bc2783aee4978d978f8bb790f3c7271068b3e48d394d1649c1493369eb) | 0.0004658     |
| The wallet stops everything paid from it                                              | [`3de9254d…`](https://stellar.expert/explorer/testnet/tx/3de9254d2e7b4503b89549224f2c284b4cd6b83a8d421541301020921128e632) | 0.0003928     |
| The wallet resumes                                                                    | [`4df23e87…`](https://stellar.expert/explorer/testnet/tx/4df23e87ba885936c25722795cd2036c5a71118119316478905751aa6bff3756) | 0.0008301     |
| The plan is billed from the wallet again                                              | [`5d88e974…`](https://stellar.expert/explorer/testnet/tx/5d88e974d19c8dc3e3d4b90afe3663e4fa682d359184af00021d82d718ff230f) | 0.0033007     |
| The wallet cancels the plan: 0.875 XLM arrive in the wallet                           | [`5784694f…`](https://stellar.expert/explorer/testnet/tx/5784694f165a37d37e824fad6ca17b90dcf1a850d1321fc4dd63349af81b4ba9) | 0.0022552     |
| The subscriber agrees to at most 1 USDC every two minutes                             | [`b882a11b…`](https://stellar.expert/explorer/testnet/tx/b882a11b1806889f41b6f27297f7aae1fcd57586e3f9b22a2408449223e7a332) | 0.0488793     |
| The wallet allows the purse up to 2 USDC                                              | [`713ff63e…`](https://stellar.expert/explorer/testnet/tx/713ff63e6e01191a960765ee0b1bd09142b5ca2b01086c80eae6d23a46cace13) | 0.0190811     |
| The wallet sets a budget in USDC: 0.5 every two minutes                               | [`1740362a…`](https://stellar.expert/explorer/testnet/tx/1740362affe2586f116c8d8b0c70d2b7bab4fa69690a534069b87cb20ee59489) | 0.075592      |
| The merchant charges 0.3 USDC and they leave the wallet in this transaction           | [`2ad70c8a…`](https://stellar.expert/explorer/testnet/tx/2ad70c8ab9026cdd9a79513380748cb6c8e568599ba079dec0ed0db48ca6e7dc) | 0.0385587     |

Each charge in the table found account 445 empty and took its amount from the wallet `GDI72NGRMNG3TJUMRQ4B6ERVVYXW4MPAQRGIZSDATLBD336FTHSEWQVU` in the transaction that made it. The purse is [`CAFL6EFNU5SY7RL456DRCMRLII3FBOX5R6723LQMTA7PEKFN4AHUNQLP`](https://stellar.expert/explorer/testnet/contract/CAFL6EFNU5SY7RL456DRCMRLII3FBOX5R6723LQMTA7PEKFN4AHUNQLP); its code hash is `5d41826cb3fa40590bd4405d18787a40a23163178c709d0ce1e8780699b60c2c`. `npm run verify:purse` reads all of this from the network: that each transaction called what the table says, that the purse runs the code in this repository and pays into this contract, which wallet it names for the account, the wallet's budgets in XLM and in USDC, that it holds nothing in either, and what the four subscriptions were charged. `node scripts/purse.mjs` runs it again with a new purse and also shows what moves nothing: a charge above what the limit leaves, a charge above what the budget leaves, a charge while the wallet has stopped, a call by a stranger's key, a second bill of the plan in a period, a wallet that has left and an allowance set to zero. The first purse made from newly uploaded code cost 7.5 XLM at that day's price for storage; this one, made from code already kept, cost 0.014 XLM. Its other fees are compared with paying in ahead in [docs/COSTS.md](COSTS.md#paid-from-the-wallet), and what a purse does not do is in [docs/LIMITS.md](LIMITS.md).

### A plan billed with nobody at the keyboard

A plan bills when someone calls `bill`, and frees what a charge earned when someone calls `release`. `berth bill run --fixed-plan <plan>` is that someone: a process that finds the plan's subscribers on the ledger, has the plan bill each one that is due, and frees for the merchant what a charge earned once its period is over. It runs with any funded key, because the plan asks for no signature, so it holds no key that can move the merchant's or a subscriber's money. With `--purse <contract>` it bills an account that holds too little from the wallet that enrolled it. A subscriber that cannot pay is passed over, reported once, and billed in the round after the money is there. It keeps a file and goes on from it after a stop; the file is a convenience, since the plan itself refuses a second bill in a period whoever sends it.

This run on 26 December 2026 used the plan above (8 XLM every two minutes by then) and the purse below. Three new subscribers agreed to it: account 655 paid 20 XLM in, account 656 kept its money in its wallet, account 657 paid nothing in. Each round was the command started anew, `berth bill once --fixed-plan`, with a key made for the run. Round 1 billed 655 from its account and 656 from its wallet, passed over 657 and said why, and billed the passkey subscriber of the earlier run, 443, which was long due. Round 2, a moment later, sent nothing. Round 3 was a second biller with another key and no file: it found the same subscribers and sent nothing. Account 657 then paid 8 XLM in and round 4 billed it alone. Round 5, in the next period, billed 655, 656 and 443 once more, found 657 short again, and freed what the charge of 657 had earned. The three then ended their subscriptions with Berth's own `cancel_subscription`, and round 6 found them ended.

| Step                                                                          | Transaction                                                                                                                | Fee paid, XLM |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------- |
| A subscriber agrees to the plan’s 8 XLM every two minutes                     | [`8dc57c03…`](https://stellar.expert/explorer/testnet/tx/8dc57c0301a15fda01e39ce951339869fe317bb06805fbe64b207db3d28052da) | 0.0586716     |
| It pays 20 XLM into its account                                               | [`c1d5eab9…`](https://stellar.expert/explorer/testnet/tx/c1d5eab9bf923c6b14bf1dced722cd699fda77868eca4384b900db3bf437f1e7) | 0.0143209     |
| A second subscriber agrees and pays nothing in                                | [`2243c791…`](https://stellar.expert/explorer/testnet/tx/2243c7919eebe70b37fafbb828e2df90d3804d4d8805d842b3246d99fcba1c67) | 0.0586716     |
| Its wallet enrolls the account with the purse                                 | [`b60b1b02…`](https://stellar.expert/explorer/testnet/tx/b60b1b027c33485f1e4b8bc42610e579d0da3d06c06ec0c2dd9ec8ccc1cc7251) | 0.0868683     |
| The wallet allows the purse up to 40 XLM                                      | [`38278c17…`](https://stellar.expert/explorer/testnet/tx/38278c17de543b81b8a5414c0aa26cb00214c00a3df7db69ab0f3f7f50829f35) | 0.0190668     |
| A third subscriber agrees and pays nothing in                                 | [`b12ea49c…`](https://stellar.expert/explorer/testnet/tx/b12ea49c4662bc92bec4e3a64da42156e1e0d30c419be67662dbd1811c316235) | 0.0586716     |
| Round 1: the biller bills the first 8 XLM from its account                    | [`146f230f…`](https://stellar.expert/explorer/testnet/tx/146f230f5fb60d0733fbbdc466cb3512a54f8a8d2c5ae8370cedddf36f4db866) | 0.0685795     |
| Round 1: the biller bills the second 8 XLM from its wallet                    | [`92b4e65d…`](https://stellar.expert/explorer/testnet/tx/92b4e65dd7ae6a8487042150fa40a356c09130464c137f9cf7830abd5d236bf2) | 0.0832051     |
| Round 1: the biller bills 443/1, a subscriber from the run that made the plan | [`0b00088a…`](https://stellar.expert/explorer/testnet/tx/0b00088a3152235cd997cb562368836ec1497bcfacd23bb17678b3dd154b8f1f) | 0.0016602     |
| The third subscriber pays 8 XLM in                                            | [`5fa501af…`](https://stellar.expert/explorer/testnet/tx/5fa501afcccc6e3a7d0e61fb39327e35c8fa11134a6b0369d77dfb3c461181dd) | 0.0143209     |
| Round 4: the biller bills the third, which was short before                   | [`886614dc…`](https://stellar.expert/explorer/testnet/tx/886614dc17010ee01668f929a3854aaeb3b99124b7fc1c79a998752cdb8a44e8) | 0.0685795     |
| Round 5, the next period: the first is billed again                           | [`5da11eee…`](https://stellar.expert/explorer/testnet/tx/5da11eee0143da77349f7f94970ed84d4bae8bae87dcc3063dcfd2d864ca5ce7) | 0.0016604     |
| Round 5: the second is billed again from its wallet                           | [`508fd328…`](https://stellar.expert/explorer/testnet/tx/508fd328dcac0140daa7cecdd2ffc94368616fa6e73fcbfe078efaaad4c9c99f) | 0.0031598     |
| Round 5: 443/1 is billed again                                                | [`914ede4a…`](https://stellar.expert/explorer/testnet/tx/914ede4abd22981fab4746bba1b9d908ff543664e53e23964797cbbbef01f70c) | 0.0016602     |
| Round 5: the biller frees what charges of the period that is over have earned | [`6c10ed54…`](https://stellar.expert/explorer/testnet/tx/6c10ed54731ec68b71cfa2e97b5dafed7491dbbc1783bb317ece1aabc0c87ecf) | 0.0005023     |
| The first subscriber ends its subscription in Berth itself                    | [`cf62156f…`](https://stellar.expert/explorer/testnet/tx/cf62156fa8b03f74c9238fcfdb6304b2a8303b85dd8fe49543eb96e041fd6478) | 0.0004672     |
| The second subscriber ends its subscription in Berth itself                   | [`1467e47a…`](https://stellar.expert/explorer/testnet/tx/1467e47a2565749495deb8cc876b60fc4b56a6ab49142f1890c55bbacdff3f81) | 0.0004672     |
| The third subscriber ends its subscription in Berth itself                    | [`5af38543…`](https://stellar.expert/explorer/testnet/tx/5af38543b1d210a8ab71cee66a14a05f379977207a9dbe061105674faf5428e3) | 0.0004672     |

`npm run verify:plan-biller` reads this from the network: that each transaction called what the table says, what each subscription was charged in all (16, 16 and 8 XLM, and 29 XLM for 443 with the 13 of the earlier run), that the purse holds nothing, and that the plan's record still counts one charge undone, one cancellation with a refund and one price rise, so the rounds added charges and nothing else. Account 443 holds 1 XLM after this run, so a later round finds it short. `node scripts/plan-biller.mjs` runs it again with three new subscribers.

### A standing plan billed every day by a public job

<!-- daily-plan:start -->

A plan stands on testnet that a public job bills every day: [`CD4Q7XKFZAPISEJSPEIPLFYQYODQELPJKKM5ZA7KCRBC42K5LPPSUFQK`](https://stellar.expert/explorer/testnet/contract/CD4Q7XKFZAPISEJSPEIPLFYQYODQELPJKKM5ZA7KCRBC42K5LPPSUFQK), 0.5 XLM every day, merchant account 678. It was made on 26 December 2026 by `node scripts/daily-plan.mjs`, and the key that made it is used for nothing since. It has two standing subscribers. Account 679 paid 2000 XLM in, the price of 4,000 days. Account 680 paid nothing in: its wallet `GAUSRJOVIIYS4VXBUFVNY7UOJVLTLNDQKMR3XTA46ESCQVCDMH7BMC42` enrolled it with the purse and allowed the purse 100 XLM until ledger 9482795, about 175 days, the longest an allowance on testnet lasts. Both fall due at 20:40 UTC each day.

The job is [`.github/workflows/daily-bill.yml`](../.github/workflows/daily-bill.yml). Once a day it runs `node scripts/daily-bill.mjs`: one round of `berth bill once --fixed-plan` with the purse, sent by `GDQN44UUKESCF3SJUEHGHOWERVFT5R33I3QZCIGEYDKWXFMZEJQ4TSFX`, a testnet key that is public on purpose (`scripts/daily-key.mjs`) and holds no right over the plan or anyone's money. Each run writes what it did to its summary: who was due, each charge with its transaction, who was not billed and why. [Its runs are listed here](https://github.com/Androlic1/berth/actions/workflows/daily-bill.yml). The last two rows of the table are the first round, run by hand with the same command on the day the plan was made.

| Step                                                                                                     | Transaction                                                                                                                | Fee paid, XLM |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------- |
| A plan is made: 0.5 XLM every day, a week of notice before a higher price; it opens merchant account 678 | [`f5caff6d…`](https://stellar.expert/explorer/testnet/tx/f5caff6d58fdcead514e492f840c6bce1bf24cc6fd7905888817944c117c3de8) | 0.0974769     |
| The merchant puts 5 XLM of its own into the plan’s account                                               | [`3311a5ea…`](https://stellar.expert/explorer/testnet/tx/3311a5eac6513ca9d18fa1e392c78eca0c5dfaa8bf7a75464fdc5defa63e0b56) | 0.0143209     |
| The first subscriber opens account 679                                                                   | [`4746ab6e…`](https://stellar.expert/explorer/testnet/tx/4746ab6e34841152dc649e578d625a838640d065a4a8933a5085ff37d93f8255) | 0.0196968     |
| It signs a limit for the plan: at most 0.5 XLM every day                                                 | [`33714463…`](https://stellar.expert/explorer/testnet/tx/337144633ef88f5f9637f5994656814bc9032810a82b3fb671cd1cd61582dd89) | 0.0586716     |
| It pays 2000 XLM into its account, the price of 4,000 days                                               | [`99521fd1…`](https://stellar.expert/explorer/testnet/tx/99521fd12a6bbdc5bb01023492eebe4728f892bd502c45060d7c029a74877301) | 0.0143209     |
| The second subscriber opens account 680 and pays nothing in                                              | [`252be40d…`](https://stellar.expert/explorer/testnet/tx/252be40d4a292c615bc19ebff7aee94489527b47d6bd9228cbba46c8b7c067b7) | 0.0196968     |
| It signs the same limit                                                                                  | [`f0aa694f…`](https://stellar.expert/explorer/testnet/tx/f0aa694f4aa99e3342a87a0b61738c4435cada26d8e599813c2606ab6d8529f1) | 0.0586716     |
| Its wallet enrolls the account with the purse                                                            | [`d1696c22…`](https://stellar.expert/explorer/testnet/tx/d1696c22123c80dba13a7b4e4e62dc48c046e86d5f248f42cec3de3a28e53c4d) | 0.0868683     |
| The wallet allows the purse up to 100 XLM for 175 days                                                   | [`bf0c7a47…`](https://stellar.expert/explorer/testnet/tx/bf0c7a47129730b03cafe8c83085b8047463505007f7e0adf8e46abe72fcd2a0) | 0.0365391     |
| The first round of the job bills 679/1 0.5 XLM from its account                                          | [`c4e42894…`](https://stellar.expert/explorer/testnet/tx/c4e4289497854e4d54ba74721597fce5f65300731c27f2a1542da674aab625fe) | 0.0685795     |
| The same round bills 680/1 0.5 XLM from its wallet, through the purse                                    | [`78894f1f…`](https://stellar.expert/explorer/testnet/tx/78894f1f9b452aedc9c6a8a86fb0fe527cb83857cda531f83c97ae728a7f55a2) | 0.0832046     |

`npm run verify:daily-plan` reads from the network that each transaction did what the table says, that the plan runs the code in this repository and has this price written in it, that both subscriptions are active and were charged at least the 0.5 XLM of the first round, and that the purse names that wallet for account 680. The sums grow by 0.5 XLM a day, so the record names the least. When the allowance runs out the job reports the second subscriber as not billed, with the reason; `node scripts/daily-plan.mjs --renew` gives it again on the machine that keeps the wallet's key. After a reset of testnet the plan is gone, the job says so and exits with code 2, and `node scripts/daily-plan.mjs` makes a new one.

<!-- daily-plan:end -->

## On mainnet

The same code runs on Stellar's public network since 23 December 2026:
[`CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P`](https://stellar.expert/explorer/public/contract/CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P).
Its code hash is the one of the testnet deployment (`db501e37…`), and this checks it and every transaction below
against mainnet, reading only:

```
npm run verify:mainnet
```

| What happens                                                             | Transaction                                                                                                               | Fee paid, XLM |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------- |
| The contract's code is put on the network                                | [`2f70d5ac…`](https://stellar.expert/explorer/public/tx/2f70d5ac689aea065323ca7d74fca8f841d3c873f108d7760901cbdac0b8bf0c) | 61.0642785    |
| The contract is created from it                                          | [`6d94a02f…`](https://stellar.expert/explorer/public/tx/6d94a02f4bc44708ed6d5b348bd8af0e4cc5b7da6412ff9b4db5f37256424afc) | 0.0833000     |
| The drop contract's code is put on the network                           | [`ece473c0…`](https://stellar.expert/explorer/public/tx/ece473c0220b52b26db450726e7e9b2b0df46f5cfdb3d1c6bdfa76a1b521b588) | 2.8038682     |
| Drop addresses are turned on                                             | [`74cb5f4a…`](https://stellar.expert/explorer/public/tx/74cb5f4ae618ca08d2ea02b6b959280930e4996215a71425384c7900f55cc631) | 0.0117283     |
| The merchant opens an account                                            | [`96765a26…`](https://stellar.expert/explorer/public/tx/96765a26a0e180af5eea04c312294fb4e8988cf24ad8cca6b0b3e3a39c22848a) | 0.0460193     |
| The customer opens an account                                            | [`6f0033f9…`](https://stellar.expert/explorer/public/tx/6f0033f9333b9474b28d489ae18796c7a1f92a19660f51864eab7f8a722878ab) | 0.0386864     |
| An invoice for 1 XLM is created                                          | [`e3060188…`](https://stellar.expert/explorer/public/tx/e3060188bacd3e2f13f7d7dec18b16f25f999f4baea2086c97b920ad3d434282) | 0.0942246     |
| It is paid by a plain transfer to its `W...` address                     | [`d45543d3…`](https://stellar.expert/explorer/public/tx/d45543d37759f5f240472a567e9376caa8dd7dca80f0e791f1920a3b60d7210d) | 0.0381094     |
| The attester reports the payment and the invoice is paid                 | [`18a7bdb8…`](https://stellar.expert/explorer/public/tx/18a7bdb8d8480aad2a2be36be97504663cdab5ce92e510e8274af4cacb3cf4e7) | 0.1405850     |
| 3 XLM are sent to the customer's drop address                            | [`40613892…`](https://stellar.expert/explorer/public/tx/406138922598cabb8041acbe5410463f0fcdaedbf0569301f61be1bb38e338ef) | 0.0380909     |
| They are collected, with no attester's word                              | [`e37e27cb…`](https://stellar.expert/explorer/public/tx/e37e27cbfc1859a27aaebef62b61d476ca24efbada3f2ba97863caf44ac4ec86) | 0.0717536     |
| The customer signs a limit: at most 0.5 XLM every 30 days                | [`6450d005…`](https://stellar.expert/explorer/public/tx/6450d0056d6b5acde339673f70b51d7d4dac94cfc8b357d66aedb64ece4e6652) | 0.1163374     |
| The merchant charges 0.5 XLM under it, with no signature of the customer | [`3fd88bba…`](https://stellar.expert/explorer/public/tx/3fd88bbaf43da29c47f9982c984048fe0d1940d95e200e519595dba81dc540a4) | 0.0008649     |
| The merchant withdraws 1 XLM                                             | [`f24f2410…`](https://stellar.expert/explorer/public/tx/f24f241089989d2c3fcb1cffcae24c8610f9e9a70803dd515630c677e32a260a) | 0.0010814     |

A second charge in the same period was tried and refused by the contract (`LimitExceeded`); a refused call
leaves no transaction, and `verify:mainnet` reads that subscription 2/1 was charged 0.5 XLM in all. The audit of
the contract's books against the ledger passes: it holds 3 XLM and owes 3 XLM.

Putting the code there cost 63.96 XLM once, nearly all of it rent for 66 KB of contract code. Everything after
it cost 0.59 XLM in all for the ten transactions that follow in the table; a charge under a subscription cost 0.0008649 XLM.

This deployment shows that the contract works on the public network with real XLM. It is not a service to put
money in: the code has not been audited, one key is admin, one attester reports deposits, and no guardian key is
set there. The web app reads and writes testnet, with one exception: its page `#/mainnet`, which works with the
visitor's own wallet and with the plan described next, when there is one.

### A plan on mainnet

<!-- mainnet-plan:start -->

One small plan stands on mainnet beside the contract: `CBKGRCZEA6ZHZCD5FNELAOIG4DOZ4KK7TBKBJR4H7IG2QMJVBNQJRCB5`, 0.1 XLM every 30 days,
with a week of notice before a higher price. It owns merchant account 3; its code hash is the one of
the plan on testnet (`a82226d9…`). The page `#/mainnet` of the site subscribes to it with the
visitor's own wallet, has it billed and cancels, and the plan sends the unused part of the 30 days back.
`npm run verify:mainnet` checks the record of it, `packages/cli/mainnet-plan.json`, as well.

| What happens                                                                            | Transaction                                                                                                               | Fee paid, XLM |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------- |
| The plan’s code is stored on the ledger (27961 bytes, sha256 a82226d9…)                 | [`917efd89…`](https://stellar.expert/explorer/public/tx/917efd89cd4a55547691c848cda8ed2e50d33cb00cb6138d51e322427a529bb4) | 29.3139169    |
| A plan is made: 0.1 XLM every 30 days, no trial, a week of notice before a higher price | [`beea7a47…`](https://stellar.expert/explorer/public/tx/beea7a47a7cc2a129c77cec020b72b78d9af6e05b525e67bdc278b65ab3bbf36) | 0.1937997     |
| The merchant puts 0.1 XLM of its own into the plan’s account                            | [`10580f58…`](https://stellar.expert/explorer/public/tx/10580f58484975f59b0bd9cf813c496a40ba9a52bb2ada4b4a4f7cc7724c4882) | 0.0273202     |
| It signs a limit for the plan: at most 0.1 XLM every 30 days                            | [`cf95390f…`](https://stellar.expert/explorer/public/tx/cf95390fac5762a11aecc8a41a8beaaad0fdfb01639d5bc05a208788e8e84180) | 0.1163374     |
| The plan bills its price, 0.1 XLM                                                       | [`6ff46b07…`](https://stellar.expert/explorer/public/tx/6ff46b07765b2e647a5cc58b56e66630ab1ac39f34321ebdbf9a73933253fcdf) | 0.0940342     |
| The subscriber cancels; the plan returns the unused part of the 30 days to the wallet   | [`80b07157…`](https://stellar.expert/explorer/public/tx/80b07157282d528bb199d36af7d61c20131022ed91044500fb1f022ea31227c4) | 0.0019073     |

Making it cost 29.7473157 XLM in fees, nearly all of it for storing 27961 bytes of plan code.
The run in the table is the deployer's own account doing once what the page asks of a visitor.

<!-- mainnet-plan:end -->

### The mainnet page, run with a wallet extension

On 27 December 2026 the page `#/mainnet` was gone through once with the Varial extension and a wallet that is
not the deployer's, `GATPSSPOOVCWGT3VUMHGBWOTURXOQIIIQUPSRAHHCWMJS4DBOPOU366Q`: five signatures, all on the public
ledger. The wallet was the author's own, funded for this run; no stranger has used the page.

| What the wallet signs                                                            | Transaction                                                                                                               |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Opens account 4 in the contract                                                  | [`674785e5…`](https://stellar.expert/explorer/public/tx/674785e5e40b03cda53b0d9780741b937bbd3a803fe3c5bfe79d9a7d3861d641) |
| Pays 0.1 XLM into account 4                                                      | [`1470be64…`](https://stellar.expert/explorer/public/tx/1470be64480ef199ef346c506b7eed96b0414c267525410577a8cd42b1bf9531) |
| Signs the limit: at most 0.1 XLM every 30 days, to the plan’s account            | [`8ca9a917…`](https://stellar.expert/explorer/public/tx/8ca9a9170f79ea51853112aa158c08b866e6f789eae5f17e49ba0951b518f5e0) |
| Has the plan bill 0.1 XLM                                                        | [`e74eea0d…`](https://stellar.expert/explorer/public/tx/e74eea0df88c9a20bdb621c5dcb3f17906ac6a333f8ce2d17a571c6f365c2364) |
| Cancels; the plan returns the unused part of the 30 days in the same transaction | [`77ca9715…`](https://stellar.expert/explorer/public/tx/77ca97151f4b8aebbe3acc88eb5351af6053824f16be6ed0a8b832048dd5ad61) |

Two things came out of that run. The payment was refused twice before it went through: the page offered the
network's minimum to be included, 100 stroops, on a ledger where most contract calls paid 200. Every transaction
this project builds now offers up to 10,000 stroops (`INCLUSION_FEE` in `packages/sdk/src/networks.ts`), of which
the network charges only what it needs; the remaining four signatures went through at once with that change. And
the wallet showed a warning from Blockaid, "This site was flagged as malicious", on every mainnet signature. The
same wallet shows no warning for the same site on testnet. It was reported to Blockaid as a false positive on the
same day; whether and when the warning is lifted is not in this project's hands.

What the page does there and what it refuses is in [docs/LIMITS.md](LIMITS.md).
