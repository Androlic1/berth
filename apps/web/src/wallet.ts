import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from '@stellar/varial-sdk';
import albedo from '@albedo-link/intent';
import { xBullWalletConnect } from '@creit.tech/xbull-wallet-connect';
import {
  buildCall,
  buildCollect,
  buildFixedPlanDeploy,
  buildPayment,
  buildPurseCall,
  feeOf,
  submitSigned,
  type FixedPlanMaking,
  type Network,
  type PurseCall,
  type WalletCall,
} from '@berth/sdk';
import { feeRefusal } from './places';
import { PLAN_CODE } from './plan-code';
import { PURSE_CODE } from './reference';
import { builtOnKnownCode, heldToKnownCode, knownCode } from './trust';

/**
 * A wallet the payment page can ask to sign. The page builds the transaction
 * and the wallet shows and signs it; no key ever comes here.
 */
export interface Wallet {
  id: WalletId;
  name: string;
  /**
   * An extension answers inside the browser. A web wallet opens in a window
   * of its own, which a browser only allows straight after a click.
   */
  kind: 'extension' | 'web';
  /** One line for the list: what the payer needs to have. */
  needs: string;
  /** Where to get it. */
  url: string;
  /**
   * Whether it can sign a transfer to a `W...` address. A wallet whose
   * transaction decoder is older than Protocol 30 cannot read one; it can
   * still pay a drop address, which is an ordinary contract address.
   */
  muxed: boolean;
  /** True when this browser can use the wallet now. */
  available(): Promise<boolean>;
  /**
   * Asks for the address that will pay. Checks the network where the wallet
   * tells it. When `giveUp` fires the page no longer waits, as with `sign`.
   */
  connect(network: Network, giveUp?: AbortSignal): Promise<string>;
  /**
   * Asks for a signature and returns the signed transaction. When `giveUp`
   * fires the page no longer waits: a wallet with a window of its own closes it.
   */
  sign(network: Network, address: string, xdr: string, giveUp?: AbortSignal): Promise<string>;
}

export type WalletId = 'varial' | 'xbull' | 'albedo';

/** Wallets answer a refusal in their own shapes; this finds the sentence in any of them. */
function reason(error: unknown, fallback: string): Error {
  // What xBull's code says when its window goes away without an answer.
  if (/no elements in sequence/i.test(String((error as { message?: unknown } | null)?.message ?? error))) {
    return new Error(
      `${closedText('xBull')} If xBull asked you to set up a wallet first, do that at wallet.xbull.app.`,
    );
  }
  if (error instanceof Error && error.message) return error;
  if (typeof error === 'string' && error) return new Error(error);
  const message = (error as { message?: unknown; error?: { message?: unknown } } | null | undefined) ?? {};
  const text = typeof message.message === 'string' ? message.message : message.error?.message;
  return new Error(typeof text === 'string' && text ? text : fallback);
}

/**
 * Runs a step of a web wallet, which opens a window of its own. A browser
 * that blocks that window tells the wallet's code nothing, and the page would
 * wait for an answer that cannot come; this notices the refusal and says so.
 */
async function inItsWindow<T>(name: string, work: () => Promise<T>, giveUp?: AbortSignal): Promise<T> {
  const open = window.open;
  let fail: (error: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => (fail = reject));
  // When the wallet answers first, nobody waits for this one any more.
  failed.catch(() => {});
  let opened: Window | null = null;
  window.open = function (this: Window, ...args: Parameters<typeof window.open>) {
    opened = open.apply(this, args);
    if (!opened) {
      fail(
        new Error(
          `The browser blocked ${name}'s window. Allow pop-ups for this page and press the button again.`,
        ),
      );
    }
    return opened;
  };
  // A window closed without an answer tells the wallet's code nothing either.
  // A wallet that did answer closes its window too, a moment after: so the
  // close is believed only when no answer follows it.
  const watch = setInterval(() => {
    if (!opened?.closed) return;
    clearInterval(watch);
    setTimeout(() => fail(new Error(closedText(name))), 1500);
  }, 300);
  // The page stopped waiting: the window goes, so it cannot be answered by
  // mistake later, and whatever the wallet's code still says is not heard.
  const stop = () => {
    try {
      opened?.close();
    } catch {
      // A window that cannot be closed from here is left to the person.
    }
    fail(giveUp?.reason instanceof Error ? giveUp.reason : new Error(`${name} did not answer in time.`));
  };
  giveUp?.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([work(), failed]);
  } finally {
    window.open = open;
    clearInterval(watch);
    giveUp?.removeEventListener('abort', stop);
  }
}

/** What `work` gives, or nothing when it takes longer than `ms`. */
function soon<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([work, new Promise<undefined>((done) => setTimeout(() => done(undefined), ms))]);
}

