import { Buffer } from 'buffer';
import { Address, StrKey, hash, xdr } from '@stellar/stellar-sdk';

/** Invoice ids have the top bit set; account ids do not. */
export const INVOICE_FLAG = 1n << 63n;

/** Account 0 belongs to the admin and collects unmatched deposits. */
export const HOUSE_ACCOUNT = 0n;

const MAX_ID = (1n << 64n) - 1n;

export function isInvoiceId(id: bigint): boolean {
  return (id & INVOICE_FLAG) !== 0n;
}

/** Bits of an invoice id that hold the invoice's number within its account. */
const NUMBER_BITS = 32n;
const MAX_NUMBER = (1n << NUMBER_BITS) - 1n;
const MAX_ACCOUNT = (1n << 31n) - 1n;

/**
 * The muxed id of an account's invoice. Each account numbers its own
 * invoices from 1, so the id holds both: the flag, the account id in 31
 * bits, and the number in 32 bits.
 */
export function invoiceId(account: bigint, number: bigint): bigint {
  if (account < 0n || account > MAX_ACCOUNT) throw new RangeError('account id out of range');
  if (number <= 0n || number > MAX_NUMBER) throw new RangeError('invoice number out of range');
  return INVOICE_FLAG | (account << NUMBER_BITS) | number;
}

/** The account and number of an invoice id, the inverse of `invoiceId`. */
export function invoiceParts(id: bigint): { account: bigint; number: bigint } {
  if (!isInvoiceId(id)) throw new RangeError('not an invoice id');
  const rest = id & ~INVOICE_FLAG;
  return { account: rest >> NUMBER_BITS, number: rest & MAX_NUMBER };
}

/** A short name for an invoice: `2-5` is the fifth invoice of account 2. */
export function invoiceLabel(id: bigint): string {
  const { account, number } = invoiceParts(id);
  return `${account}-${number}`;
}

/**
 * The deposit address of an account or invoice: the contract address muxed
 * with the id, as a `W...` strkey (CAP-84, SEP-23). Paying this address with
 * a plain token transfer is all a payer has to do.
 */
export function depositAddress(contractId: string, id: bigint): string {
  if (id < 0n || id > MAX_ID) throw new RangeError('id does not fit in 64 bits');
  const payload = Buffer.alloc(40);
  Buffer.from(StrKey.decodeContract(contractId)).copy(payload, 0);
  payload.writeBigUInt64BE(id, 32);
  return StrKey.encodeMuxedContract(payload);
}

/** Splits a `W...` deposit address into the contract address and the id. */
export function parseDepositAddress(address: string): { contractId: string; id: bigint } {
  const payload = Buffer.from(StrKey.decodeMuxedContract(address));
  return {
    contractId: StrKey.encodeContract(payload.subarray(0, 32)),
    id: payload.readBigUInt64BE(32),
  };
}

export function isDepositAddress(address: string): boolean {
  return StrKey.isValidMuxedContract(address);
}

/**
 * The drop address of an account or invoice: a contract address (`C...`) of
 * its own that exists for every id from the start, though nothing is
 * deployed there until the first collection. A plain token transfer to it
 * needs no attester: the token holds the money at that address, and
 * `collect` moves it into Berth and credits the id.
 *
 * It is the address of a contract created by the Berth contract with the id
 * as salt, so anyone can work it out and nobody but that Berth can ever
 * deploy there. The contract's `drop_address` returns the same value.
 */
export function dropAddress(contractId: string, id: bigint, networkPassphrase: string): string {
  if (id < 0n || id > MAX_ID) throw new RangeError('id does not fit in 64 bits');
  const salt = Buffer.alloc(32);
  salt.writeBigUInt64BE(id, 24);
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(contractId).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}
