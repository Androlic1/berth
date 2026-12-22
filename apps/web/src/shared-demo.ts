/**
 * Accounts on the reference deployment that every visitor of the landing
 * page may use, for when testnet prices the opening of new entries out of
 * reach: a payer account, a shop account, and a standing subscription from
 * the first to the second, at most 1 XLM a minute. Paying into an account
 * that exists and charging a subscription that exists create no entry, so
 * they cost the network's floor whatever storage costs.
 *
 * The shop's key is public on purpose. It is a testnet key that owns
 * nothing but that demo account. With it anyone can charge the demo
 * subscription inside its limit, which is what the page does; they can
 * also end it, and then scripts/shared-demo.mjs makes a new pair. It is made
 * by scripts/shared-demo.mjs, which writes this file.
 */
export const SHARED_DEMO = {
  contract: 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
  payer: 157n,
  shop: 158n,
  subscription: 1,
  shopSecret: 'SBLAQAX5GRE7OMAPE4NIETYPGOBNOPWBZKU2GLF5N5AN5VEAZSV57HK7',
};