const closedText = (name: string) =>
  `${name}'s window was closed before it answered, so nothing was done. Press the button again to retry.`;

const varial: Wallet = {
  id: 'varial',
  name: 'Varial',
  kind: 'extension',
  needs: 'browser extension',
  url: 'https://varialwallet.com/',
  muxed: true,
  async available() {
    try {
      return (await isConnected()).isConnected === true;
    } catch {
      return false;
    }
  },
  async connect(network) {
    const access = await requestAccess();
    if (access.error || !access.address) {
      throw new Error(access.error?.message ?? 'Varial did not share an address.');
    }
    const details = await getNetworkDetails();
    if (details.error) throw new Error(details.error.message);
    if (details.networkPassphrase !== network.networkPassphrase) {
      throw new Error(`Varial is on ${details.network}. Switch it to ${network.name} and try again.`);
    }
    return access.address;
  },
  async sign(network, address, xdr) {
    // The wallet may have been switched to another account or network since it was connected.
    // It is asked again, briefly: an extension that does not answer this is simply asked to sign.
    const now = await soon(
      Promise.all([getAddress(), getNetworkDetails()]).catch(() => undefined),
      3_000,
    );
    if (now) {
      const [active, details] = now;
      if (
        !details.error &&
        details.networkPassphrase &&
        details.networkPassphrase !== network.networkPassphrase
      ) {
        throw new Error(`Varial is on ${details.network}. Switch it to ${network.name} and try again.`);
      }
      if (!active.error && active.address && active.address !== address) {
        throw new Error(
          `Varial's active account is now ${active.address.slice(0, 5)}…${active.address.slice(-4)}, not the one connected here. Switch back in the wallet, or connect again to use the other account.`,
        );
      }
    }
    const signed = await signTransaction(xdr, { networkPassphrase: network.networkPassphrase, address });
    if (signed.error || !signed.signedTxXdr) {
      const said = signed.error?.message ?? '';
      if (/reject|declin|denied|cancel/i.test(said)) {
        throw new Error(
          'You declined the request in Varial, so nothing was signed or sent. Press the button to try again.',
        );
      }
      throw new Error(said || 'Varial did not sign the transaction.');
    }
    return signed.signedTxXdr;
  },
};

const xbull: Wallet = {
  id: 'xbull',
  name: 'xBull',
  kind: 'web',
  needs: 'extension or web wallet, opens in a window',
  url: 'https://wallet.xbull.app/',
  muxed: false,
  available: () => Promise.resolve(true),
  async connect(_network, giveUp) {
    const bridge = new xBullWalletConnect();
    try {
      return await inItsWindow('xBull', () => bridge.connect(), giveUp);
    } catch (error) {
      throw reason(error, 'xBull did not share an address.');
    } finally {
      bridge.closeConnections();
    }
  },
  async sign(network, address, xdr, giveUp) {
    const bridge = new xBullWalletConnect();
    try {
      return await inItsWindow(
        'xBull',
        () => bridge.sign({ xdr, publicKey: address, network: network.networkPassphrase }),
        giveUp,
      );
    } catch (error) {
      const why = reason(error, 'xBull did not sign the transaction.');
      if (/reject|declin|denied|cancel/i.test(why.message)) {
        throw new Error(
          'You declined the request in xBull, so nothing was signed or sent. Press the button to try again.',
        );
      }
      throw why;
    } finally {
      bridge.closeConnections();
    }
  },
};

const albedoWallet: Wallet = {
  id: 'albedo',
  name: 'Albedo',
  kind: 'web',
  needs: 'nothing to install, opens in a window',
  url: 'https://albedo.link/',
  muxed: true,
  available: () => Promise.resolve(true),
  async connect(_network, giveUp) {
    try {
      return (await inItsWindow('Albedo', () => albedo.publicKey({}), giveUp)).pubkey;
    } catch (error) {
      throw reason(error, 'Albedo did not share an address.');
    }
  },
  async sign(network, address, xdr, giveUp) {
    try {
      const signed = await inItsWindow(
        'Albedo',
        () =>
          albedo.tx({
            xdr,
            pubkey: address,
            network: network.name === 'mainnet' ? 'public' : 'testnet',
            submit: false,
          }),
        giveUp,
      );
      return signed.signed_envelope_xdr;
    } catch (error) {
      throw reason(error, 'Albedo did not sign the transaction.');
    }
  },
};

/** In the order the page offers them. */
export const WALLETS: readonly Wallet[] = [varial, xbull, albedoWallet];

/** The wallets this browser can use now. */
export async function usableWallets(): Promise<Wallet[]> {
  const found = await Promise.all(WALLETS.map((wallet) => wallet.available().catch(() => false)));
  return WALLETS.filter((_, index) => found[index]);
}

