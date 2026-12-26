import { useEffect, useState } from 'react';
import { Berth, type Network } from '@berth/sdk';
import { short } from '../ui';

interface Read {
  admin: string;
  paused: boolean;
  /** The first sixteen hex digits of the guardian key's hash; undefined when no guardian key is set. */
  guardian?: string;
}

/**
 * Who runs the Berth contract a subscription is made in, read from the
 * ledger: its admin, whether a guardian key is set, and whether it is
 * paused. A plan binds the merchant, not Berth's admin, so the pages on
 * which someone decides to subscribe or to sell say what the admin can do.
 * Shows nothing until all three are read.
 */
export function BerthAdmin(props: { contractId: string; network: Network }) {
  const { contractId, network } = props;
  const [read, setRead] = useState<Read>();
  useEffect(() => {
    let live = true;
    const berth = new Berth({ contractId, network });
    Promise.all([berth.admin(), berth.paused(), berth.guardian()]).then(
      ([admin, paused, guardian]) =>
        live && setRead({ admin, paused, guardian: guardian?.keyHash.slice(0, 16) }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [contractId, network]);
  if (!read) return null;
  const explorer = network.explorerTx('').replace(/\/tx\/$/, '');
  return (
    <span data-berth-admin data-guardian={read.guardian ? 'set' : 'none'}>
      Berth itself has an admin,{' '}
      <a
        className="link mono"
        href={`${explorer}/account/${read.admin}`}
        target="_blank"
        rel="noreferrer"
        title={read.admin}
      >
        {short(read.admin)}
      </a>
      , which no plan binds. While the admin pauses Berth, nothing is charged and no money moves in it: a
      refund on cancelling and taking money out wait until the pause is lifted.{' '}
      {read.guardian
        ? `A guardian key (${read.guardian}…) is set on this deployment, so the admin alone cannot replace the contract’s code.`
        : 'No guardian key is set on this deployment, so the admin alone can replace the contract’s code.'}
      {read.paused && <strong> Berth is paused now.</strong>}
    </span>
  );
}
