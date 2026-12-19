import { Buffer } from 'buffer';
import { Keypair, hash } from '@stellar/stellar-sdk';
import { Attester, audit, type AttesterState, type AuditReport, type RoundResult } from '@berth/attester';
import {
  TESTNET,
  Berth,
  deployBerth,
  fundWithFriendbot,
  invoiceId,
  invoiceLabel,
  latestLedger,
  nativeToken,
  payToAddress,
  scanContractEvents,
  scanDeposits,
  tokenBalance,
  uploadWasm,
  type Account,
  type Config,
  type DecodedEvent,
  type Invoice,
  type Rule,
  type Subscription,
} from '@berth/sdk';
import wasmUrl from '../../../packages/cli/wasm/berth.wasm?url';

export const NETWORK = TESTNET;
export const XLM = nativeToken(NETWORK);

export const ROLES = ['admin', 'attesterA', 'attesterB', 'merchant', 'customer', 'partner'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Operator',
  attesterA: 'Attester A',
  attesterB: 'Attester B',
  merchant: 'Merchant',
  customer: 'Customer',
  partner: 'Partner',
};

interface Saved {
  contractId: string;
  startLedger: number;
  secrets: Record<Role, string>;
  auto: { attesterA: boolean; attesterB: boolean };
}

const KEY = 'berth.sandbox.v3';

export interface SetupStep {
  title: string;
  state: 'waiting' | 'running' | 'done';
  detail?: string;
}

/** Everything the page shows, read in one pass. */
export interface Snapshot {
  at: number;
  ledger: number;
  config: Config;
  attesters: string[];
  paused: boolean;
  accounts: { id: bigint; owner: string; balance: bigint; rule?: Rule }[];
  /** `name` is `payer/number`: `3/1` is the first subscription of account 3. */
  subscriptions: (Subscription & { payer: bigint; number: number; name: string; chargeable: bigint })[];
  /** `number` names the invoice: `1-2` is the second invoice of account 1. */
  invoices: (Invoice & { id: bigint; number: string; address: string })[];
  report: AuditReport;
  events: DecodedEvent[];
  wallets: Record<Role, bigint>;
}

/**
 * A private Berth deployment on testnet that lives in this browser. The
 * page creates six keys, funds them from the faucet, deploys the
 * contract and plays every role itself. Nothing leaves the browser except
 * transactions to the public test network.
 */
export class Sandbox {
  readonly keys: Record<Role, Keypair>;
  readonly berth: Berth;
  readonly attesters: Record<'attesterA' | 'attesterB', Attester>;
  private queues = new Map<Role, Promise<unknown>>();
  attesterLog: { at: number; who: Role; line: string }[] = [];

  private constructor(private saved: Saved) {
    this.keys = Object.fromEntries(
      ROLES.map((role) => [role, Keypair.fromSecret(saved.secrets[role])]),
    ) as Record<Role, Keypair>;
    this.berth = new Berth({ contractId: saved.contractId, network: NETWORK });
    const make = (who: 'attesterA' | 'attesterB') =>
      new Attester({
        berth: this.berth.as(this.keys[who]),
        startLedger: saved.startLedger,
        store: {
          load: () => {
            const raw = localStorage.getItem(`${KEY}.${who}`);
            return raw ? (JSON.parse(raw) as Partial<AttesterState>) : undefined;
          },
          save: (state) => localStorage.setItem(`${KEY}.${who}`, JSON.stringify(state)),
        },
        log: (line) => {
          this.attesterLog = [{ at: Date.now(), who, line }, ...this.attesterLog].slice(0, 80);
        },
      });
    this.attesters = { attesterA: make('attesterA'), attesterB: make('attesterB') };
  }

  get contractId(): string {
    return this.saved.contractId;
  }

  get startLedger(): number {
    return this.saved.startLedger;
  }

  get auto(): Saved['auto'] {
    return this.saved.auto;
  }

