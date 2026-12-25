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
export const REFERENCE_PURSE = 'CAFL6EFNU5SY7RL456DRCMRLII3FBOX5R6723LQMTA7PEKFN4AHUNQLP';
export const PURSE_CODE = '5d41826cb3fa40590bd4405d18787a40a23163178c709d0ce1e8780699b60c2c';
