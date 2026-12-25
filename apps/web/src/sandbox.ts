import { localKeyMaySign } from './places';
import { Buffer } from 'buffer';
import { Keypair, hash } from '@stellar/stellar-sdk';
import {
  Attester,
  Biller,
  audit,
  type AttesterState,
  type AuditReport,
  type BillerRound,
  type BillerState,
  type RoundResult,
} from '@berth/attester';
import {
  TESTNET,
  Berth,
  BerthError,
  GuardianAction,
  guardianKey,
  guardianKeyHash,
  recoverPayload,
  setGuardianPayload,
  guardianProof,
  type GuardianProof,
  upgradePayload,
  type GuardianState,
  type RecoveryState,
  assetContractId,
  assetPaymentOperation,
  codeExists,
  deployBerth,
  ensureAssetContract,
  fromUnits,
  fundWithFriendbot,
  invoiceId,
  invoiceLabel,
  latestLedger,
  nativeToken,
  payToAddress,
  scanContractEvents,
  scanDeposits,
  sendClassic,
  tokenBalance,
  toUnits,
  trustlineOperation,
  uploadWasm,
  type AssetRef,
  AttestOutcome,
  type Account,
  type Config,
  type DecodedEvent,
  type EventRef,
  type Invoice,
  type Rule,
  type Subscription,
} from '@berth/sdk';
import { labelToken } from './tokens';
import wasmUrl from '../../../packages/cli/wasm/berth.wasm?url';
import dropWasmUrl from '../../../packages/cli/wasm/berth_drop.wasm?url';

export const NETWORK = TESTNET;
// Everything that reads this constant may sign with keys made in the browser; it is the test network or nothing.
localKeyMaySign(NETWORK);
export const XLM = nativeToken(NETWORK);
/** The code of the sandbox's own stablecoin. It is a test asset, not Circle's USDC. */
export const USDC_CODE = 'USDC';
/** What the customer wallet starts with. */
export const USDC_START = toUnits('1000');

/** The merchant's first account: accounts are opened in a fixed order when the sandbox is made. */
export const MERCHANT_ACCOUNT = 1n;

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

/** The wallets with a trustline to the test USDC. The others hold XLM only. */
export const USDC_HOLDERS: readonly Role[] = ['customer', 'merchant', 'partner', 'admin'];

interface Saved {
  contractId: string;
  startLedger: number;
  secrets: Record<Role, string>;
  /** The key that issues the sandbox's test USDC. It plays no role in the contract. */
  issuerSecret: string;
  auto: { attesterA: boolean; attesterB: boolean };
}

const KEY_FAMILY = 'berth.sandbox.';
/** The version changes whenever what is saved changes, so an older sandbox is never misread. */
export const KEY = `${KEY_FAMILY}v4`;

/** The plan the sandbox's merchant bills, and whether its biller runs by itself. */
export interface BillingSetup {
  /** As typed, e.g. `3`. */
  price: string;
  /** Seconds. */
  period: number;
  token: string;
  on: boolean;
}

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
  /** `balances` is by token, for every token of the sandbox. */
  accounts: { id: bigint; owner: string; balances: Record<string, bigint>; rule?: Rule }[];
  /** `name` is `payer/number`: `3/1` is the first subscription of account 3. */
  subscriptions: (Subscription & { payer: bigint; number: number; name: string; chargeable: bigint })[];
  /** `number` names the invoice: `1-2` is the second invoice of account 1. */
  invoices: (Invoice & { id: bigint; number: string; address: string })[];
  report: AuditReport;
  events: DecodedEvent[];
  /** By token. Only wallets that can hold a token have an entry for it. */
  wallets: Record<Role, Record<string, bigint>>;
  /** The guardian key, when one is set. */
  guardian?: GuardianState;
  /** A change of admin the guardian has started. */
  recovery?: RecoveryState;
  /** False for a sandbox whose contract was deployed before guardian keys existed. */
  guardianKnown: boolean;
}

/** How many ledgers the sandbox's guardian makes a recovery wait: long enough to watch, short enough to finish. */
export const GUARDIAN_DELAY = 4;

/**
 * A private Berth deployment on testnet that lives in this browser. The
 * page creates seven keys, funds them from the faucet, deploys the
 * contract, issues a test stablecoin and plays every role itself. Nothing leaves the browser except
 * transactions to the public test network.
 */
