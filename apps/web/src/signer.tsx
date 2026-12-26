import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { TransactionBuilder } from '@stellar/stellar-sdk';
import {
  buildCall,
  submitSigned,
  type FixedPlanMaking,
  type Network,
  type PurseCall,
  type WalletCall,
} from '@berth/sdk';
import { isTestNetwork, localKeyMaySign } from './places';
import { NETWORK, Sandbox } from './sandbox';
import { UNUSUAL_FEE, feeText } from './fees';
import { explain } from './ui';
import {
  ANSWER_TIME,
  WALLETS,
  callWithWallet,
  connectWallet,
  makePlanWithWallet,
  feeBeingAsked,
  onFeeBeingAsked,
  purseCallWithWallet,
  usableWallets,
  type Wallet,
} from './wallet';

/**
 * Whoever signs for the owner of an account on a public page: a wallet the
 * person connected, or the customer key of the sandbox made in this
 * browser. Both make the same calls, built the same way.
 */
export interface Signer {
  /** What the page calls it, e.g. `Varial`. */
  name: string;
  address: string;
  /** True for a wallet, which shows each call to a person and waits for an answer. */
  asks: boolean;
  /**
   * Makes one call and returns its transaction hash once the ledger has
   * applied it. `beforeSending` runs after the signature and before
   * anything is sent, and throws to call it off. `answered` is called
   * once the signature is there, which for a wallet can be minutes after
   * it was asked.
   */
  send(call: WalletCall, beforeSending?: () => Promise<void>, answered?: () => void): Promise<string>;
  /** The same for a call of the purse the wallet pays through, where the signer can make one. */
  sendPurse?(call: PurseCall, answered?: () => void): Promise<string>;
  /**
   * Makes a plan whose merchant is the signing address, where the signer can: one transaction that creates
   * the plan contract, which opens its merchant account in the page's Berth contract.
   */
  makePlan?(
    terms: Omit<FixedPlanMaking, 'berth' | 'merchant'>,
    answered?: () => void,
  ): Promise<{ plan: string; hash: string }>;
}

/** The sandbox made in this browser, when the page is about its contract. */
export function ownSandbox(contractId: string): Sandbox | null {
  const own = Sandbox.load();
  return own && own.contractId === contractId ? own : null;
}

function walletSigner(wallet: Wallet, address: string, contractId: string, network: Network): Signer {
  return {
    name: wallet.name,
    address,
    asks: true,
    send: (call, beforeSending, answered) =>
      callWithWallet({ wallet, address }, { network, contractId }, call, beforeSending, answered),
    sendPurse: (call, answered) => purseCallWithWallet({ wallet, address }, network, call, answered),
    makePlan: (terms, answered) =>
      makePlanWithWallet({ wallet, address }, { network, contractId }, terms, answered),
  };
}

function sandboxSigner(sandbox: Sandbox): Signer {
  // A key made by this site signs on the test network and nowhere else.
  localKeyMaySign(NETWORK);
  const key = sandbox.keys.customer;
  return {
    name: 'the sandbox customer wallet',
    address: key.publicKey(),
    asks: false,
    // One transaction of a key at a time, like everything else the sandbox sends.
    send: (call, beforeSending, answered) =>
      sandbox.queue('customer', async () => {
        const built = await buildCall(
          { network: NETWORK, contractId: sandbox.contractId, from: key.publicKey() },
          call,
        );
        const tx = TransactionBuilder.fromXDR(built, NETWORK.networkPassphrase);
        tx.sign(key);
        answered?.();
        await beforeSending?.();
        return submitSigned(NETWORK, tx.toXDR());
      }),
  };
}

/**
 * The choice of who signs: the wallets this browser can use and, on a page
 * about the sandbox's own contract, the sandbox's customer key. Shows the
 * connected address once there is one.
 */