/** A wallet and the address it agreed to pay from. */
export interface Connected {
  wallet: Wallet;
  address: string;
}

/**
 * Asks a wallet for the address that will pay, for as long as a wallet is
 * given to answer anything. After that the page stops waiting and the
 * buttons come back, as with a request to sign.
 */
export async function connectWallet(wallet: Wallet, network: Network): Promise<Connected> {
  const address = await inTime(
    `${wallet.name} did not answer in five minutes, so the page stopped waiting. Nothing was asked of your money. Press the button again to connect.`,
    (giveUp) => wallet.connect(network, giveUp),
  );
  if (!/^G[A-Z2-7]{55}$/.test(address)) throw new Error(`${wallet.name} did not share a Stellar address.`);
  return { wallet, address };
}

/**
 * Seconds a wallet has to answer a request to sign: time to unlock a
 * device and read what is asked, and no longer, so an answer forgotten for
 * an hour cannot pay. The page counts these down.
 */
export const ANSWER_TIME = 300;

/**
 * Seconds the transaction stays valid beyond that. An answer given in the
 * last second of its time still has to be checked against the ledger and
 * taken into a ledger before the transaction runs out, so the transaction
 * outlives the time the wallet is given by this much.
 */
const SEND_RESERVE = 30;

/**
 * Waits for a wallet for `ANSWER_TIME` and no longer. When the time is up
 * the wallet is told through the signal, so it can close its window, and
 * the wait ends with `expired`: a wallet that never answers cannot hold the
 * page. Whatever the wallet says after that is not heard.
 */
async function inTime<T>(expired: string, ask: (giveUp: AbortSignal) => Promise<T>): Promise<T> {
  const giveUp = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(expired);
      giveUp.abort(error);
      reject(error);
    }, ANSWER_TIME * 1000);
  });
  const answer = ask(giveUp.signal);
  // After the time is up nobody waits for this one any more.
  answer.catch(() => {});
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

// What the transaction a wallet is being asked to sign right now pays the
// network at most, in stroops. The page shows it while it waits: the
// network's price for storage moves, and the same call can cost many times
// what it cost a day earlier.
let askedFee: bigint | undefined;
const feeListeners = new Set<() => void>();
function tellFee(fee: bigint | undefined): void {
  askedFee = fee;
  for (const listener of feeListeners) listener();
}
/** The network fee of the request a wallet is being asked to sign, while one is. */
export const feeBeingAsked = (): bigint | undefined => askedFee;
export function onFeeBeingAsked(listener: () => void): () => void {
  feeListeners.add(listener);
  return () => feeListeners.delete(listener);
}

/**
 * Asks the wallet to sign and waits for as long as the page gave it. When
 * the time is up the page stops waiting, so the buttons come back and a new
 * request can be started. An answer that still comes after the time is
 * refused: a signed transfer that is not sent moves nothing.
 */
async function signInTime(from: Connected, network: Network, xdr: string): Promise<string> {
  const asked = Date.now();
  const name = from.wallet.name;
  let fee: bigint | undefined;
  try {
    fee = feeOf(xdr, network);
  } catch {
    // Shown for information only on the test network; the wallet shows the fee as well.
  }
  // Where money is real a call that costs more than this page lets one cost is not put to the wallet.
  const tooDear = feeRefusal(network, fee);
  if (tooDear) throw new Error(tooDear);
  tellFee(fee);
  let signed: string;
  try {
    signed = await inTime(
      `${name} did not answer in the five minutes the request was good for, so nothing was sent and nothing was paid. Press the button again to start a new request.`,
      (giveUp) => from.wallet.sign(network, from.address, xdr, giveUp),
    );
  } finally {
    tellFee(undefined);
  }
  // A browser slows the timers of a page it does not show, so the clock is read as well.
  if (Date.now() - asked > ANSWER_TIME * 1000) {
    throw new Error(
      `${name} answered after the request had expired, so nothing was sent and nothing was paid. Press the button again to start a new request.`,
    );
  }
  return signed;
}

/**
 * Pays `amount` of `token` to a deposit address from a connected wallet.
 * The wallet shows the transfer and signs it. Returns the transaction hash.
 */
export async function payWithWallet(
  from: Connected,
  /** `contractId` is the Berth contract the address belongs to. */
  options: { network: Network; contractId: string; token: string; to: string; amount: bigint },
  /** Called after the wallet signed and before the payment is sent; throws to call it off. */
  beforeSending?: () => Promise<void>,
  /** Called right before the signed payment is handed to the network. */
  sending?: () => void,
  /** Called once the wallet has answered with its signature. */
  answered?: () => void,
): Promise<string> {
  const validFor = ANSWER_TIME + SEND_RESERVE;
  const xdr = await builtOnKnownCode(options.contractId, () =>
    buildPayment({ ...options, from: from.address, validFor }),
  );
  // A token that is a contract of its own would run its code under the signature.
  await heldToKnownCode(xdr, options.contractId);
  const signed = await signInTime(from, options.network, xdr);
  answered?.();
  // A wallet can take minutes to answer, and the invoice may have been paid
  // some other way by then. A signed transfer that is not sent moves nothing.
  await beforeSending?.();
  sending?.();
  return submitSigned(options.network, signed);
}

