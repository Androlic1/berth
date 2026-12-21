import { useCallback, useEffect, useRef, useState } from 'react';
import { InvoiceStatus, invoiceLabel, tokenBalance, toUnits, type Invoice } from '@berth/sdk';
import { Logo } from '../App';
import { UNREADABLE, leftToPay, whyNot, type Due } from '../due';
import { payingAlone, payingElsewhere, usePayingElsewhere } from '../paying';
import { KEY, MERCHANT_ACCOUNT, NETWORK, Sandbox, XLM, type SetupStep } from '../sandbox';
import { Button, Chip, explain, money, short } from '../ui';

interface Product {
  sku: string;
  name: string;
  blurb: string;
  /** As a decimal, in XLM or in the sandbox's test USDC. */
  price: string;
  usdc?: boolean;
  colors: [string, string];
}

const PRODUCTS: readonly Product[] = [
  {
    sku: 'tide',
    name: 'Tide chart',
    blurb: 'One lunar month of tides as a poster. Vector art, prints at any size.',
    price: '2',
    colors: ['#22e6ff', '#3d6bff'],
  },
  {
    sku: 'lights',
    name: 'Harbour lights',
    blurb: 'A night harbour for a wide screen: a hundred lamps and their reflections.',
    price: '3.5',
    colors: ['#ff3ddb', '#ffb13d'],
  },
  {
    sku: 'knots',
    name: 'Eight knots',
    blurb: 'A field card of eight curves worth knowing. Priced in the sandbox’s test USDC.',
    price: '5',
    usdc: true,
    colors: ['#7dff8a', '#22e6ff'],
  },
];