export class Sandbox {
  readonly keys: Record<Role, Keypair>;
  readonly berth: Berth;
  /** The sandbox's test USDC as a classic asset. */
  readonly usdcAsset: AssetRef;
  /** The contract of the test USDC, which is what Berth and wallets call. */
  readonly usdc: string;
  /** Every token the sandbox offers, XLM first. */
  readonly tokens: string[];
  readonly attesters: Record<'attesterA' | 'attesterB', Attester>;
  private queues = new Map<Role, Promise<unknown>>();
  attesterLog: { at: number; who: Role; line: string }[] = [];
  billerLog: { at: number; line: string }[] = [];

  private constructor(private saved: Saved) {
    this.keys = Object.fromEntries(
      ROLES.map((role) => [role, Keypair.fromSecret(saved.secrets[role])]),
    ) as Record<Role, Keypair>;
    this.berth = new Berth({ contractId: saved.contractId, network: NETWORK });
    this.usdcAsset = { code: USDC_CODE, issuer: Keypair.fromSecret(saved.issuerSecret).publicKey() };
    this.usdc = assetContractId(NETWORK, this.usdcAsset);
    this.tokens = [XLM, this.usdc];
    labelToken(this.usdc, { name: USDC_CODE, issuer: this.usdcAsset.issuer, sandbox: true });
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

  private static loaded: Sandbox | null = null;

  /** The sandbox saved in this browser, if there is one. The same object every time. */
  static load(): Sandbox | null {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw) as Saved;
      if (Sandbox.loaded?.contractId !== saved.contractId) Sandbox.loaded = new Sandbox(saved);
      return Sandbox.loaded;
    } catch {
      return null;
    }
  }

  static forget(): void {
    Sandbox.loaded = null;
    // Sandboxes saved by earlier versions of this page go too.
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(KEY_FAMILY)) localStorage.removeItem(key);
    }
  }

  /** Builds a fresh sandbox, reporting progress through `onSteps`. */
  static async create(onSteps: (steps: SetupStep[]) => void): Promise<Sandbox> {
    const steps: SetupStep[] = [
      { title: 'Create seven keys in this browser', state: 'waiting' },
      { title: 'Fund them from the testnet faucet', state: 'waiting' },
      { title: 'Deploy the contract and issue test USDC', state: 'waiting' },
      { title: 'Open accounts for the merchant, the customer and the partner', state: 'waiting' },
    ];
    const mark = (index: number, state: SetupStep['state'], detail?: string) => {
      steps[index] = { ...steps[index]!, state, detail: detail ?? steps[index]!.detail };
      onSteps([...steps]);
    };

    mark(0, 'running');
    const keys = Object.fromEntries(ROLES.map((role) => [role, Keypair.random()])) as Record<Role, Keypair>;
    const issuer = Keypair.random();
    mark(
      0,
      'done',
      'operator, two attesters, a merchant, a customer, a partner and the issuer of the test USDC',
    );

    mark(1, 'running');
    await Promise.all(
      [...ROLES.map((role) => keys[role]), issuer].map((key) => fundWithFriendbot(NETWORK, key.publicKey())),
    );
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
    const deployContract = async () => {
      try {
        return await deploy();
      } catch {
        // The code is not on the network (any more). Upload it, then deploy.
        mark(2, 'running', 'uploading the contract code first');
        await uploadWasm({ network: NETWORK, deployer: keys.admin, wasm });
        return deploy();
      }
    };
    // The test USDC: a classic asset of the sandbox's own issuer. One
    // transaction opens the trustlines and pays the customer its starting
    // balance; the issuer pays its fee and the wallets only sign, so it runs
    // beside the deployment, as does the asset's contract, which the partner
    // pays for. Three transactions from three keys, in the same ledgers.
    const usdc: AssetRef = { code: USDC_CODE, issuer: issuer.publicKey() };
    const holders = USDC_HOLDERS.map((role) => keys[role]);
    // The code of the drop contract is the same for every deployment, so it
    // is almost always on the network already. If not, an attester's key
    // pays for it while the operator deploys.
    const dropWasm = new Uint8Array(await (await fetch(dropWasmUrl)).arrayBuffer());
    const dropHash = Buffer.from(hash(Buffer.from(dropWasm))).toString('hex');
    const dropCode = async () => {
      if (!(await codeExists(NETWORK, dropHash))) {
        await uploadWasm({ network: NETWORK, deployer: keys.attesterA, wasm: dropWasm });
      }
    };
    const [deployed] = await Promise.all([
      deployContract(),
      dropCode(),
      sendClassic({
        network: NETWORK,
        signers: [issuer, ...holders],
        operations: [
          ...holders.map((holder) => trustlineOperation(usdc, holder.publicKey())),
          assetPaymentOperation({ asset: usdc, to: keys.customer.publicKey(), amount: USDC_START }),
        ],
      }),
      ensureAssetContract({ network: NETWORK, source: keys.partner, asset: usdc }),
    ]);
    mark(2, 'done', `${deployed.contractId} · 1,000 test USDC in the customer wallet`);

    mark(3, 'running');
    const saved: Saved = {
      contractId: deployed.contractId,
      startLedger,
      secrets: Object.fromEntries(ROLES.map((role) => [role, keys[role].secret()])) as Record<Role, string>,
      issuerSecret: issuer.secret(),
      auto: { attesterA: true, attesterB: true },
    };
    const sandbox = new Sandbox(saved);
    // Account ids are handed out in order, one per ledger. Meanwhile the
    // operator turns drop addresses on.
    const drops = sandbox.as('admin').setDropCode(dropHash);
    await sandbox.as('merchant').openAccount();
    await sandbox.as('customer').openAccount();
    await sandbox.as('partner').openAccount();
    await drops;
    mark(3, 'done', 'accounts 1, 2 and 3, and drop addresses turned on');
    localStorage.setItem(KEY, JSON.stringify(saved));
    Sandbox.loaded = sandbox;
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

  /**
   * A plain token transfer from one of the wallets, as any wallet does it.
   * `sending` is called right before the transfer is handed to the network.
   */
  pay(from: Role, to: string, amount: bigint, token: string, sending?: () => void): Promise<string> {
    return this.queue(from, () =>
      payToAddress({ network: NETWORK, signer: this.keys[from], token, to, amount, sending }),
    );
  }

  /**
   * Brings in what waits at the drop address of `id`. Anyone may; here one
   * of the wallets pays for the transaction. Returns the hash, or undefined
   * when somebody else collected first.
   */
  collect(as: Role, id: bigint, token: string): Promise<string | undefined> {
    return this.queue(as, async () => {
      try {
        return (await this.as(as).collect(id, token)).hash;
      } catch (error) {
        if ((error as { errorName?: string }).errorName === 'NothingToCollect') return undefined;
        throw error;
      }
    });
  }

  /**
   * Pays the drop address of `id` with a plain transfer and collects it
   * right away, which credits it with no attester involved.
   */
  async payDrop(
    from: Role,
    id: bigint,
    amount: bigint,
    token: string,
    sending?: () => void,
  ): Promise<string> {
    const hash = await this.pay(from, this.berth.dropAddress(id), amount, token, sending);
    await this.collect(from, id, token);
    return hash;
  }

  /** One pass of an attester. */
  attest(who: 'attesterA' | 'attesterB', rescan = false): Promise<RoundResult> {
    return this.queue(who, () => this.attesters[who].round({ rescan }));
  }

  /** The merchant's plan as last set in this browser. */
  get billing(): BillingSetup {
    const fallback: BillingSetup = { price: '3', period: 120, token: XLM, on: false };
    try {
      const raw = localStorage.getItem(`${KEY}.billing`);
      const saved = raw ? (JSON.parse(raw) as Partial<BillingSetup>) : {};
      const setup = { ...fallback, ...saved };
      return this.tokens.includes(setup.token) ? setup : { ...setup, token: XLM };
    } catch {
      return fallback;
    }
  }

  setBilling(change: Partial<BillingSetup>): void {
    localStorage.setItem(`${KEY}.billing`, JSON.stringify({ ...this.billing, ...change }));
  }

  /**
   * One pass of the biller, as the merchant: every subscription to
   * `merchant` that fits the plan is charged the price of its current
   * period, unless that period is paid already. Returns undefined when the
   * plan has no valid price.
   */
  bill(merchant: bigint): Promise<BillerRound | undefined> {
    const setup = this.billing;
    let price: bigint;
    try {
      price = toUnits(setup.price);
    } catch {
      return Promise.resolve(undefined);
    }
    if (price <= 0n) return Promise.resolve(undefined);
    const biller = new Biller({
      berth: this.as('merchant'),
      rpcUrl: NETWORK.rpcUrl,
      merchant,
      plans: [{ name: 'plan', token: setup.token, price, periodSeconds: setup.period }],
      startLedger: this.saved.startLedger,
      store: {
        load: () => {
          const raw = localStorage.getItem(`${KEY}.biller`);
          return raw ? (JSON.parse(raw) as Partial<BillerState>) : undefined;
        },
        save: (state) => localStorage.setItem(`${KEY}.biller`, JSON.stringify(state)),
      },
      show: (amount, token) => `${fromUnits(amount)} ${token === XLM ? 'XLM' : USDC_CODE}`,
      log: (line) => {
        // A whole transaction hash does not fit a narrow panel; its start names it.
        const brief = line.replace(/\b([0-9a-f]{8})[0-9a-f]{56}\b/, '$1…');
        this.billerLog = [{ at: Date.now(), line: brief }, ...this.billerLog].slice(0, 40);
      },
    });
    return this.queue('merchant', () => biller.round());
  }

  /** An attester reports a deposit of 1,000 XLM that never happened. */
  async forge(
    who: 'attesterA' | 'attesterB',
    toAccount: bigint,
  ): Promise<{ hash: string; outcome: AttestOutcome; event: EventRef }> {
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
    // A false claim that waits has no deposit to be listed with. It is kept
    // here so that it can still be rejected after a change of tab or a reload.
    if (sent.value === AttestOutcome.Pending) this.keepForged([...this.forgedWaiting(), claim.event]);
    return { hash: sent.hash, outcome: sent.value, event: claim.event };
  }

  /** The false claims made with `forge` that were last seen waiting in the challenge window. */
  forgedWaiting(): EventRef[] {
    try {
      const kept = JSON.parse(localStorage.getItem(`${KEY}.forged`) ?? '[]') as (Omit<EventRef, 'tx_hash'> & {
        tx_hash: string;
      })[];
      return kept.map((one) => ({ ...one, tx_hash: Buffer.from(one.tx_hash, 'hex') }));
    } catch {
      return [];
    }
  }

  /** Forgets one false claim: it was rejected, or it no longer waits. */
  forgedDone(event: EventRef): void {
    const hash = event.tx_hash.toString('hex');
    this.keepForged(this.forgedWaiting().filter((one) => one.tx_hash.toString('hex') !== hash));
  }

  private keepForged(events: EventRef[]): void {
    localStorage.setItem(
      `${KEY}.forged`,
      JSON.stringify(events.map((one) => ({ ...one, tx_hash: one.tx_hash.toString('hex') }))),
    );
  }

  // ---- guardian key ------------------------------------------------------

  /** The seed of this sandbox's guardian key, kept in this browser like its other keys. */
  private guardianSeed(make = false): Uint8Array | undefined {
    const name = `${KEY}.guardian.${this.contractId}`;
    const stored = localStorage.getItem(name);
    if (stored && /^[0-9a-f]{64}$/.test(stored)) return Uint8Array.from(Buffer.from(stored, 'hex'));
    if (!make) return undefined;
    const fresh = guardianKey();
    localStorage.setItem(name, Buffer.from(fresh.seed).toString('hex'));
    return fresh.seed;
  }

  /** The guardian's word on an action now, made with the key this browser holds. */
  private async guardianSigns(action: GuardianAction, payload: Uint8Array): Promise<GuardianProof> {
    const seed = this.guardianSeed();
    if (!seed) throw new Error('this browser does not hold the guardian key of this sandbox');
    return guardianProof(seed, await this.berth.guardianMessage(action, payload));
  }

  /** The operator puts a guardian key in. The key is made here and never leaves the browser. */
  setGuardian(): Promise<string> {
    return this.queue('admin', async () => {
      const key = guardianKey(this.guardianSeed(true));
      return (await this.as('admin').setGuardian(key.publicKey, GUARDIAN_DELAY)).hash;
    });
  }

  /** The operator takes the guardian key away, which the guardian has to sign too. */
  removeGuardian(): Promise<string> {
    return this.queue('admin', async () => {
      const signature = await this.guardianSigns(GuardianAction.SetGuardian, setGuardianPayload(null, 0));
      return (await this.as('admin').setGuardian(null, 0, signature)).hash;
    });
  }

  /**
   * What a thief with the operator's key would try: replace the code with
   * the operator's signature alone. Gives the contract's refusal in words;
   * fails if the contract let it through.
   */
  takeover(): Promise<string> {
    return this.queue('admin', async () => {
      // With no guardian set the contract would not refuse: the operator key alone is then
      // enough, and this call would replace the sandbox's code for real. Asked of the ledger
      // right before sending, since the page may show a key that was removed a moment ago.
      if ((await this.berth.guardian()) === undefined) {
        throw new Error('no guardian key is set any more, so there is nothing for the contract to refuse');
      }
      const other = (await this.berth.dropCode()) ?? '00'.repeat(32);
      try {
        await this.as('admin').upgrade(other);
      } catch (error) {
        if (error instanceof BerthError && error.errorName === 'GuardianSignatureNeeded') {
          return 'Refused by the contract: the guardian key has not signed (GuardianSignatureNeeded).';
        }
        throw error;
      }
      throw new Error('the contract replaced its code on the operator key alone');
    });
  }

  /**
   * The guardian signs for an admin and a bystander sends it. The sandbox
   * names the operator it already has, so that the rest of the page keeps
   * working; a real recovery names a new key.
   */
  startRecovery(): Promise<string> {
    return this.queue('partner', async () => {
      const admin = this.address('admin');
      const signature = await this.guardianSigns(GuardianAction.Recover, recoverPayload(admin));
      return (await this.as('partner').startRecovery(admin, signature)).hash;
    });
  }

  /** Completes the recovery once its delay has passed. Sent by a bystander. */
  finishRecovery(): Promise<string> {
    return this.queue('partner', async () => (await this.as('partner').finishRecovery()).hash);
  }

  /** The operator replaces the code with the same code, signed by the guardian too: the way that works. */
  upgradeWithGuardian(): Promise<string> {
    return this.queue('admin', async () => {
      const code = Buffer.from(hash(Buffer.from(await (await fetch(wasmUrl)).arrayBuffer()))).toString('hex');
      const signature = await this.guardianSigns(GuardianAction.Upgrade, upgradePayload(code));
      return (await this.as('admin').upgrade(code, signature)).hash;
    });
  }

  /** True when this browser holds the guardian key the contract names. */
  holdsGuardian(keyHash?: string): boolean {
    const seed = this.guardianSeed();
    if (seed === undefined) return false;
    if (keyHash === undefined) return true;
    // Making the key from its seed takes a moment, so its hash is worked out once per seed.
    const tag = Buffer.from(seed).toString('hex');
    if (this.heldHash?.seed !== tag) {
      this.heldHash = { seed: tag, hash: guardianKeyHash(guardianKey(seed).publicKey) };
    }
    return this.heldHash.hash === keyHash;
  }
  private heldHash?: { seed: string; hash: string };

  async snapshot(): Promise<Snapshot> {
    const w = this.berth;
    const [config, attesters, paused, accountCount, ledger, guard] = await Promise.all([
      w.config(),
      w.attesters(),
      w.paused(),
      w.accountCount(),
      latestLedger(NETWORK),
      // A contract deployed before guardian keys existed has no such question to answer.
      Promise.all([w.guardian(), w.recovery()]).then(
        ([guardian, recovery]) => ({ guardian, recovery, known: true }),
        () => ({ guardian: undefined, recovery: undefined, known: false }),
      ),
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
          const [account, rule, ...balances] = await Promise.all([
            w.account(id),
            w.rule(id),
            ...this.tokens.map((token) => w.balance(id, token)),
          ]);
          // The house account has no entry of its own: it belongs to the admin.
          return {
            id,
            owner: (account as Account | undefined)?.owner ?? this.address('admin'),
            balances: Object.fromEntries(this.tokens.map((token, i) => [token, balances[i]!])),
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
      audit({ berth: w, tokens: this.tokens, startLedger: this.startLedger }),
      scanContractEvents({
        rpcUrl: NETWORK.rpcUrl,
        contractId: this.contractId,
        startLedger: this.startLedger,
      }),
      Promise.all(
        ROLES.map(async (role) => {
          // A wallet without a trustline cannot hold the test USDC, and asking for its balance fails.
          const held = this.tokens.filter((token) => token === XLM || USDC_HOLDERS.includes(role));
          const amounts = await Promise.all(
            held.map((token) => tokenBalance(NETWORK, token, this.address(role))),
          );
          return Object.fromEntries(held.map((token, i) => [token, amounts[i]!]));
        }),
      ),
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
      wallets: Object.fromEntries(ROLES.map((role, i) => [role, wallets[i]!])) as Snapshot['wallets'],
      guardian: guard.guardian,
      recovery: guard.recovery,
      guardianKnown: guard.known,
    };
  }
}
