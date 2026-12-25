import { MAINNET, TESTNET, type Network } from '@berth/sdk';
import { MAINNET_PLAN, type MainnetPlan } from './mainnet-plan';
import { PLAN_CODE } from './plan-code';
import { PURSE_CODE, REFERENCE_CONTRACT, REFERENCE_PURSE } from './reference';
import { STORY } from './story';

/**
 * A network and the contracts on it that "My subscriptions" reads: the test
 * network with the reference deployment, where the browser may make keys of
 * its own, or mainnet, where money is real and only a wallet the visitor
 * connected ever signs.
 */
export interface Place {
  id: 'testnet' | 'mainnet';
  network: Network;
  /** True where the money is real. No key made or kept by this site signs there. */
  real: boolean;
  /** True for the test network standing in for mainnet in a test build. */
  rehearsal?: boolean;
  contract: string;
  /** The SHA-256 of the plan code a merchant account must be owned by to count as bound by a plan. */
  planCode: string;
  purse?: { address: string; code: string };
  /** The standing demo plan a visitor can subscribe to from the page. */
  plan?: { plan: string; account: bigint; price: bigint; periodSeconds: number };
  /** What one run's signatures paid the network when it was last measured, in stroops. */
  fees?: MainnetPlan['fees'];
}

export const TESTNET_PLACE: Place = {
  id: 'testnet',
  network: TESTNET,
  real: false,
  contract: REFERENCE_CONTRACT,
  planCode: PLAN_CODE,
  purse: { address: REFERENCE_PURSE, code: PURSE_CODE },
  plan:
    STORY.contract === REFERENCE_CONTRACT
      ? { plan: STORY.plan, account: STORY.account, price: STORY.price, periodSeconds: STORY.periodSeconds }
      : undefined,
};

/** The place a recorded mainnet plan makes. The code hashes are those of this repository, on any network. */
export function mainnetPlace(recorded: MainnetPlan | undefined): Place | undefined {
  if (!recorded) return undefined;
  return {
    id: 'mainnet',
    network: MAINNET,
    real: true,
    contract: recorded.contract,
    planCode: PLAN_CODE,
    purse: recorded.purse ? { address: recorded.purse, code: PURSE_CODE } : undefined,
    plan: {
      plan: recorded.plan,
      account: recorded.account,
      price: recorded.price,
      periodSeconds: recorded.periodSeconds,
    },
    fees: recorded.fees,
  };
}

/** Mainnet, once a plan is recorded there; undefined until then, and the site offers nothing on mainnet. */
export const MAINNET_PLACE: Place | undefined = mainnetPlace(MAINNET_PLAN);

/**
 * A stand-in for mainnet on the test network, for the browser test of the
 * mainnet page: a build made with VITE_BERTH_REHEARSAL (the plan as JSON)
 * runs that page against a plan on testnet, with no real money, and says so
 * on the page. The site that is published is built without it.
 */
export function rehearsalPlace(json: string | undefined): Place | undefined {
  if (!json) return undefined;
  const given = JSON.parse(json) as { plan: string; account: string; price: string; periodSeconds: number };
  return {
    ...TESTNET_PLACE,
    id: 'mainnet',
    rehearsal: true,
    purse: undefined,
    plan: {
      plan: given.plan,
      account: BigInt(given.account),
      price: BigInt(given.price),
      periodSeconds: given.periodSeconds,
    },
  };
}
const REHEARSAL = rehearsalPlace(
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_BERTH_REHEARSAL,
);

/** What the page "#/mainnet" runs against: mainnet once a plan is recorded there, and nothing before. */
export const OFFERED_PLACE: Place | undefined = REHEARSAL ?? MAINNET_PLACE;

/** Thrown when a key made or kept by this site is about to sign for a network where money is real. */
export class LocalKeyRefused extends Error {
  constructor(network: Network) {
    super(
      `A key made by this site was about to sign on ${network.name}, where money is real. Only a wallet you connect signs there. Nothing was signed and nothing was sent`,
    );
    this.name = 'LocalKeyRefused';
  }
}

/** True for the public test network and nothing else: a local server, a future network or mainnet are not it. */
export function isTestNetwork(network: Network): boolean {
  return network.networkPassphrase === TESTNET.networkPassphrase;
}

/**
 * Every place where this site signs with a key of its own (the browser's
 * test wallet, the sandbox's keys, a test key standing in for a wallet)
 * calls this first. It throws anywhere but on the test network, so such a
 * key cannot sign a mainnet transaction whatever page asked for it.
 */
export function localKeyMaySign(network: Network): void {
  if (!isTestNetwork(network)) throw new LocalKeyRefused(network);
}

/** What signs on a page: a wallet the visitor connected, or a key this site holds (`local`). */
interface Signing {
  name: string;
  /** True for a key this site made or keeps; false for a wallet the visitor connected. */
  local: boolean;
}

/**
 * Whether `signer` may sign in `place`. Where money is real only a wallet
 * that shows each call to its owner may; anything else is refused with
 * `LocalKeyRefused` before a transaction is built.
 */
export function signerMaySign(place: Pick<Place, 'network' | 'real'>, signer: Signing): void {
  if ((place.real || !isTestNetwork(place.network)) && signer.local) throw new LocalKeyRefused(place.network);
}

/**
 * The most one signature may pay the network where money is real: 1 XLM.
 * A call of the demo costs a fraction of that. A fee above it means the
 * call would also pay to keep a contract's code on the ledger, which can
 * come to several XLM and is not for a visitor to pay.
 */
export const REAL_MOST_FEE = 10_000_000n;

/** Why a wallet is not asked to sign a transaction with this fee on this network; undefined when it may be. */
export function feeRefusal(network: Network, fee: bigint | undefined): string | undefined {
  if (isTestNetwork(network)) return undefined;
  if (fee === undefined) {
    return 'The fee of this call could not be read, so no wallet was asked. Nothing was signed and nothing was sent';
  }
  if (fee <= REAL_MOST_FEE) return undefined;
  const xlm = (Number(fee) / 1e7).toFixed(2);
  return `The network asks up to ${xlm} XLM for this call, more than the 1 XLM this page lets one signature cost on ${network.name}. No wallet was asked and nothing was sent`;
}