/**
 * Collects what waits at the drop address of `id`, with a connected wallet
 * paying for the transaction. Returns the transaction hash.
 */
export async function collectWithWallet(
  from: Connected,
  options: { network: Network; contractId: string; id: bigint; token: string },
  /** Called once the wallet has answered with its signature. */
  answered?: () => void,
): Promise<string> {
  const validFor = ANSWER_TIME + SEND_RESERVE;
  const xdr = await builtOnKnownCode(options.contractId, () =>
    buildCollect({ ...options, from: from.address, validFor }),
  );
  await heldToKnownCode(xdr, options.contractId);
  const signed = await signInTime(from, options.network, xdr);
  answered?.();
  return submitSigned(options.network, signed);
}

/**
 * Makes one call of the contract as the owner of an account, signed by a
 * connected wallet: opening an account, putting money in it, agreeing to a
 * subscription, ending one, taking money out. Returns the transaction hash
 * once the ledger has applied it.
 */
export async function callWithWallet(
  from: Connected,
  options: { network: Network; contractId: string },
  call: WalletCall,
  /** Called after the wallet signed and before the call is sent; throws to call it off. */
  beforeSending?: () => Promise<void>,
  /** Called once the wallet has answered with its signature. */
  answered?: () => void,
): Promise<string> {
  const validFor = ANSWER_TIME + SEND_RESERVE;
  const xdr = await builtOnKnownCode(
    options.contractId,
    () => buildCall({ ...options, from: from.address, validFor }, call),
    options.network,
  );
  // The contract is named by a link and can be upgraded by its operator at
  // any moment; what is signed is held to the code this site knows.
  await heldToKnownCode(xdr, options.contractId);
  const signed = await signInTime(from, options.network, xdr);
  answered?.();
  // A wallet can take minutes to answer; what the call was for may have
  // been done some other way by then. A signed call that is not sent does nothing.
  await beforeSending?.();
  return submitSigned(options.network, signed);
}

/**
 * Makes a plan, signed by a connected wallet: the merchant binds itself
 * with its own wallet and needs no key on a server. The transaction is held
 * to the Berth and plan code this site knows, like every other one a wallet
 * is asked for. Returns the plan's address and the transaction hash once the
 * ledger has applied it.
 */
export async function makePlanWithWallet(
  from: Connected,
  options: { network: Network; contractId: string },
  terms: Omit<FixedPlanMaking, 'berth' | 'merchant'>,
  /** Called once the wallet has answered with its signature. */
  answered?: () => void,
): Promise<{ plan: string; hash: string }> {
  const validFor = ANSWER_TIME + SEND_RESERVE;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const { xdr, plan } = await builtOnKnownCode(
    options.contractId,
    () =>
      buildFixedPlanDeploy(
        { network: options.network, from: from.address, wasmHash: PLAN_CODE, salt, validFor },
        { ...terms, berth: options.contractId, merchant: from.address },
      ),
    options.network,
  );
  await heldToKnownCode(xdr, options.contractId);
  const signed = await signInTime(from, options.network, xdr);
  answered?.();
  return { plan, hash: await submitSigned(options.network, signed) };
}

/**
 * Makes one call of the purse, signed by a connected wallet: as the wallet
 * it pays from, a budget across all its subscriptions, stopping and
 * resuming them; as anyone, a plan's bill paid from the subscriber's
 * wallet. The transaction is held to the purse code this site was built
 * with, and a bill or an enrolment to the plan and Berth code as well;
 * anything else is not signed for.
 */
export async function purseCallWithWallet(
  from: Connected,
  network: Network,
  call: PurseCall,
  /** Called once the wallet has answered with its signature. */
  answered?: () => void,
): Promise<string> {
  const validFor = ANSWER_TIME + SEND_RESERVE;
  // A bill runs the purse, the plan it bills through and Berth, and enrolling asks Berth who owns the
  // account; every other call runs the purse alone.
  const onlyCode =
    call.call === 'purse_bill' || call.call === 'purse_enroll'
      ? [PURSE_CODE, ...(await knownCode())]
      : [PURSE_CODE];
  const xdr = await buildPurseCall({ network, from: from.address, validFor, onlyCode }, call);
  const signed = await signInTime(from, network, xdr);
  answered?.();
  return submitSigned(network, signed);
}