export function SignerPick(props: {
  contractId: string;
  signer: Signer | null;
  onChange: (signer: Signer | null) => void;
  /** True while something is being signed or sent; nothing can be changed then. */
  locked: boolean;
  /** The network the wallet signs for; the test network unless given. Only there is the sandbox's key offered. */
  network?: Network;
}) {
  const network = props.network ?? NETWORK;
  // Web wallets need nothing installed, so they are there from the start;
  // extensions join once they answer.
  const [usable, setUsable] = useState<Wallet[]>(() => WALLETS.filter((w) => w.kind === 'web'));
  const [connecting, setConnecting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const sandbox = useMemo(
    () => (isTestNetwork(network) ? ownSandbox(props.contractId) : null),
    [props.contractId, network],
  );
  useEffect(() => {
    let live = true;
    void usableWallets().then((found) => live && setUsable(found));
    return () => {
      live = false;
    };
  }, []);

  const connect = async (choice: Wallet) => {
    if (connecting !== null || props.locked) return;
    setConnecting(choice.id);
    setProblem(null);
    try {
      const { address } = await connectWallet(choice, network);
      props.onChange(walletSigner(choice, address, props.contractId, network));
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setConnecting(null);
    }
  };

  const { signer } = props;
  if (signer) {
    return (
      <div className="signer">
        <span className="wallet-on">
          <span className="who">signing with {signer.name}</span>
          <span className="mono" title={signer.address}>
            {signer.address.slice(0, 4)}…{signer.address.slice(-4)}
          </span>
          <button
            type="button"
            className="link"
            disabled={props.locked}
            onClick={() => {
              setProblem(null);
              props.onChange(null);
            }}
          >
            change wallet
          </button>
        </span>
      </div>
    );
  }
  return (
    <div className="signer">
      <div className="wallet-pick" role="group" aria-label="Choose a wallet">
        <span className="who">connect a wallet</span>
        {WALLETS.map((choice) => {
          const here = usable.includes(choice);
          // An extension that is not installed is left out, except the
          // first, which stays as the one to install.
          if (!here && choice !== WALLETS[0]) return null;
          return (
            <button
              key={choice.id}
              type="button"
              className="btn btn-plain wallet-choice"
              disabled={!here || props.locked || connecting !== null}
              aria-busy={connecting === choice.id}
              title={here ? choice.needs : `${choice.name} is not installed in this browser`}
              onClick={() => void connect(choice)}
            >
              {connecting === choice.id && <span className="spinner" aria-hidden />}
              {choice.name}
              {!here && <small className="wallet-missing"> · not installed in this browser</small>}
            </button>
          );
        })}
        {sandbox && (
          <button
            type="button"
            className="btn btn-plain"
            data-action="use-sandbox"
            disabled={props.locked || connecting !== null}
            onClick={() => {
              setProblem(null);
              props.onChange(sandboxSigner(sandbox));
            }}
          >
            Use the sandbox customer wallet
          </button>
        )}
      </div>
      <p className="hint">
        Choosing a wallet only shares its address. Nothing is signed until you press a button, and the wallet
        shows every call first.
      </p>
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

/**
 * Counts down the time a wallet has to answer a request to sign. It is for
 * the time the wallet is being asked and no longer: once the wallet has
 * answered, `SignerSending` says what happens next.
 */
export function SignerClock({ name }: { name: string }) {
  const [left, setLeft] = useState(ANSWER_TIME);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(
      () => setLeft(Math.max(0, ANSWER_TIME - Math.floor((Date.now() - started) / 1000))),
      1000,
    );
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.floor(left / 60);
  const seconds = (left % 60).toString().padStart(2, '0');
  return (
    <span className={left > 60 ? 'hint answer-clock' : 'hint answer-clock answer-clock-late'}>
      {left > 0
        ? `Waiting for ${name} to answer. The request is good for ${minutes}:${seconds} more; after that nothing is sent and you can start again.`
        : `The request to ${name} has expired. Nothing was sent.`}
      {left > 0 && <FeeNote />}
    </span>
  );
}

/** Shown from the moment the signature is there until the ledger has answered. */
export function SignerSending({ name }: { name: string }) {
  return (
    <span className="hint answer-clock">
      Signed by {name}. It is being sent and the page is waiting for the ledger; this takes a few seconds. Do
      not sign it a second time.
    </span>
  );
}

/**
 * What the request a wallet is being asked to sign pays the network, while
 * one is being asked. The network's price for storage moves, so the same
 * call can cost many times what it cost a day earlier; the wallet shows the
 * same figure before it signs.
 */
export function FeeNote() {
  const fee = useSyncExternalStore(onFeeBeingAsked, feeBeingAsked);
  if (fee === undefined) return null;
  return (
    <span className={fee > UNUSUAL_FEE ? 'fee-note fee-note-high' : 'fee-note'} data-fee={fee.toString()}>
      {' '}
      The network fee is at most {feeText(fee)} XLM
      {fee > UNUSUAL_FEE
        ? ', far more than usual: this network’s price for storage is high right now. Your wallet shows the same fee before you confirm.'
        : '.'}
    </span>
  );
}
