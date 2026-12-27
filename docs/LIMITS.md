# Limits

What Berth does not do, where it needs trust, and what was measured. The README has the short version.

- Not audited. Do not put real money in it.
- Throughput. An attester sends one transaction per deposit and the network takes one transaction per key per
  ledger, so one attester reports about twelve deposits a minute; under a burst, credits arrive late but arrive.
  Accounts are numbered by a single counter, so only one account opens per ledger and others are retried. Each
  account creates one invoice per ledger; a merchant who needs more spreads them over several accounts.
- On the testnet reference deployment the author runs both attesters and holds the admin key, so "2 of 2" there
  shows the mechanism, not two independent parties.
- An attested credit is only as timely as the attesters. The contract cannot be made to see a plain transfer;
  that is a property of the protocol, not of this code. A drop address does not depend on attesters at all.
- A drop address needs a wallet that can send to a contract (`C...`) address, and a second transaction to
  collect. The contract does not learn the sender, so an exact invoice paid through its drop cannot return an
  overpayment by itself; the extra waits in the invoice for the merchant to refund. A payment counts when it is
  collected, not when it was sent: collected after the invoice closed, it is held as a late payment for the
  merchant to refund or accept. Money at the drop of an id that names nothing goes to the house account, as it
  does for a `W...` address.
- The mainnet deployment (`CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P`, 23 December 2026) is there
  to show the code running on the public network. One key is its admin and can replace the code, because no
  guardian key is set; one attester reports deposits to `W...` addresses, so that attester alone decides what
  they credit (drop addresses need nobody). The code has not been audited. The web app talks to it on one page
  only, `#/mainnet`, described in the next point.
  Its code and instance are paid for about 120 days from the deployment, until about 22 April 2027. From 15 days
  before that, the first call that touches the contract also pays for 15 more days of its 66 KB of code, which
  was about 9 XLM at the price of 25 December 2026 (keeping the code for 61 more days was simulated at 35.76 XLM
  that day); after the end the code must be restored before any call works.
