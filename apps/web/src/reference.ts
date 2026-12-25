/**
 * A deployment on testnet that anyone can inspect: `berth demo` made it,
 * and the README lists its transactions. The landing page links to its
 * public audit.
 */
export const REFERENCE_CONTRACT = 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A';

/**
 * The purse made for that deployment by scripts/purse.mjs (contracts/purse),
 * and the SHA-256 of its code. An account enrolled with it is paid from its
 * owner's wallet at the moment of a charge, so nothing is paid in ahead.
 */
export const REFERENCE_PURSE = 'CDSKYL626OGUVRVWHVSXYUFCVW5OPAIELLCXSY5MUFTSFFZ44VXXLCDE';
export const PURSE_CODE = '65b14d69b61ea19c4440ab59e90cf8fdd76ff7c3dbaa6e4b39487eabe9a64e1f';
