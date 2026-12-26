/**
 * The standing plan that a public job bills every day, on the reference
 * deployment: 0.5 XLM every day, with two standing subscribers, one
 * paying from its account and one from its wallet through the purse. The
 * job is .github/workflows/daily-bill.yml; `runs` is the page that lists
 * what each day's run did. It is made by scripts/daily-plan.mjs, which
 * writes this file.
 */
export const DAILY_PLAN = {
  contract: 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
  plan: 'CD4Q7XKFZAPISEJSPEIPLFYQYODQELPJKKM5ZA7KCRBC42K5LPPSUFQK',
  account: 678n,
  price: 5000000n,
  periodSeconds: 86400,
  runs: 'https://github.com/Androlic1/berth/actions/workflows/daily-bill.yml',
};
