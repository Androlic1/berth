import { useEffect, useState } from 'react';
import { billingOf, toUnits } from '@berth/sdk';
import type { ViewProps } from '../App';
import { buttonDemoLink, buttonTag, type ButtonPlan } from '../button';
import { planLink } from '../plan';
import { MERCHANT_ACCOUNT, XLM, type BillingSetup, type Sandbox, type Snapshot } from '../sandbox';
import {
  Button,
  Chip,
  Copy,
  Field,
  Panel,
  TokenSelect,
  clock,
  money,
  parseAmount,
  tokenName,
  tokenNote,
  useActions,
} from '../ui';
import { who } from './Feed';

type Row = Snapshot['subscriptions'][number];

const PERIODS = [
  { label: 'every 30 seconds', seconds: 30 },
  { label: 'every 2 minutes', seconds: 120 },
  { label: 'every hour', seconds: 3600 },
  { label: 'every day', seconds: 86_400 },
  { label: 'every 30 days', seconds: 2_592_000 },
];

/** What the button puts into the paying account, in the chosen token. */
const FUNDING = toUnits('20');

function periodName(seconds: number): string {
  return PERIODS.find((p) => p.seconds === seconds)?.label.replace('every ', '') ?? `${seconds} s`;
}

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function Subscriptions({ sandbox, snap }: ViewProps) {
  const { run } = useActions();
  const mine = snap.accounts.filter((a) => a.id !== 0n && sandbox.roleOf(a.owner) === 'customer');
  const merchant = snap.accounts.find((a) => a.id !== 0n && sandbox.roleOf(a.owner) === 'merchant');
  const [from, setFrom] = useState('');
  const [limit, setLimit] = useState('3');
  const [token, setToken] = useState(XLM);
  const name = tokenName(token);
  const [period, setPeriod] = useState(120);
  const [total, setTotal] = useState('');
  const payer = mine.find((a) => a.id.toString() === from) ?? mine[0];
  const limitUnits = parseAmount(limit);
  const totalUnits = total.trim() === '' ? undefined : parseAmount(total);
  const totalOk =
    total.trim() === '' || (totalUnits !== undefined && limitUnits !== undefined && totalUnits >= limitUnits);
  const rows = [...snap.subscriptions].reverse();

  return (
    <div className="grid-2">
      <div className="stack">
        <Panel title="New subscription" aside={<span className="who">as the customer</span>}>
          <p className="prose">
            The customer signs once and sets every bound. After that the merchant takes money without asking
            again, and the contract refuses anything past the limit.
          </p>
          <div className="form-row even">
            <Field label="Paid from">
              <select value={payer?.id.toString() ?? ''} onChange={(e) => setFrom(e.target.value)}>
                {mine.map((a) => (
                  <option key={a.id.toString()} value={a.id.toString()}>
                    account {a.id.toString()} · {money(a.balances[token] ?? 0n, token)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Token">
              <TokenSelect tokens={sandbox.tokens} value={token} onChange={setToken} />
            </Field>
          </div>
          {tokenNote(token) && <p className="hint">{tokenNote(token)}</p>}
          <div className="form-row even">
            <Field label={`At most, ${name}`}>
              <input
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                inputMode="decimal"
                aria-invalid={!limitUnits}
              />
            </Field>
            <Field label="Per period">
              <select value={period} onChange={(e) => setPeriod(Number(e.target.value))}>
                {PERIODS.map((p) => (
                  <option key={p.seconds} value={p.seconds}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="form-row even">
            <Field label={`In all, ${name}`} hint="empty for no cap">
              <input
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                inputMode="decimal"
                placeholder="no cap"
                aria-invalid={!totalOk}
              />
            </Field>
          </div>
          <p className="hint">
            <button
              type="button"
              className="link"
              data-action="match-plan"
              onClick={() => {
                const plan = sandbox.billing;
                setLimit(plan.price);
                setPeriod(plan.period);
                setToken(plan.token);
              }}
            >
              Use the terms of the merchant’s plan
            </button>
            , so that the biller on the right charges it by itself.
          </p>
          <div className="actions">
            <Button
              kind="primary"
              action="subscribe"
              disabled={!payer || !merchant || !limitUnits || !totalOk}
              onClick={() =>
                run('subscribe', 'Subscribed', async () => {
                  const sent = await sandbox.queue('customer', () =>
                    sandbox.as('customer').subscribe({
                      payer: payer!.id,
                      merchant: merchant!.id,
                      token,
                      limit: limitUnits!,
                      periodSeconds: period,
                      maxTotal: totalUnits,
                    }),
                  );
                  return sent.hash;
                })
              }
            >
              Subscribe to the merchant
            </Button>
            {payer && (
              <Button
                action="subscribe-fund"
                title="Charges come out of the account’s balance inside the contract."
                onClick={() =>
                  run('subscribe-fund', 'Deposited and credited at once', async () => {
                    const sent = await sandbox.queue('customer', () =>
                      sandbox.as('customer').deposit(payer.id, token, FUNDING),
                    );
                    return sent.hash;
                  })
                }
              >
                Put {money(FUNDING, token)} in account {payer.id.toString()}
              </Button>
            )}
          </div>
          {payer && (payer.balances[token] ?? 0n) === 0n && (
            <p className="notice">
              Account {payer.id.toString()} holds no {name}. A subscription can be agreed now, but nothing can
              be charged until the account holds some.
            </p>
          )}
        </Panel>
        <Panel title="How this differs from a card on file">
          <ul className="points">
            <li>The limit lives in the contract, not in the merchant’s promise.</li>
            <li>What was not charged in one period does not carry over to the next.</li>
            <li>
              Either side ends it with one transaction, and it ends by itself if the account changes owner.
            </li>
            <li>The merchant’s income rule applies: a charge can be split with a partner as it lands.</li>
          </ul>
        </Panel>
      </div>

      <div className="stack">
        <Billing sandbox={sandbox} snap={snap} />
        {rows.length === 0 && (
          <Panel className="pay-empty">
            <p className="empty">Subscriptions show here with what is left of their limit.</p>
          </Panel>
        )}
        {rows.map((row) => (
          <SubscriptionCard key={row.name} sandbox={sandbox} snap={snap} row={row} />
        ))}
      </div>
    </div>
  );
}

/** What the biller would make of a subscription right now, in a few words. */
function standing(row: Row, setup: BillingSetup, price: bigint, balance: bigint, now: number): string {
  if (row.token !== setup.token || Number(row.period) !== setup.period)
    return 'fits no plan: other token or period';
  if (row.limit < price && row.active) return 'fits no plan: its limit is below the price';
  const billing = billingOf(row, price, BigInt(now), { balance });
  const time = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleTimeString('en-GB');
  if (billing.state === 'paid') return `paid until ${time(billing.paidThrough)}`;
  if (billing.state === 'due') return 'due: the next run charges it';
  if (billing.state === 'short') return 'short: the account holds less than the price';
  return (
    `ended: ${billing.reason}` +
    (billing.paidThrough !== 0n ? `, paid until ${time(billing.paidThrough)}` : '')
  );
}

/** The merchant's plan and the biller that charges it. */
function Billing({ sandbox, snap }: { sandbox: Sandbox; snap: Snapshot }) {
  const { run } = useActions();
  const now = useNow();
  const [setup, setSetup] = useState<BillingSetup>(() => sandbox.billing);
  const change = (next: Partial<BillingSetup>) => {
    sandbox.setBilling(next);
    setSetup(sandbox.billing);
  };
  const price = parseAmount(setup.price);
  const rows = snap.subscriptions.filter((row) => row.merchant === MERCHANT_ACCOUNT);
  const log = sandbox.billerLog.slice(0, 5);
  return (
    <Panel className="billing" title="Automatic billing" aside={<span className="who">as the merchant</span>}>
      <p className="prose">
        A plan is a price per period. The biller charges every subscription that fits it once per period. It
        keeps no record of its own: the ledger says which periods are paid, so stopping it, starting it again
        or running it twice cannot charge a period twice.
      </p>
      <div className="form-row even">
        <Field label={`Price, ${tokenName(setup.token)}`}>
          <input
            value={setup.price}
            onChange={(e) => change({ price: e.target.value })}
            inputMode="decimal"
            aria-label="Plan price"
            aria-invalid={!price}
          />
        </Field>
        <Field label="Token">
          <TokenSelect tokens={sandbox.tokens} value={setup.token} onChange={(token) => change({ token })} />
        </Field>
        <Field label="Every">
          <select
            value={setup.period}
            aria-label="Plan period"
            onChange={(e) => change({ period: Number(e.target.value) })}
          >
            {PERIODS.map((p) => (
              <option key={p.seconds} value={p.seconds}>
                {p.label.replace('every ', '')}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="actions">
        <Button
          kind="primary"
          action="bill-once"
          disabled={!price}
          onClick={() =>
            run('bill-once', 'The biller ran', async () => {
              const round = await sandbox.bill(MERCHANT_ACCOUNT);
              if (!round) throw new Error('the plan needs a price above zero');
              const said = `${round.charged} charged, ${round.paid - round.charged} already paid, ${round.short} short of money`;
              sandbox.billerLog = [{ at: Date.now(), line: `ran once: ${said}` }, ...sandbox.billerLog].slice(
                0,
                40,
              );
              return undefined;
            })
          }
        >
          Run the biller once
        </Button>
        <Button
          action="bill-auto"
          // Stopping it never depends on what is typed in the price field.
          disabled={!price && !setup.on}
          title="Runs every few seconds for as long as this page is open."
          onClick={() => change({ on: !setup.on })}
        >
          {setup.on ? 'Stop running it by itself' : 'Keep it running by itself'}
        </Button>
        {setup.on && <Chip tone="ok">running</Chip>}
      </div>
      {price !== undefined && price > 0n && (
        <p className="hint billing-link">
          A link for customers with a wallet of their own:{' '}
          <a
            className="link"
            data-action="plan-link"
            href={`#${planLink({
              address: sandbox.berth.addressOf(MERCHANT_ACCOUNT),
              price: setup.price.trim(),
              period: setup.period,
              token: setup.token,
              name: 'Sandbox plan',
            })}`}
            target="_blank"
            rel="noreferrer"
          >
            subscribe to this plan ↗
          </a>{' '}
          <Copy
            text={`${location.origin}${location.pathname}#${planLink({
              address: sandbox.berth.addressOf(MERCHANT_ACCOUNT),
              price: setup.price.trim(),
              period: setup.period,
              token: setup.token,
              name: 'Sandbox plan',
            })}`}
            label="copy the link"
          />
          . The page behind it takes them through an account, money in it and their signature, and the biller
          here charges them from then on.
        </p>
      )}
      {price !== undefined && price > 0n && (
        <PlanButton
          plan={{
            address: sandbox.berth.addressOf(MERCHANT_ACCOUNT),
            price: setup.price.trim(),
            period: setup.period,
            token: setup.token,
            name: 'Sandbox plan',
          }}
        />
      )}
      {rows.length === 0 ? (
        <p className="hint">Nobody has subscribed to the merchant yet.</p>
      ) : (
        <ul className="billing-rows">
          {rows.map((row) => {
            const balance = snap.accounts.find((a) => a.id === row.payer)?.balances[row.token] ?? 0n;
            return (
              <li key={row.name} data-subscription={row.name}>
                <span className="mono">{row.name}</span>
                <span>{price ? standing(row, setup, price, balance, now) : 'the plan has no price'}</span>
              </li>
            );
          })}
        </ul>
      )}
      {log.length > 0 && (
        <ul className="billing-log mono">
          {log.map((entry) => (
            <li key={`${entry.at}-${entry.line}`}>
              {new Date(entry.at).toLocaleTimeString('en-GB')} {entry.line}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function SubscriptionCard({ sandbox, snap, row }: ViewProps & { row: Row }) {
  const { run } = useActions();
  const now = useNow();
  const [amount, setAmount] = useState('1');
  const show = (value: bigint) => money(value, row.token);
  const units = parseAmount(amount);
  const period = Number(row.period);
  const start = Number(row.period_start);
  // Periods are counted from the start of the subscription. The stored
  // figure is from the period of the last charge, which may be over.
  const rolled = now >= start + period;
  const used = rolled ? 0n : row.charged_in_period;
  const next = start + (Math.floor(Math.max(0, now - start) / period) + 1) * period;
  const expired = row.expires_at !== 0n && now > Number(row.expires_at);
  const live = row.active && !expired;
  const percent = row.limit === 0n ? 0 : Math.min(100, Number((used * 100n) / row.limit));
  const payerAccount = snap.accounts.find((a) => a.id === row.payer);
  const merchantAccount = snap.accounts.find((a) => a.id === row.merchant);
  const payerRole = payerAccount && sandbox.roleOf(payerAccount.owner);
  const merchantRole = merchantAccount && sandbox.roleOf(merchantAccount.owner);
  const key = `sub-${row.name}`;
  const charge = (which: string, value: bigint, done: string) =>
    run(`${key}-${which}`, done, async () => {
      const sent = await sandbox.queue(merchantRole!, () =>
        sandbox.as(merchantRole!).charge(row.payer, row.number, value),
      );
      return sent.hash;
    });
  const cancel = (role: NonNullable<typeof payerRole>, which: string) =>
    run(`${key}-${which}`, 'Subscription ended', async () => {
      const sent = await sandbox.queue(role, () =>
        sandbox.as(role).cancelSubscription(row.payer, row.number),
      );
      return sent.hash;
    });

  return (
    <Panel
      className="sub"
      title={
        <>
          Subscription {row.name}
          <span className="who">
            account {row.payer.toString()} ({payerAccount ? who(sandbox, payerAccount.owner) : '?'}) pays
            account {row.merchant.toString()}
          </span>
        </>
      }
      aside={live ? <Chip tone="ok">active</Chip> : <Chip tone="mute">{expired ? 'expired' : 'ended'}</Chip>}
    >
      <div className="meter-head">
        <span>
          <strong className="mono">{show(used)}</strong> of {show(row.limit)} this period
        </span>
        {live && (
          <span className="mono countdown" title="When the limit is whole again">
            resets in {clock(next - now)}
          </span>
        )}
      </div>
      <div className="progress meter" aria-hidden>
        <span style={{ width: `${percent}%` }} />
      </div>
      <dl className="facts">
        <div>
          <dt>limit</dt>
          <dd>
            {show(row.limit)} per {periodName(period)}
          </dd>
        </div>
        <div>
          <dt>charged in all</dt>
          <dd>
            {show(row.charged_total)}
            {row.max_total > 0n ? ` of at most ${show(row.max_total)}` : ''}
          </dd>
        </div>
        <div>
          <dt>chargeable now</dt>
          <dd>{show(row.chargeable)}</dd>
        </div>
      </dl>

      {live && merchantRole && (
        <div className="pay-actions">
          <span className="who">as the merchant, no signature from the customer</span>
          <span className="inline">
            <input
              className="narrow"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              aria-label={`Amount to charge, ${tokenName(row.token)}`}
              aria-invalid={!units}
            />
            <Button
              kind="primary"
              small
              action={`${key}-charge`}
              disabled={!units}
              onClick={() => charge('charge', units!, 'Charged')}
            >
              Charge
            </Button>
            <span className="who">{tokenName(row.token)}</span>
          </span>
          <Button
            small
            action={`${key}-over`}
            title="The contract refuses it. Nothing moves."
            onClick={() => charge('over', row.limit + toUnits('1'), 'Charged')}
          >
            Try to take {show(row.limit + toUnits('1'))}
          </Button>
        </div>
      )}
      {live && (
        <div className="pay-actions pay-merchant">
          {payerRole && (
            <Button small kind="ghost" action={`${key}-cancel`} onClick={() => cancel(payerRole, 'cancel')}>
              Cancel as the customer
            </Button>
          )}
          {merchantRole && (
            <Button
              small
              kind="ghost"
              action={`${key}-cancel-m`}
              onClick={() => cancel(merchantRole, 'cancel-m')}
            >
              End as the merchant
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
}

/** The script tag that puts a subscribe button for the plan on a page of the merchant's own. */
function PlanButton({ plan }: { plan: ButtonPlan }) {
  const site = new URL('.', location.href.split('#')[0]).href;
  const tag = buttonTag(site, plan);
  return (
    <details className="plan-button" data-plan-button>
      <summary>A subscribe button for your own site: one script tag</summary>
      <p className="hint">
        Paste this into any page. It becomes a button that opens the subscribe page for this plan. The button
        is a link and nothing more: it holds no key, sends nothing and reads nothing from your page.
      </p>
      <pre className="plan-button-tag mono" data-button-tag>
        {tag}
      </pre>
      <p className="hint">
        <Copy text={tag} label="copy the tag" />{' '}
        <a
          className="link"
          data-action="button-demo"
          href={buttonDemoLink(site, plan)}
          target="_blank"
          rel="noreferrer"
        >
          see it on a sample shop page ↗
        </a>
      </p>
    </details>
  );
}
