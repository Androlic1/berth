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
  /** What the five signatures of one run paid the network when the plan was first run, in stroops. */
  fees?: { open: bigint; deposit: bigint; subscribe: bigint; bill: bigint; cancel: bigint };
}

export const MAINNET_PLAN: MainnetPlan | undefined = undefined;