- A wallet that checks sites with Blockaid (Varial does) shows "This site was flagged as malicious" before each
  mainnet signature on this site, and none on testnet. The page asks for no key and for nothing but the named calls
  it shows; the warning was reported as a false positive on 27 December 2026 and may still be there
  ([docs/DEPLOYMENTS.md](DEPLOYMENTS.md#the-mainnet-page-run-with-a-wallet-extension)).
- The mainnet page of the site (`#/mainnet`) exists to let someone with a wallet see a subscription billed and
  refunded with real XLM, and for nothing else. It uses the one plan recorded on mainnet since 26 December 2026
  ([docs/DEPLOYMENTS.md](DEPLOYMENTS.md#a-plan-on-mainnet)); were that record absent, it would ask no wallet for
  anything. The plan
  is 0.1 XLM every 30 days, and the page asks for exactly that to be paid in. The network's fees for its five
  signatures are larger than the price. Only a wallet the visitor connected signs there: the keys the site makes
  for testnet are refused for any other network before a transaction is built (`apps/web/src/places.ts`, held by
  tests). The page does not put a call to the wallet whose fee is above 1 XLM, so when the plan's code has under
  30 days left (about 90 days after it was stored), or the contract's under 15, it stops with a sentence rather
  than have a visitor pay several XLM to keep code on the ledger; whoever runs the deployment extends it, or the
  page stays stopped. While someone stays subscribed, anyone can have the plan bill 0.1 XLM once every 30 days,
  as long as the account in the contract holds it; the page pays in one price, so a second bill finds nothing
  unless more is paid in. The plan's merchant key is the deployer's: it can announce a higher price a week ahead
  (which no subscription with a limit of 0.1 XLM would pay), close the plan, and take out what was earned, not
  what is set aside for refunds. The admin key of the contract can replace its code, as said above, and code that
  was replaced could take what the contract holds; that is why the amounts are this small. The page was run end
  to end on testnet with a stand-in for a wallet extension (`scripts/web-mainnet.mjs`); on mainnet it is run by
  hand, with a real wallet.
- The fee limit (`maxFee`, `--max-fee`, `BERTH_MAX_FEE`) is checked against the fee the network asked for when
  the call was simulated, before anything is signed or sent. It covers every call the SDK sends to a contract,
  and `payToAddress` when a limit is passed to it; it does not cover `berth deploy`, `berth drops on` (which
  uploads code) or `berth demo`, nor the plain payments of classic assets. It is a refusal, not a queue: a biller looks at the
  subscription again in its next round, and a period that passed while the price stayed above the limit is not
  charged afterwards, as with any period that passed unpaid.
- The landing page's payment and subscription run on testnet with keys the faucet funds with 10,000 XLM, and
  take up to eight calls. Each call is limited to 300 XLM. At midday on 22 December 2026 opening an account
  cost about 25 XLM, more than a hundred times the evening before, and 49 XLM two hours later; the price rises
  with the network's stored data, for every contract on testnet alike (calls by 48 other accounts read in the
  same minute paid 16 to 163 XLM where they created an entry). A transaction cannot offer more than about 429
  XLM, so a call priced above that cannot be sent by anyone; the SDK and the pages say so in those words. Should it rise about fifty times more, those two buttons stop at a step with a sentence
  that says so; reading, the audit and `npm run verify` cost nothing and keep working. The shop in that
  subscription is a second key of the same browser: the run shows what the contract enforces between two keys,
  not an independent merchant.
- A passkey account (`contracts/passkey`) authorizes whatever its passkey signed. The device's prompt names the
  site and not the call, so the person relies on the page to ask for the call it shows; a passkey answers only
  the site it was made on. The contract checks that a person was present and, for an account made as verified,
  that the device verified who they are, and that the signature was made for the site the account was made on; it
  does not check the device's signature counter.
  An account made for a device that cannot verify a person accepts a bare touch. Its key cannot be changed and there is no recovery: a passkey kept in a synced
  keychain survives a lost device, one kept on a single device does not. The address of the account depends on
  the key that deployed it, so the page keeps it in the browser; another browser with the same synced passkey
  needs to be told the address. Someone else pays the network's fees for it, on the landing page the browser's
  own test key. It has been run with Chromium's virtual authenticators (one built into the device, one a plain USB key) and with keys made in software,
  and by hand once with the passkey of an Android phone in Chrome (account 562 on testnet, 25 December 2026); not yet
  with an iPhone's or a security key's passkey.
- A plan (`contracts/plan`) binds a merchant to its terms and to nothing else. The merchant can close it, which
  ends billing and takes back no charge. Every charge is set aside whole and earned by time: a cancellation
  returns `amount - floor(amount * seconds used / period)`, so a share that does not divide is rounded to the
  subscriber's side by less than one unit. The merchant's free balance grows when someone calls `release` or
  `release_all` (anyone can; the next bill of a subscription does it for the charge before) and is then exactly
  what was earned; a payout before that call can take less than was earned, never more. The time to undo
  cannot be longer than the period. A whole undo is limited for each paying account (`max_undos`, 1 unless the
  merchant chose otherwise, 0 allowed); after that, charges of that account are refunded by time from their
  first second. A trial is given once to a paying account. Both are remembered by account: a person who opens
  a new account is a new payer, and an account that subscribed and left inside the trial before anyone called
  `enter`, `bill` or the plan's `cancel` is not remembered. A subscriber who undoes or cancels keeps whatever
  was delivered. Where Berth keeps a fee, the merchant account receives less than the price while refunds are
  counted on the whole price, so the merchant keeps a float in the account and bears Berth's fee on whatever is
  returned: all of it on an undo, the returned share's part on a cancellation. Without enough in the account
  to cover everything set aside the plan bills nobody (`FloatTooLow`). A bill that comes late does not move
  the schedule; if nobody bills for a whole period or more, that time is not charged afterwards and the
  schedule starts anew at the late bill. A pause moves the next charge and does not stretch what was paid for;
  the longest pause is counted from the day that charge falls due. A price change does not change what a
  charge already made gives back. The record counts what the plan did, not for whom: a merchant can subscribe
  to its own plan. The plan cannot be switched off by the merchant, but it runs on Berth: Berth's admin can
  pause Berth, and where no guardian key is set can replace its code, which would end what a plan promises.
  While Berth is paused a plan bills nobody, and its `cancel` with a refund, its `undo` and any withdrawal are
  refused, since each moves money in Berth; a `cancel` that has nothing to return, and Berth's own
  `cancel_subscription`, still end a subscription. The subscribe page and the merchant's page show the admin's
  address and whether a guardian key is set, read from the ledger. On the testnet deployment a guardian key
  is set, with a delay of two ledgers, and the author holds it and the admin key; on mainnet none is set.
  The float can be run down on purpose. Each new account that subscribes, is billed and at once undoes or
  cancels costs the merchant Berth's fee on what is returned (1% of the price on the reference deployment for
  an undo) and costs the one who does it the network's fees for opening an account, subscribing and leaving,
  about 0.63 XLM on testnet on the days measured in [COSTS.md](COSTS.md). Ten such accounts use up the float
  the command line suggests, and the plan then bills nobody until the merchant pays more in. What the
  contract gives a merchant against it: a plan made with no undo (`max_undos` 0, or no time to undo), which
  leaves only the fee on the share a cancellation returns, and a larger float, which anyone can pay in. It
  has no limit on how many accounts subscribe and no way to refuse a refund on cancelling.
  The plan has no upgrade and no admin, so its terms other than the price cannot change: a merchant who wants
  others makes a new plan, and subscribers agree to it anew. A refund sent out with `cancel_out` goes to the
  address that owns the account; an account owned by a passkey contract receives it there. The plan's code was
  written for this submission and has its own tests, a property test and a run on testnet; it has not been
  reviewed by anyone else. One plan with this code stands on mainnet, for 0.1 XLM every 30 days, as a proof that
  it runs there ([DEPLOYMENTS.md](DEPLOYMENTS.md#a-plan-on-mainnet)).
- A purse (`contracts/purse`) pays a subscriber's own account from their wallet at the moment of a charge. It
  rests on an ordinary token allowance, which has an amount and a last ledger: the SDK asks for 90 days, the
  network allows about six months, and the subscriber renews both, so the purse is not signed once and for
  all. When the allowance is used up or over, a charge is refused and the biller reports the account as
  short. The purse moves money only in a call that charges it in the same transaction, never more than the
  signed limit leaves in a period. Anyone can send `fund_and_bill`, and money moves only when the plan named
  in it bills that subscription its price in the same call. A budget is counted for each token apart, in
  periods of fixed length from the moment it was set: what is not used in a period is not carried over,
  changing the period's length starts a new period, and lowering the budget below what is already used takes
  nothing back and lets nothing more through until the next period. Only what leaves the wallet counts; a
  charge paid from a balance already in the account does not. `stop` and the budget bind the purse alone: a
  balance the subscriber keeps in Berth can still be charged inside the subscription's limit. A wallet
  enrolls at most 50 accounts. One purse serves one Berth contract. An account whose rule passes income on
  cannot be paid through a purse (`NotCovered`), because the money would leave before the charge. The purse
  keeps the wallet it names for an account for the longest time the network lets an entry be paid ahead,
  counted from enrolling and from each charge; after a longer gap the entry has to be restored first. With
  XLM, the wallet's minimum reserve cannot be drawn. A wallet that pays for several accounts gives one
  allowance, which they share. The purse has no admin and no upgrade. Its code was written for this submission
  and has its own tests, a property test and a run on testnet in XLM and in Circle's test USDC; it has not
  been reviewed by anyone else and is not deployed on mainnet. It was run with wallets that hold a key, not
  with a wallet owned by a passkey.
- A contract pays for the lifetime of its code. Berth extends it by itself, to 30 days whenever less than 15
  are left, inside an ordinary call; at testnet's price on 22 December that extension would have cost about
  12,900 XLM, more than one transaction can pay, and every call would have failed from then on. Anyone can
  extend an entry in smaller steps, so the reference deployment's code was extended that day to 50 days, in 80
  transactions paid with faucet money. On a network whose price is normal the contract's own extension costs
  a fraction of an XLM and none of this is needed.
- The daily job (`.github/workflows/daily-bill.yml`) bills one standing plan on testnet and nothing else. It
  is a scheduled workflow of GitHub, which can start late, can skip a run, and stops the schedule of a
  repository with no activity for 60 days; a day with no run is not billed afterwards. The key it sends with
  (`scripts/daily-key.mjs`) is public. With it anyone can spend its test XLM, which the job gets again from
  the faucet, or send the bills the job would send; it can move nobody's money and change nothing about the
  plan. The second subscriber's allowance to the purse lasts 175 days and then has to be given again, and a
  reset of testnet removes the plan. It is not a hosted biller for anyone's own plan.
- The shared demo accounts of the landing page (`apps/web/src/shared-demo.ts`) are for showing the contract at
  work when nothing new can be opened on testnet. The payer account belongs to no visitor: what a visitor pays
  into it stays there and funds later charges. The shop's key is public. With it anyone can charge that one
  subscription, inside its limit of 1 XLM a minute; they can also end the subscription or take the shop account
  over, which stops the shared run for everybody until `scripts/shared-demo.mjs` makes a new pair. The page
  then says that the subscription is no longer active; it does not show a charge that did not happen. Nobody's
  money but the demo's own is within reach of that key. Two visitors in the same minute see one charge between
  them, and the page says which of them it was. The run was measured at about 0.001 XLM per
  transaction on 22 December, when opening an account cost 60 XLM. Entries on Stellar are paid for a period:
  these are paid for 60 days from 22 December, and the first transaction after about 30 days pays the
  extension at that day's price.
- The subscribe button is a link to the subscribe page of the site its script is loaded from. A merchant who
  embeds it trusts that site to keep serving the same script, as with any script tag; a merchant who would rather not can write the same link by hand, which is all the
  button is. The button was driven in Chromium only.
- The attester and the audit read events from an RPC that keeps about seven days. An attester must not be offline
  longer than that, or it needs an archive source of events. The audit of older history has the same limit. A
  receipt for a deposit that should be among the events and is not is a problem. A receipt whose transaction
  names a deposit from before the first ledger the RPC has events of has no event to be set against; the
  audit then reads the transaction it names from Horizon, which keeps every transaction, and compares that: a
  transfer of that token, to the address of that id, of that amount. One that matches is listed as found in
  the archive, one that is something else is a problem, and one Horizon cannot show that way (it was not
  reachable, or the transfer was made from inside another contract's call) is listed as not compared. The same
  seven days bound the check of what is left to pay on an invoice: a payment to its `W...` address that has
  stayed uncredited for longer than the RPC keeps events is no longer seen as on its way. Attesters credit a
  payment within a few ledgers, so that takes attesters that were down for a week.
- The audit reads what the contract holds and what it owes in two requests, and sets them side by side only
  when both were answered from the same ledger; otherwise it reads both again. A withdrawal that lands between
  the two would otherwise make a solvent contract look short for one run. If the two cannot be read from one
  ledger after several tries, the audit says exactly that instead of reporting a shortfall.
- Amounts in the command line and the demo assume 7 decimals, which every Stellar asset has. The contract itself
  makes no assumption.
- Fee-on-transfer tokens work for direct deposits (the contract credits what it received) but an attested claim
  states the amount in the event, so the solvency cap, not the claim, is what protects the books there.

- The fee is taken when an invoice settles, when its escrow is swept, and on each subscription charge. A merchant who cancels an invoice and refunds
  the escrow to an address of their own pays none, and a fee smaller than one unit rounds down to zero. The fee is
  a default for cooperating merchants, not something the contract can force.
- An allowance lets the spender move the amount to any account, including their own, and withdraw it from there.
- An exact invoice returns extra money to the address the transfer came from. If the payer used an exchange or
  another custodian, that address is the custodian's, not the payer's, and getting it back from there is between
  them. For such payers a merchant should use an ordinary invoice and refund by hand.
- A subscription charges the payer's balance inside the contract. Berth itself cannot reach into a wallet, so a
  payer who wants to be charged keeps the account funded, or enrolls it with a purse, which moves each charge
  in from the wallet (its own limits are above).
- Periods are measured with the ledger's clock, which closes a ledger about every five seconds.
- The notifier delivers each notice at least once and gives up after thirty tries, about a day. A receiver must
  treat a repeated id as already handled. The id is `id` in the signed body; the `berth-delivery` header repeats it
  and is not covered by the signature, so a receiver checks that the two are equal.
- No request to the RPC waits longer than thirty seconds. A read is asked again. A write is one signed
  transaction, and once it is signed the SDK follows that transaction to its end: a read of its status that
  fails is made again and does not fail the call, so the caller is not led to make the call twice. A send
  that gets no answer may have arrived all the same, so the same signed transaction is handed over again,
  which cannot apply it twice, and then looked for by its hash. On testnet, calls and payments whose status
  reads failed, whose answer to the send was thrown away, or whose first send never arrived each ended as
  one transaction on the ledger with its result returned. A call ends with `OutcomeUnknownError`, which
  carries the hash to look up, only when the server answers nothing at all for thirty seconds after an
  unanswered send, or nothing can be read until two minutes after the transaction ran out; a payment then
  says that it may have gone through. A new transaction is made only when the first is known not to have
  been applied: the network did not take it (too busy, or it refused it), or it was taken into a
  queue and then pushed aside by another transaction of the same key. The second case is proven from the
  ledger: the key's sequence number has moved past the transaction's while no ledger holds the transaction.
  Measured on testnet with two programs using one key at the same moment, the one that lost used to wait five
  minutes for its transaction; now it is done in under half a minute. Two programs that make the very same call with one key
  at the same moment would build one and the same transaction, applied once and reported to both as theirs. So
  the SDK marks every call it signs with a random valid-from time in the past (the network takes no memo on a
  contract call), which makes them two transactions: five such pairs on testnet gave ten invoices. A plain
  payment (`berth pay`, the payment page) is not marked: two identical payments from one account in the same
  moment are one transaction and the money moves once. A key per program is still the better setup.
- Wallets on the payment page. The page builds the transaction and the wallet only signs it, so what a wallet
  can pay depends on what it can read. Tried on testnet between 19 and 21 December 2026:
  - Varial 5.54.0 (the browser extension) pays a `W...` address, tried on 21 December 2026: transaction
    `ab5b71b9572abbc4c5de99ceeb26c209f7bddff3a255e693903a0024d33060ee`. A request declined in the wallet, a
    wallet window closed without an answer, a reload while the payment was on its way and a wallet set to the
    public network were tried as well, and each ended as the page says it should. Since then the page also asks
    the wallet for its active account and network right before a signature and words a declined request
    itself. Those were tried with the extension on 22 December 2026: a declined request, another account made
    active in the wallet, the wallet set to the public network, and then the payment
    (`26080cf8a645a5250266119c542622b02d3229ae3c9a5f4512783549affa7d63`). One thing the extension does by
    itself: the page's sentence about a changed account appears only when the other account is also allowed
    for the site. When it is not, the extension tells the page nothing about it and offers the signature with
    the account that was connected, which is the right account. And one thing that is the wallet's and not the
    page's: the extension reads balances from its maker's service, and that day the service did not know an
    account for at least half an hour after the faucet had funded it, so the extension refused to sign for it
    ("insufficient funds for fee") while the ledger showed 10,000 XLM. An account the service knew signed at once.
  - Albedo 1.3.0 pays a `W...` address (`1b8d9a59e66cc6b41ee1085cf78dd84cb7512631ec753848196147a604d0aa68`) and
    a drop address, and collects (`fa60f4635d15b395d437282ef0a8953c6fb23972aaeba2535bda2f01c23ceafb`,
    `0a82745b94ac58dda8aa548d1ff98003f5181381d65020c2bf1dbc27f07d065f`). In its own preview it shows a `W...`
    address as "unsupported address"; it signs the transfer all the same.
  - xBull's web wallet 1.40.0 cannot read a `W...` address: its transaction decoder is older than Protocol 30
    and stops at the new address type. It pays a drop address, which is an ordinary contract address, and
    collects (`f6ea15e52f9025d481254932b69bc646139f70805b7dfc378ea2122444481c5c`,
    `692c4df87a2d17e252eb1262027cb32c8b5961ef839a06eaec0cca37b549e148`). The page moves xBull to the drop
    address by itself and says why. Tried again on 22 December 2026, with a request declined in xBull first
    (`1e8a29c0ebae46664d08143ea049e05f01d277d9d5b7eb8d4246a0b82cd24eb7`,
    `b279e023064a005985e0c8fa34d154c852d575ed2c34cd6e7ee9799d274e1a4c`). That is one more use of a drop address: it works with a wallet that has not
    caught up with muxed contract addresses.
  - Albedo and xBull sign in a window of their own, which a browser opens only straight after a click. So with
    them the payer collects a drop payment with a second click. A blocked window is reported as such, and so
    is a window closed without an answer; the buttons return in both cases. The xBull extension and other
    wallets were not tried.
- One invoice open in several places. The payment page locks its buttons while a payment of the invoice is on
  its way. Tabs of one browser take turns: the paying tab holds a lock of the browser for as long as the wallet
  takes to answer, and a second tab waits. What is due is read from the ledger again before anything is sent,
  after the wallet has signed too (`Berth.due` in the SDK). Money waiting at the invoice's drop address counts
  as paid, and so does a payment to its `W...` address that is on the ledger and not credited yet. Those are
  separate reads and the ledger moves between them, so the invoice is read first and last: the answer is used
  only when both reads agree and every read in between comes from a ledger no older than the first read and no
  newer than the last. A server that is behind the others is not believed, in either direction.
  Otherwise everything is read again, and if a read fails or the invoice keeps changing the page does not
  guess: it sends nothing and says so. Two different browsers or devices cannot warn each other before either
  payment is on the ledger. If both pay, the contract credits the invoice once and holds the second amount
  apart until the merchant returns it.
- A wallet has five minutes to answer a request from the page, and the page counts them down. The transaction
  itself stays valid thirty seconds longer, so an answer given in the last second can still be checked and
  taken into a ledger; an answer after the five minutes is not sent. When the five minutes are over the page
  stops waiting, closes the wallet's window if it has one, and gives the buttons back, so a wallet that never
  answers cannot hold the page. The same holds when a wallet is asked for its address: a window left open is
  closed after five minutes and the wallet buttons come back. A transaction with less than fifteen seconds left is never sent, on the first
  try or on a later one after the network said it was busy: measured on testnet, with ten seconds left it
  sometimes missed its last ledger. A payment is reported as not made only once that is known: the network
  refused it, a ledger has closed after its time ran out without it, or another transaction of the same account
  used its sequence number first. From the command line a transaction is valid for two minutes.
- This version must be deployed fresh. Stored accounts gained a field since earlier versions, so upgrading an
  older deployment in place is not supported.

- Billing. A subscription serves one purpose: a plan that the biller charges, or charges a merchant makes by
  hand or per call (as the paid-API example does). The biller charges the price of the plan a subscription
  fits; a merchant who also charges the same subscription by hand uses up the same limit, and the biller then
  charges only what is left of the price in that period.
- The biller charges one subscription after another with the merchant's key, so it gets through about twelve
  a minute. That is enough for plans billed by the day or the month; a merchant with more subscribers than one
  key can charge in a period spreads them over several merchant accounts, each with a biller of its own.
- A period that was not charged is not charged later. A subscriber who is short of money for a whole period
  has not paid for it and owes nothing for it; the biller reports it (`billing.past_due`, then
  `billing.lapsed`) and the merchant decides what that means for the service.
- "Lapsed" is counted on the clock of the machine the biller runs on, from the moment the biller first found
  the account short. Everything else in billing is read from the ledger. A biller that was not running does
  not know how long an account has been short and starts counting when it is started.
- Billing notices are delivered at least once, like every other notice. `billing.paid` carries the start of
  the period it is for, so a receiver that has seen that period ignores a repeat.
- New subscriptions are found from the contract's events and, when the events no longer reach back far
  enough, by reading every account once. On a deployment with very many accounts that pass takes one read per
  account.
- The subscribe page finds the accounts of a wallet by reading the contract's accounts from the newest back,
  four hundred at most, because the contract keeps no list by owner. The account page is opened by the
  account's own address and searches for nothing, so a wallet whose account is older than that on a busy
  deployment still reaches it there. A service with many customers would keep that list itself, from the
  `account_opened` events.
- The pay, subscribe and account pages ask a wallet to sign only what the site can vouch for. Before a wallet
  is offered, the contract's code on the ledger must have the same hash as the contract file the site was built
  with, and the token must be XLM or another Stellar asset. Then every transaction is held, right before the
  wallet is asked, to the code it can run: this site's Berth contract and drop contract, and nothing else. The
  address in a link can name any contract and any token, a wallet's signature covers whatever that code goes
  on to ask for, and an operator can upgrade a contract between two steps; the ledger runs no code a
  transaction does not name, so an upgrade after the check makes the transaction fail instead. The price is
  that a deployment built from changed code, or one that takes a custom token, is not served by this site's
  wallet buttons. Its pay page still shows what is due and the address to pay; its subscribe and account pages
  say why they ask no wallet. Such a deployment is used from the command line or from a site built from its
  own code.
- The subscribe page checks, before it builds the call and again after the wallet has signed, that the wallet
  is not already subscribed to the plan, and tabs of one browser take turns. Two different devices signing
  with the same wallet at the same moment build transactions with the same sequence number, of which the
  ledger takes one. A second subscription made later on purpose is a second subscription and is charged as
  one; the account page shows both and ends either.
- Wallets on the subscribe and account pages. The calls are ordinary contract calls with no `W...` address in
  them, so a wallet that signs contract calls can make them. Tried on testnet on 20 December 2026 with Albedo
  1.3.0: opening an account, a deposit, subscribing, ending the subscription and taking the money out, each
  shown by the wallet with the function it calls. Tried again on 21 December 2026 with Varial 5.54.0: an account, a deposit and the limit (`c8caa4e372d8e8df1a8ef6c9e6408454edf0beec99efd0f5f80f4ef1b6fabb9d`), ending the subscription, and taking the money out (`6980a55e27c7fbf159fd6b9f8734f51aaec739db4a6988d971c8d24485aeef3f`). Tried on 22 December 2026 with xBull's web wallet 1.40.0: an account, a deposit, the limit, and ending the subscription from the account page; taking money out was not tried with it.
- Cost. Creating something costs far more than using it, because the network charges rent for every new
  entry and the contract pays for 30 to 60 days of it at once: on testnet on 21 December 2026, about 0.18 XLM to
  open an account, 0.35 to create an invoice and 0.44 to sign a subscription limit, against about 0.001 for a
  charge or a withdrawal ([COSTS.md](COSTS.md) has the table, written from the reference deployment's own transactions).
  An invoice that lives for an hour pays for the same weeks of storage as one that is kept. A shorter first
  lifetime for invoices would make them cheaper and is not done: an entry that outlives its paid time is
  archived, and the audit and the receipts read invoices long after they are paid. Mainnet's rates are its
  own; what the run on mainnet paid is in [DEPLOYMENTS.md](DEPLOYMENTS.md#on-mainnet). The price of storage itself moves: the network raises it steeply once it
  holds more contract data than its target. Testnet passed its target of 7 GB on 22 December 2026, and the
  same account opening then cost 5.48 XLM where it had cost 0.18 the evening before, and rose through that day
  to 25, 49 and 60 XLM, the figures other paragraphs here give for midday and later; the fees in COSTS.md are
  from before that. A merchant who opens accounts for customers carries that risk on any network, and the
  contract does nothing to soften it: it always pays for the full 30 to 60 days at once.
- The guardian key. It guards two things: replacing the code, and replacing or removing itself. Pausing,
  settings, the attester list, rejecting a claim and handing the role over stay with the admin key alone, so a
  thief with the admin key can still pause the contract or name its own attesters until the guardian has put a
  new admin in; what it cannot do is change the code. The guardian key alone can take the admin role after its
  delay, and the admin key cannot stop that by itself: ending a recovery takes both keys (replacing the guardian
  key ends it). An owner who has lost the admin key and whose guardian key is stolen has lost the contract. A delay
  of zero makes the guardian key alone as strong as the admin key (the reference deployment in the README was made by the demo, which sets a delay of 2 ledgers so that its recovery can be watched; that is a demo's setting, not one to copy); the command line sets a day unless told
  otherwise. A
  guardian key that is lost cannot be replaced, and the code then stays as it is for good, which is the point of
  the key and also its price; keep a copy. The contract keeps the hash of the key, so `set_guardian` cannot check
  that the hash names a key anybody holds: the command line and the SDK work the hash out from the key, a caller
  who passes a hash by hand can lock the code with a typing mistake. A signature that does not verify stops the
  transaction inside the ledger's own check, which reports a host error and not one of the contract's numbers;
  the SDK says so in words. ML-DSA-65 is a standard (FIPS 204) and is believed to resist quantum computers; that
  is the state of knowledge, not a proof. The admin's own signature is still an ordinary one, so the guardian
  protects the code and the admin role against a broken admin key, not the admin's day-to-day powers.
- The payment on the landing page uses the reference deployment, which is open to everyone on testnet: each
  visitor's browser makes a key, asks the public faucet to fund it and opens an account there. It shows the
  contract working; it is not a service, and a testnet reset or a faucet that is down stops it.
- The demo shop page (`#/shop`) is a demonstration of the checkout, not a shop: the merchant's test key is in
  the visitor's browser, which is what lets a static page create invoices. `examples/shop` is the same flow
  with the key on a server, where it belongs.