/** The picture a product is: drawn here, so the download needs no server and no file. */
function art(product: Product, caption = ''): string {
  const [a, b] = product.colors;
  const parts: string[] = [];
  if (product.sku === 'tide') {
    for (let row = 0; row < 9; row += 1) {
      const y = 70 + row * 26;
      const height = 6 + ((row * 7) % 5) * 3;
      let d = `M0 ${y}`;
      for (let x = 0; x <= 600; x += 12) {
        d += ` L${x} ${(y + Math.sin(x / (38 + row * 5) + row) * height).toFixed(1)}`;
      }
      parts.push(
        `<path d="${d}" fill="none" stroke="url(#g)" stroke-width="2" opacity="${0.35 + row * 0.07}"/>`,
      );
    }
  } else if (product.sku === 'lights') {
    for (let i = 0; i < 100; i += 1) {
      const x = 20 + ((i * 97) % 560);
      const y = 40 + ((i * 53) % 130);
      const r = 1.5 + ((i * 31) % 4);
      parts.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${i % 3 ? a : b}" opacity="0.85"/>`);
      parts.push(
        `<line x1="${x}" y1="${200 + ((i * 17) % 90)}" x2="${x + 14}" y2="${200 + ((i * 17) % 90)}" stroke="${i % 3 ? a : b}" stroke-width="1.5" opacity="0.4"/>`,
      );
    }
  } else {
    for (let k = 0; k < 8; k += 1) {
      const cx = 90 + (k % 4) * 140;
      const cy = 100 + Math.floor(k / 4) * 130;
      let d = '';
      for (let t = 0; t <= 200; t += 1) {
        const angle = (t / 200) * Math.PI * 2;
        const x = cx + Math.sin(angle * (2 + (k % 3))) * 44;
        const y = cy + Math.sin(angle * (3 + (k % 4)) + k) * 44;
        d += `${t === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)} `;
      }
      parts.push(`<path d="${d}Z" fill="none" stroke="url(#g)" stroke-width="2.2"/>`);
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 340" width="1200" height="680">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>` +
    `<rect width="600" height="340" fill="#070b16"/>${parts.join('')}` +
    `<text x="24" y="318" fill="#cfe8ff" font-family="monospace" font-size="13">${product.name}${caption ? ` · ${caption}` : ''}</text>` +
    `</svg>`
  );
}

const cover = (product: Product) => `data:image/svg+xml;utf8,${encodeURIComponent(art(product))}`;

/** An order as this browser remembers it. What became of it is read from the ledger. */
interface Order {
  /** The invoice id, as a decimal. */
  id: string;
  sku: string;
  address: string;
  at: number;
  /** The payment, when this page sent it. */
  paidBy?: string;
}

/** Orders are kept per contract, so a tab left open on an earlier sandbox cannot write over this one's. */
const store = (contractId: string) => `${KEY}.shop.${contractId}`;

function savedOrders(contractId: string): Order[] {
  try {
    const saved = JSON.parse(localStorage.getItem(store(contractId)) ?? 'null') as {
      contractId?: string;
      orders?: Order[];
    } | null;
    return saved?.contractId === contractId && Array.isArray(saved.orders) ? saved.orders : [];
  } catch {
    return [];
  }
}

function ShopShell(props: { children: React.ReactNode; contractId?: string }) {
  return (
    <div className="pub shop">
      <header className="pub-top">
        <a className="brand" href="#">
          <Logo />
          <div>
            <strong>Berth demo shop</strong>
            <span>Stellar testnet · test money only</span>
          </div>
        </a>
        {props.contractId && (
          <a className="link pub-audit" href={`#/audit/${props.contractId}`}>
            Check the shop’s books ↗
          </a>
        )}
      </header>
      <main className="pub-main">{props.children}</main>
      <footer className="pub-foot">
        In this demo the shop’s server is this page: it holds the merchant’s test key and creates the invoices
        itself. A real shop does that on its own server and is told about each payment by a signed notice;
        examples/shop in the repository is one in a single file.
      </footer>
    </div>
  );
}

/**
 * A small shop that runs entirely in the browser, on a Berth contract of
 * its own on testnet. Every order is an exact invoice with its own
 * addresses. It is there to show the whole way from a product to a paid
 * order and a download without installing anything.
 */
export function Shop() {
  const [sandbox, setSandbox] = useState<Sandbox | null>(() => Sandbox.load());
  const [steps, setSteps] = useState<SetupStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async () => {
    setError(null);
    try {
      setSandbox(await Sandbox.create(setSteps));
    } catch (problem) {
      setError(explain(problem));
    } finally {
      setSteps(null);
    }
  }, []);
  if (sandbox) return <Store sandbox={sandbox} />;
  return (
    <ShopShell>
      <div className="pub-card">
        <h1>A shop that is paid on Stellar</h1>
        <p className="lead">
          Three things to buy with test money. Every order gets an address of its own; a plain transfer to it
          pays the order, and the page hands over the download once the ledger says it is paid.
        </p>
        {!steps ? (
          <>
            <Button kind="primary" action="shop-open" onClick={() => void open()}>
              Open the shop
            </Button>
            <p className="hint">
              Takes about half a minute, once: the page makes test keys in this browser, funds them from the
              testnet faucet and deploys the shop’s own copy of the contract. Nothing here touches real money.
            </p>
            {error && <p className="error">Opening failed: {error} Try again.</p>}
          </>
        ) : (
          <ol className="steps">
            {steps.map((step) => (
              <li key={step.title} className={`step step-${step.state}`}>
                <span className="step-mark" aria-hidden>
                  {step.state === 'done' ? '✓' : step.state === 'running' ? <span className="spinner" /> : ''}
                </span>
                <span>
                  {step.title}
                  {step.detail && <small>{step.detail}</small>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </ShopShell>
  );
}

function Store({ sandbox }: { sandbox: Sandbox }) {
  const { contractId, berth } = sandbox;
  const [orders, setOrders] = useState<Order[]>(() => savedOrders(contractId));
  const [invoices, setInvoices] = useState<Record<string, Invoice>>({});
  const [wallet, setWallet] = useState<Record<string, bigint>>({});
  const [current, setCurrent] = useState<string | undefined>(() => savedOrders(contractId)[0]?.id);
  const [buying, setBuying] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const tokenOf = (product: Product) => (product.usdc ? sandbox.usdc : XLM);

  // Another tab of this browser may have the shop open and add orders of its
  // own. The saved list is the one both share: a change is made to what is
  // saved now, never to the list this tab last drew, so neither tab writes
  // over the other's orders.
  const keep = useCallback(
    (change: (saved: Order[]) => Order[]) => {
      const next = change(savedOrders(contractId));
      localStorage.setItem(store(contractId), JSON.stringify({ contractId, orders: next }));
      setOrders(next);
    },
    [contractId],
  );
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== store(contractId)) return;
      const next = savedOrders(contractId);
      setOrders(next);
      // A tab with no order of its own shows the one the other tab made.
      setCurrent((shown) => shown ?? next[0]?.id);
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [contractId]);

  // What became of each order, and what the demo wallet holds, from the ledger.
  const ordersNow = useRef(orders);
  ordersNow.current = orders;
  const settled = useRef(new Set<string>());
  const read = useCallback(async () => {
    const open = ordersNow.current.filter((order) => !settled.current.has(order.id));
    const [found, xlm, usdc] = await Promise.all([
      Promise.all(open.map((order) => berth.invoice(BigInt(order.id)))),
      tokenBalance(NETWORK, XLM, sandbox.address('customer')),
      tokenBalance(NETWORK, sandbox.usdc, sandbox.address('customer')),
    ]);
    setWallet({ [XLM]: xlm, [sandbox.usdc]: usdc });
    setInvoices((before) => {
      const next = { ...before };
      open.forEach((order, i) => {
        const invoice = found[i];
        if (!invoice) return;
        // A server may answer from a ledger older than the one this page saw
        // last. An invoice never goes back, so such an answer is left out.
        const had = before[order.id];
        const over = (one: Invoice) =>
          one.status === InvoiceStatus.Paid || one.status === InvoiceStatus.Cancelled;
        if (had && !over(invoice) && (over(had) || had.received > invoice.received)) return;
        next[order.id] = invoice;
        // A paid or cancelled invoice never changes again.
        if (invoice.status === InvoiceStatus.Paid || invoice.status === InvoiceStatus.Cancelled) {
          settled.current.add(order.id);
        }
      });
      return next;
    });
  }, [berth, sandbox]);

  useEffect(() => {
    let stopped = false;
    const tick = () => void read().catch(() => undefined);
    tick();
    const poll = setInterval(tick, 4000);
    // Someone may pay an order's W address from a wallet of their own. That
    // is credited by attesters, and here the page is those too.
    const attest = async () => {
      while (!stopped) {
        for (const who of ['attesterA', 'attesterB'] as const) {
          if (stopped || !sandbox.auto[who]) continue;
          try {
            await sandbox.attest(who);
          } catch {
            // The next pass tries again.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    };
    void attest();
    return () => {
      stopped = true;
      clearInterval(poll);
    };
  }, [read, sandbox]);

  const buy = async (product: Product) => {
    if (buying) return;
    setBuying(product.sku);
    setProblem(null);
    try {
      const sent = await sandbox.queue('merchant', () =>
        sandbox.as('merchant').createInvoice({
          merchant: MERCHANT_ACCOUNT,
          token: tokenOf(product),
          amount: toUnits(product.price),
          memo: product.name,
          expiresAt: BigInt(Math.floor(Date.now() / 1000) + 1800),
          refundExcess: true,
        }),
      );
      const order: Order = {
        id: sent.value.id.toString(),
        sku: product.sku,
        address: sent.value.address,
        at: Date.now(),
      };
      keep((saved) => [order, ...saved.filter((o) => o.id !== order.id)]);
      setCurrent(order.id);
      void read().catch(() => undefined);
    } catch (failure) {
      setProblem(explain(failure));
    } finally {
      setBuying(undefined);
    }
  };

  const held = wallet[XLM];
  const order = orders.find((o) => o.id === current);
  const product = order && PRODUCTS.find((p) => p.sku === order.sku);
  return (
    <ShopShell contractId={contractId}>
      <div className="shop-wallet" aria-label="The demo wallet">
        <span className="who">your demo wallet</span>
        <span className="mono">
          {held === undefined
            ? '…'
            : `${money(held, XLM)} · ${money(wallet[sandbox.usdc] ?? 0n, sandbox.usdc)}`}
        </span>
      </div>
      <div className="shop-products">
        {PRODUCTS.map((item) => (
          <article key={item.sku} className="shop-product" data-sku={item.sku}>
            <img src={cover(item)} alt="" />
            <h2>{item.name}</h2>
            <p>{item.blurb}</p>
            <div className="shop-buy">
              <strong className="mono">{money(toUnits(item.price), tokenOf(item))}</strong>
              <Button
                kind="primary"
                small
                action={`buy-${item.sku}`}
                disabled={buying !== undefined}
                onClick={() => void buy(item)}
              >
                {buying === item.sku ? 'Making the order…' : 'Buy'}
              </Button>
            </div>
          </article>
        ))}
      </div>
      {problem && <p className="error">The order could not be made: {problem}</p>}

      {order && product && (
        <OrderCard
          key={order.id}
          sandbox={sandbox}
          order={order}
          product={product}
          invoice={invoices[order.id]}
          refresh={() => read().catch(() => undefined)}
          paidBy={(hash) =>
            keep((saved) => saved.map((o) => (o.id === order.id ? { ...o, paidBy: hash } : o)))
          }
        />
      )}

      {orders.length > 1 && (
        <div className="pub-card shop-orders">
          <h2>Your orders</h2>
          <ul>
            {orders.map((o) => {
              const item = PRODUCTS.find((p) => p.sku === o.sku);
              const invoice = invoices[o.id];
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    className={o.id === current ? 'row row-on' : 'row'}
                    onClick={() => setCurrent(o.id)}
                  >
                    <span className="row-main">
                      <strong>#{invoiceLabel(BigInt(o.id))}</strong>
                      <span>{item?.name ?? o.sku}</span>
                    </span>
                    <OrderChip invoice={invoice} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <p className="pub-foot shop-more">
        The same contract does much more than a shop needs.{' '}
        <a className="link" href="#checkout">
          Open the sandbox
        </a>{' '}
        to play merchant, customer, attester and operator on it.
      </p>
    </ShopShell>
  );
}

function closed(invoice: Invoice): boolean {
  return (
    invoice.status === InvoiceStatus.Cancelled ||
    invoice.status === InvoiceStatus.Expired ||
    (invoice.status === InvoiceStatus.Open &&
      invoice.expires_at !== 0n &&
      Date.now() / 1000 >= Number(invoice.expires_at))
  );
}

function OrderChip({ invoice }: { invoice?: Invoice }) {
  if (!invoice) return <Chip tone="mute">reading</Chip>;
  if (invoice.status === InvoiceStatus.Paid) return <Chip tone="ok">paid</Chip>;
  if (closed(invoice)) return <Chip tone="mute">closed</Chip>;
  return <Chip tone="info">waiting for payment</Chip>;
}

function OrderCard(props: {
  sandbox: Sandbox;
  order: Order;
  product: Product;
  invoice?: Invoice;
  refresh: () => Promise<void>;
  paidBy: (hash: string) => void;
}) {
  const { sandbox, order, product, invoice } = props;
  const id = BigInt(order.id);
  const label = invoiceLabel(id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const elsewhere = usePayingElsewhere(sandbox.contractId, id);
  const token = product.usdc ? sandbox.usdc : XLM;
  const show = (units: bigint) => money(units, token);

  const pay = async () => {
    if (busy || payingElsewhere(sandbox.contractId, id)) return;
    setBusy(true);
    setProblem(null);
    try {
      await payingAlone(sandbox.contractId, id, async (paying) => {
        // The page is a few seconds behind the ledger, so what is left to
        // pay is read again before anything is sent.
        let now: Due;
        try {
          now = await leftToPay(sandbox.berth, id, true);
        } catch {
          throw new Error(UNREADABLE);
        }
        if (now.left === 0n) {
          // Money already waits at the order's drop address, from a payment
          // whose second step did not finish: finish it instead of paying again.
          if (now.open && now.atDrop > 0n && now.due > 0n) {
            paying.sending();
            await sandbox.collect('customer', id, token);
            return;
          }
          throw new Error(whyNot(now, 1n, show) ?? 'Nothing is left to pay on this order.');
        }
        // A plain transfer to the order's drop address, then one call that
        // brings it in. No attester is involved.
        const hash = await sandbox.pay(
          'customer',
          sandbox.berth.dropAddress(id),
          now.left,
          token,
          paying.sending,
        );
        props.paidBy(hash);
        await sandbox.collect('customer', id, token);
      });
    } catch (failure) {
      setProblem(explain(failure));
    } finally {
      await props.refresh();
      setBusy(false);
    }
  };

  const download = () => {
    const blob = new Blob([art(product, `order ${label}, paid on Stellar testnet`)], {
      type: 'image/svg+xml',
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${product.sku}-${label}.svg`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  };

  const paid = invoice?.status === InvoiceStatus.Paid;
  return (
    <div className={paid ? 'pub-card pub-paid shop-order' : 'pub-card shop-order'} data-order={label}>
      <div className="pay-head">
        <div>
          <span className="eyebrow">
            Order #{label} · {product.name}
          </span>
          <div className="pay-amount">{show(toUnits(product.price))}</div>
          <span className="pay-sub">
            {!invoice
              ? 'reading the order from the ledger'
              : paid
                ? 'paid in full'
                : closed(invoice)
                  ? 'this order has closed, do not pay it'
                  : 'to pay'}
          </span>
        </div>
        <div className="pay-status">
          <OrderChip invoice={invoice} />
        </div>
      </div>

      {invoice && !paid && !closed(invoice) && (
        <>
          <div className="shop-pay">
            <Button kind="primary" action="shop-pay" disabled={busy || elsewhere} onClick={() => void pay()}>
              {busy ? 'Paying…' : `Pay ${show(toUnits(product.price))} from the demo wallet`}
            </Button>
            <a className="btn btn-plain" href={`#/pay/${order.address}`} target="_blank" rel="noreferrer">
              Pay with your own wallet or a QR code ↗
            </a>
          </div>
          <p className="hint">
            The order has an address of its own, <span className="mono">{short(order.address, 8, 8)}</span>.
            The demo wallet sends exactly what is due as a plain transfer to the order’s drop address, and the
            contract credits it by itself, with nobody vouching for it.
          </p>
          {elsewhere && <p className="hint">This order is being paid in another tab.</p>}
        </>
      )}
      {problem && <p className="error">{problem}</p>}

      {paid && (
        <div className="shop-done">
          <Button kind="primary" action="shop-download" onClick={download}>
            Download {product.name}
          </Button>
          <a className="link" href={`#/pay/${order.address}`} target="_blank" rel="noreferrer">
            Receipt, checked against the ledger ↗
          </a>
          {order.paidBy && (
            <a className="link" href={NETWORK.explorerTx(order.paidBy)} target="_blank" rel="noreferrer">
              The payment on the ledger ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}
