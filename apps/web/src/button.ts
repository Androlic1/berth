import { TESTNET, nativeToken } from '@berth/sdk';

/** What the button's script tag says about a plan. */
export interface ButtonPlan {
  /** The merchant's `W...` address. */
  address: string;
  /** The price as it is typed, e.g. `5` or `0.5`. */
  price: string;
  /** Seconds. */
  period: number;
  token: string;
  name?: string;
}

const attribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The script tag a merchant pastes into a page of their own. `site` is
 * where this app is served from, ending in `/`; the tag loads `button.js`
 * from there and the button it becomes opens the subscribe page there.
 */
export function buttonTag(site: string, plan: ButtonPlan): string {
  const lines = [
    `<script src="${attribute(`${site}button.js`)}"`,
    `        data-to="${attribute(plan.address)}"`,
    `        data-price="${attribute(plan.price)}"`,
    `        data-every="${plan.period}"`,
  ];
  if (plan.token !== nativeToken(TESTNET)) lines.push(`        data-token="${attribute(plan.token)}"`);
  if (plan.name) lines.push(`        data-name="${attribute(plan.name)}"`);
  return `${lines.join('\n')}></script>`;
}

/** The sample merchant page, showing the button for `plan`. */
export function buttonDemoLink(site: string, plan: ButtonPlan): string {
  const query = new URLSearchParams({ to: plan.address, price: plan.price, every: String(plan.period) });
  if (plan.token !== nativeToken(TESTNET)) query.set('token', plan.token);
  if (plan.name) query.set('name', plan.name);
  return `${site}button-demo.html?${query.toString()}`;
}
