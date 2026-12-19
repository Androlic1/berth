import { Buffer } from 'buffer';
import { hash, nativeToScVal, xdr, Address } from '@stellar/stellar-sdk';
import type { Claim } from './bindings.js';

/**
 * The hash the contract uses to identify a claim, computed locally. It is
 * the SHA-256 of the claim encoded the way the contract encodes it, so it
 * equals what the contract's `claim_hash` returns and what its receipt
 * events carry.
 */
export function claimHash(claim: Claim): string {
  return Buffer.from(hash(Buffer.from(claimToScVal(claim).toXDR()))).toString('hex');
}

// A contract struct is a map with its field names as symbol keys, sorted.
function claimToScVal(claim: Claim): xdr.ScVal {
  const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  const event = xdr.ScVal.scvMap([
    entry('event_index', xdr.ScVal.scvU32(claim.event.event_index)),
    entry('ledger', xdr.ScVal.scvU32(claim.event.ledger)),
    entry('op_index', xdr.ScVal.scvU32(claim.event.op_index)),
    entry('tx_hash', xdr.ScVal.scvBytes(Buffer.from(claim.event.tx_hash))),
  ]);
  return xdr.ScVal.scvMap([
    entry('amount', nativeToScVal(claim.amount, { type: 'i128' })),
    entry('event', event),
    entry('from', claim.from ? new Address(claim.from).toScVal() : xdr.ScVal.scvVoid()),
    entry('id', nativeToScVal(claim.id, { type: 'u64' })),
    entry('token', new Address(claim.token).toScVal()),
  ]);
}
