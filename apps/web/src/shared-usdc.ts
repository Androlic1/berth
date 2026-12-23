/**
 * A standing subscription in Circle's test USDC on the reference deployment
 * that every visitor of the landing page may charge: account 246 holds
 * USDC in the contract and has agreed that the demo shop takes at most
 * 0.05 USDC a minute. A press charges 0.01 USDC under it and is refused
 * above the limit, so a visitor needs no USDC.
 *
 * The shop's key is public on purpose. It is a testnet key that owns
 * nothing but the demo shop's account. With it anyone can charge inside the
 * limit, which is what the page does; they can also end the subscription,
 * and then scripts/shared-usdc.mjs makes a new one. That script writes this file.
 */
export const SHARED_USDC = {
  contract: 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
  token: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  payer: 246n,
  shop: 247n,
  subscription: 2,
  shopSecret: 'SB7ZKHHPGJVXK653NSNWK2KJ4UXW37IZOQQ5OVGR3GJC2TBWVBYKT6N7',
};
