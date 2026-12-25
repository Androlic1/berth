/**
 * The standing plan the first card of the landing page subscribes to, on
 * the reference deployment: 2 XLM every ten minutes, written in a plan
 * contract that owns its merchant account. A press subscribes with the test
 * key of this browser, is billed, and cancels; the plan returns the part of
 * the ten minutes that was not used.
 *
 * The key of the plan's merchant was used to make it and for nothing since,
 * and it is not published: nobody can change the price, close the plan or
 * take its income out. It is made by scripts/story.mjs, which writes this
 * file.
 */
export const STORY = {
  contract: 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
  plan: 'CDCVADNYKHBQ7GWMAMMQOKAKRQ5O3VCFO5BVO4AINPJNC22TOZXHKFWI',
  account: 447n,
  price: 20000000n,
  periodSeconds: 600,
};