  setAuto(who: 'attesterA' | 'attesterB', on: boolean): void {
    this.saved = { ...this.saved, auto: { ...this.saved.auto, [who]: on } };
    localStorage.setItem(KEY, JSON.stringify(this.saved));
  }

  address(role: Role): string {
    return this.keys[role].publicKey();
  }

  /** Who an address belongs to, if it is one of the sandbox's keys. */
  roleOf(address: string): Role | undefined {
    return ROLES.find((role) => this.address(role) === address);
  }

  static load(): Sandbox | null {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? new Sandbox(JSON.parse(raw) as Saved) : null;
    } catch {
      return null;
    }
  }

  static forget(): void {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(KEY)) localStorage.removeItem(key);
    }
  }

  /** Builds a fresh sandbox, reporting progress through `onSteps`. */
  static async create(onSteps: (steps: SetupStep[]) => void): Promise<Sandbox> {
    const steps: SetupStep[] = [
      { title: 'Create six keys in this browser', state: 'waiting' },
      { title: 'Fund them from the testnet faucet', state: 'waiting' },
      { title: 'Deploy the contract', state: 'waiting' },
      { title: 'Open accounts for the merchant, the customer and the partner', state: 'waiting' },
    ];
    const mark = (index: number, state: SetupStep['state'], detail?: string) => {
      steps[index] = { ...steps[index]!, state, detail: detail ?? steps[index]!.detail };
      onSteps([...steps]);
    };

    mark(0, 'running');
    const keys = Object.fromEntries(ROLES.map((role) => [role, Keypair.random()])) as Record<Role, Keypair>;
    mark(0, 'done', 'operator, two attesters, a merchant, a customer and a partner');

    mark(1, 'running');
    await Promise.all(ROLES.map((role) => fundWithFriendbot(NETWORK, keys[role].publicKey())));
    mark(1, 'done', '10,000 test XLM each');

    mark(2, 'running');
    const wasm = new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
    const wasmHash = Buffer.from(hash(Buffer.from(wasm))).toString('hex');
    const startLedger = await latestLedger(NETWORK);
    const deploy = () =>
      deployBerth({
        network: NETWORK,
        deployer: keys.admin,
        wasmHash,
        admin: keys.admin.publicKey(),
        attesters: [keys.attesterA.publicKey(), keys.attesterB.publicKey()],
        config: { threshold: 1, fee_bps: 100 },
      });
    let deployed: { contractId: string };
    try {
      deployed = await deploy();
    } catch {
      // The code is not on the network (any more). Upload it, then deploy.
      mark(2, 'running', 'uploading the contract code first');
      await uploadWasm({ network: NETWORK, deployer: keys.admin, wasm });
      deployed = await deploy();
    }
    mark(2, 'done', deployed.contractId);

    mark(3, 'running');
    const saved: Saved = {
      contractId: deployed.contractId,
      startLedger,
      secrets: Object.fromEntries(ROLES.map((role) => [role, keys[role].secret()])) as Record<Role, string>,
      auto: { attesterA: true, attesterB: true },
    };
    const sandbox = new Sandbox(saved);
    // Account ids are handed out in order, one per ledger.
    await sandbox.as('merchant').openAccount();
    await sandbox.as('customer').openAccount();
    await sandbox.as('partner').openAccount();
    mark(3, 'done', 'accounts 1, 2 and 3');
    localStorage.setItem(KEY, JSON.stringify(saved));
    return sandbox;
  }

  /** The deployment, signing as one of the roles. */
  as(role: Role): Berth {
    return this.berth.as(this.keys[role]);
  }

  /**
   * Runs `work` after everything already queued for the same key. Two
   * transactions from one key cannot be in flight at once.
   */
  queue<T>(role: Role, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(role) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.queues.set(
      role,
      next.catch(() => undefined),
    );
    return next;
  }

  /**
   * Changes some settings as the operator. The current settings are read
   * first, so a change never overwrites one made a moment ago.
   */
  configure(change: Partial<Config>): Promise<string> {
    return this.queue('admin', async () => {
      const current = await this.berth.config();
      return (await this.as('admin').setConfig({ ...current, ...change })).hash;
    });
  }

  /** A plain token transfer from one of the wallets, as any wallet does it. */
  pay(from: Role, to: string, amount: bigint): Promise<string> {
    return this.queue(from, () =>
      payToAddress({ network: NETWORK, signer: this.keys[from], token: XLM, to, amount }),
    );
  }

  /** One pass of an attester. */
  attest(who: 'attesterA' | 'attesterB', rescan = false): Promise<RoundResult> {
    return this.queue(who, () => this.attesters[who].round({ rescan }));
  }

  /** An attester reports a deposit of 1,000 XLM that never happened. */
  async forge(who: 'attesterA' | 'attesterB', toAccount: bigint): Promise<string> {
    const scan = await scanDeposits({
      rpcUrl: NETWORK.rpcUrl,
      contractId: this.contractId,
      startLedger: this.startLedger,
    });
    const real = scan.deposits[0];
    const ledger = real?.event.ledger ?? this.startLedger;
    const claim = {
      event: {
        ledger,
        tx_hash: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
        op_index: 0,
        event_index: 0,
      },
      token: XLM,
      id: toAccount,
      amount: 10_000_000_000n,
      from: undefined,
    };
    const sent = await this.queue(who, () => this.as(who).attest(claim));
    return sent.hash;
  }

  async snapshot(): Promise<Snapshot> {
    const w = this.berth;
    const [config, attesters, paused, accountCount, ledger] = await Promise.all([
      w.config(),
      w.attesters(),
      w.paused(),
      w.accountCount(),
      latestLedger(NETWORK),
    ]);
    const ids = Array.from({ length: Number(accountCount) + 1 }, (_, i) => BigInt(i));
    // Every account numbers its own invoices from 1.
    const counts = await Promise.all(ids.map((id) => w.invoiceCount(id)));
    const invoiceIds = ids.flatMap((account, i) =>
      Array.from({ length: Number(counts[i]) }, (_, n) => invoiceId(account, BigInt(n + 1))),
    );
    const subCounts = await Promise.all(ids.map((id) => w.subscriptionCount(id)));
    const subIds = ids.flatMap((payer, i) =>
      Array.from({ length: subCounts[i]! }, (_, n) => ({ payer, number: n + 1 })),
    );
    const [accounts, subscriptions, invoices, report, events, wallets] = await Promise.all([
      Promise.all(
        ids.map(async (id) => {
          const [account, balance, rule] = await Promise.all([w.account(id), w.balance(id, XLM), w.rule(id)]);
          // The house account has no entry of its own: it belongs to the admin.
          return {
            id,
            owner: (account as Account | undefined)?.owner ?? this.address('admin'),
            balance,
            rule,
          };
        }),
      ),
      Promise.all(
        subIds.map(async ({ payer, number }) => {
          const [subscription, chargeable] = await Promise.all([
            w.subscription(payer, number),
            w.chargeable(payer, number).catch(() => 0n),
          ]);
          return { ...subscription!, payer, number, name: `${payer}/${number}`, chargeable };
        }),
      ),
      Promise.all(
        invoiceIds.map(async (id) => {
          return { ...(await w.invoice(id))!, id, number: invoiceLabel(id), address: w.addressOf(id) };
        }),
      ),
      audit({ berth: w, tokens: [XLM], startLedger: this.startLedger }),
      scanContractEvents({
        rpcUrl: NETWORK.rpcUrl,
        contractId: this.contractId,
        startLedger: this.startLedger,
      }),
      Promise.all(ROLES.map((role) => tokenBalance(NETWORK, XLM, this.address(role)))),
    ]);
    return {
      at: Date.now(),
      ledger,
      config,
      attesters,
      paused,
      accounts,
      invoices,
      subscriptions,
      report,
      events: events.decoded.reverse(),
      wallets: Object.fromEntries(ROLES.map((role, i) => [role, wallets[i]!])) as Record<Role, bigint>,
    };
  }
}
