/**
 * The key the daily job sends its bills with (scripts/daily-bill.mjs,
 * .github/workflows/daily-bill.yml). It is a testnet key and public on
 * purpose, like the shop key in apps/web/src/shared-demo.ts.
 *
 * A plan's bill and the purse's can be sent by anyone and do the same
 * whoever sends them, so this key holds no right over the plan, its income
 * or any subscriber: it pays the network's fees and nothing else. Anyone
 * who takes it can spend its test XLM, which the job gets again from the
 * testnet faucet, or bill the plan, which is what the job does. It is made
 * by scripts/daily-plan.mjs, which writes this file once.
 */
export const DAILY_BILLER = {
  address: 'GDQN44UUKESCF3SJUEHGHOWERVFT5R33I3QZCIGEYDKWXFMZEJQ4TSFX',
  secret: 'SBFMTPBAEGVDXII2QCXJBKVVPBCNE24PRAHJIT5PBHV3JIKM5FHLGJDA',
};
