/**
 * The standing plan on mainnet that the page "My subscriptions, on mainnet"
 * subscribes to with the visitor's own wallet, once there is one. It is
 * made by `node scripts/mainnet-plan.mjs --send`, which writes this file;
 * until then nothing is recorded here and the site offers nothing on
 * mainnet.
 */
export interface MainnetPlan {
  /** The Berth contract on mainnet. */
  contract: string;
  /** The plan contract, and the merchant account in Berth that it owns. */
  plan: string;
  account: bigint;
  /** The price in stroops and the period in seconds, as written in the plan. */
  price: bigint;
  periodSeconds: number;
  /** The purse made for that contract, when one was made. */
  purse?: string;
  /**
   * What the signatures of one run paid the network when the plan was first run, in stroops. A step done
   * before that run, such as opening the account, has no fee recorded here.
   */
  fees?: { open?: bigint; deposit: bigint; subscribe: bigint; bill: bigint; cancel: bigint };
}

export const MAINNET_PLAN: MainnetPlan | undefined = {
  contract: 'CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P',
  plan: 'CBKGRCZEA6ZHZCD5FNELAOIG4DOZ4KK7TBKBJR4H7IG2QMJVBNQJRCB5',
  account: 3n,
  price: 1000000n,
  periodSeconds: 2592000,
  fees: { deposit: 273202n, subscribe: 1163374n, bill: 940342n, cancel: 19073n },
};
