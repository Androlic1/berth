import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  MAINNET,
  TESTNET,
  Berth,
  assetToken,
  fromUnits,
  guardianKey,
  invoiceId,
  invoiceLabel,
  isDepositAddress,
  isInvoiceId,
  nativeToken,
  parseDepositAddress,
  toUnits,
  type GuardianKey,
  type Network,
} from '@berth/sdk';

/** A mistake in how the command was used, shown without a stack trace. */
export class UsageError extends Error {}

export interface Flags {
  [name: string]: string | boolean | string[] | undefined;
}

const USDC_ISSUER: Record<string, string> = {
  testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  mainnet: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
};

/**
 * Everything a command needs: the network, the contract, keys and output.
 *
 * Settings come from flags first, then the environment, then the file
 * `.berth/config.json` in the working directory, which `berth deploy` and
 * `berth use` write. Keys live in `.berth/keys/`, one file per name.
 */
export class Context {
  readonly dir: string;
  readonly json: boolean;
  private saved: { network?: string; contract?: string; rpcUrl?: string };

  constructor(
    readonly flags: Flags,
    readonly env: NodeJS.ProcessEnv = process.env,
    readonly out: (line: string) => void = console.log,
  ) {
    this.dir = str(flags.dir) ?? env.BERTH_DIR ?? '.berth';
    this.json = flags.json === true;
    const file = join(this.dir, 'config.json');
    let saved: unknown = {};
    if (existsSync(file)) {
      try {
        saved = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        saved = undefined;
      }
      if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
        throw new UsageError(
          `${file} is not a settings file: mend it, or delete it and run "berth use <contract>"`,
        );
      }
    }
    this.saved = saved as typeof this.saved;
  }

  get network(): Network {
    const name = str(this.flags.network) ?? this.env.BERTH_NETWORK ?? this.saved.network ?? 'testnet';
    const base = name === 'testnet' ? TESTNET : name === 'mainnet' ? MAINNET : undefined;
    if (!base) throw new UsageError(`unknown network "${name}", use testnet or mainnet`);
    const rpcUrl = str(this.flags['rpc-url']) ?? this.env.BERTH_RPC_URL ?? this.saved.rpcUrl;
    return rpcUrl ? { ...base, rpcUrl } : base;
  }

  get contractId(): string {
    const id = str(this.flags.contract) ?? this.env.BERTH_CONTRACT ?? this.saved.contract;
    if (!id) {
      throw new UsageError(
        'no contract chosen: pass --contract C..., set BERTH_CONTRACT, or run "berth deploy" or "berth use C..."',
      );
    }
    if (!StrKey.isValidContract(id)) throw new UsageError(`not a contract address: ${id}`);
    return id;
  }

  /** The deployment, read-only. */
  get berth(): Berth {
    return new Berth({ contractId: this.contractId, network: this.network });
  }

  /** The deployment, signing with the key chosen by --as or BERTH_SECRET. */
  get signing(): Berth {
    return this.berth.as(this.signer()).withMaxFee(this.maxFee);
  }

  /** The most one call may pay the network, in stroops, from --max-fee or BERTH_MAX_FEE. */
  get maxFee(): bigint | undefined {
    const given = str(this.flags['max-fee']) ?? this.env.BERTH_MAX_FEE;
    if (given === undefined || given === '') return undefined;
    let stroops: bigint;
    try {
      stroops = toUnits(given, 7);
    } catch {
      throw new UsageError(`--max-fee: not an amount of XLM: ${given}`);
    }
    if (stroops <= 0n) throw new UsageError('--max-fee must be more than zero');
    return stroops;
  }

  saveConfig(contract: string): void {
    mkdirSync(this.dir, { recursive: true });
    this.saved = { ...this.saved, network: this.network.name, contract };
    writeFileSync(join(this.dir, 'config.json'), JSON.stringify(this.saved, null, 2) + '\n');
  }

  // ---- keys ----------------------------------------------------------------

  keyFile(name: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new UsageError(`not a usable key name: ${name}`);
    return join(this.dir, 'keys', `${name}.secret`);
  }

  hasKey(name: string): boolean {
    return /^[A-Za-z0-9_-]+$/.test(name) && existsSync(this.keyFile(name));
  }

  loadKey(name: string): Keypair {
    if (!this.hasKey(name)) {
      throw new UsageError(`no key named "${name}", create it with "berth key new ${name}"`);
    }
    try {
      return Keypair.fromSecret(readFileSync(this.keyFile(name), 'utf8').trim());
    } catch {
      throw new UsageError(`${this.keyFile(name)} does not hold a secret key (S...)`);
    }
  }

  newKey(name: string): Keypair {
    if (this.hasKey(name)) throw new UsageError(`a key named "${name}" already exists`);
    const pair = Keypair.random();
    mkdirSync(join(this.dir, 'keys'), { recursive: true });
    writeFileSync(this.keyFile(name), pair.secret() + '\n', { mode: 0o600 });
    return pair;
  }

  // ---- guardian keys ------------------------------------------------------

  guardianFile(name: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new UsageError(`not a usable key name: ${name}`);
    return join(this.dir, 'keys', `${name}.guardian`);
  }

  /** The 32-byte seed of a stored guardian key. */
  loadGuardian(name: string): GuardianKey {
    const file = this.guardianFile(name);
    if (!existsSync(file)) {
      throw new UsageError(`no guardian key named "${name}", create it with "berth guardian new ${name}"`);
    }
    const text = readFileSync(file, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(text)) throw new UsageError(`${file} does not hold a guardian key`);
    return guardianKey(Uint8Array.from(Buffer.from(text, 'hex')));
  }

  newGuardian(name: string): GuardianKey {
    const file = this.guardianFile(name);
    if (existsSync(file)) throw new UsageError(`a guardian key named "${name}" already exists`);
    const key = guardianKey();
    mkdirSync(join(this.dir, 'keys'), { recursive: true });
    writeFileSync(file, Buffer.from(key.seed).toString('hex') + '\n', { mode: 0o600 });
    return key;
  }

  signer(): Keypair {
    const name = str(this.flags.as);
    if (name) return this.loadKey(name);
    if (this.env.BERTH_SECRET) {
      try {
        return Keypair.fromSecret(this.env.BERTH_SECRET.trim());
      } catch {
        throw new UsageError('BERTH_SECRET is not a secret key (S...)');
      }
    }
    throw new UsageError('this command signs a transaction: pass --as <key name> or set BERTH_SECRET');
  }

  /** A public address from a G... or C... string or the name of a stored key. */
  address(value: string): string {
    if (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value)) return value;
    if (this.hasKey(value)) return this.loadKey(value).publicKey();
    throw new UsageError(`"${value}" is neither an address nor the name of a stored key`);
  }

  /** Where a payment goes: any address, a key name, or a W... deposit address. */
  destination(value: string): string {
    if (isDepositAddress(value) || StrKey.isValidMed25519PublicKey(value)) return value;
    return this.address(value);
  }

  // ---- values --------------------------------------------------------------

  /** A token contract from XLM, USDC, CODE:ISSUER or a C... address. */
  token(value?: string): string {
    const text = value ?? str(this.flags.token) ?? this.env.BERTH_TOKEN ?? 'XLM';
    const network = this.network;
    if (/^(xlm|native)$/i.test(text)) return nativeToken(network);
    if (/^usdc$/i.test(text)) return assetToken(network, 'USDC', USDC_ISSUER[network.name]!);
    if (StrKey.isValidContract(text)) return text;
    const [code, issuer] = text.split(':');
    if (code && issuer && StrKey.isValidEd25519PublicKey(issuer)) return assetToken(network, code, issuer);
    throw new UsageError(`unknown token "${text}", use XLM, USDC, CODE:ISSUER or a C... address`);
  }

  tokenName(token: string): string {
    const network = this.network;
    if (token === nativeToken(network)) return 'XLM';
    if (token === assetToken(network, 'USDC', USDC_ISSUER[network.name]!)) return 'USDC';
    return `${token.slice(0, 6)}…${token.slice(-4)}`;
  }

  get decimals(): number {
    const value = Number(str(this.flags.decimals) ?? 7);
    if (!Number.isInteger(value) || value < 0 || value > 18)
      throw new UsageError('--decimals must be a whole number from 0 to 18');
    return value;
  }

  amount(value: string | undefined): bigint {
    if (value === undefined) throw new UsageError('an amount is missing');
    // Read first: a bad --decimals is its own mistake, not a bad amount.
    const decimals = this.decimals;
    let units: bigint;
    try {
      units = toUnits(value, decimals);
    } catch (error) {
      if (String((error as Error).message).startsWith('too large')) {
        throw new UsageError(`the amount is too large: ${value}`);
      }
      throw new UsageError(`not an amount: ${value}`);
    }
    if (units <= 0n) throw new UsageError('the amount must be greater than zero');
    // Token amounts are 128-bit signed numbers.
    if (units >= 1n << 127n) throw new UsageError(`the amount is too large: ${value}`);
    return units;
  }

  show(units: bigint, token?: string): string {
    return fromUnits(units, this.decimals) + (token ? ` ${this.tokenName(token)}` : '');
  }

  /**
   * An account or invoice id from a number, `A-N` or `inv:A-N` for the N-th
   * invoice of account A, or a W... deposit address of this contract.
   */
  id(value: string | undefined): bigint {
    if (value === undefined) throw new UsageError('an account or invoice id is missing');
    const invoice = /^(?:inv(?:oice)?[:#]?)?(\d+)-(\d+)$/i.exec(value);
    if (invoice) {
      try {
        return invoiceId(BigInt(invoice[1]!), BigInt(invoice[2]!));
      } catch {
        throw new UsageError(`no invoice can have the name ${invoice[1]}-${invoice[2]}`);
      }
    }
    if (/^inv/i.test(value))
      throw new UsageError('name an invoice as inv:ACCOUNT-NUMBER, for example inv:2-1');
    if (/^\d+$/.test(value)) {
      const id = BigInt(value);
      if (id >= 1n << 64n) throw new UsageError('ids are 64-bit numbers');
      return id;
    }
    if (isDepositAddress(value)) {
      // The same id means something else in another deployment.
      const parsed = parseDepositAddress(value);
      if (parsed.contractId !== this.contractId) {
        throw new UsageError(`${value} is an address of another contract, ${parsed.contractId}`);
      }
      return parsed.id;
    }
    throw new UsageError(`not an id: ${value}`);
  }

  describeId(id: bigint): string {
    return isInvoiceId(id) ? `invoice ${invoiceLabel(id)}` : id === 0n ? 'house account' : `account ${id}`;
  }

  /** A whole number from a flag: digits only, and no larger than the contract's 32-bit numbers. */
  number(name: string, fallback?: number, least = 0): number {
    const raw = str(this.flags[name]);
    if (raw === undefined) {
      if (fallback === undefined) throw new UsageError(`--${name} is required`);
      return fallback;
    }
    const value = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
    if (!(value >= least && value <= 4_294_967_295)) {
      throw new UsageError(`--${name} must be a whole number from ${least} to 4294967295`);
    }
    return value;
  }

  // ---- output --------------------------------------------------------------

  /** Prints `data` as JSON with --json, otherwise the given lines. */
  print(data: unknown, lines: string[]): void {
    if (this.json)
      this.out(JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2));
    else for (const line of lines) this.out(line);
  }

  tx(hash: string): string {
    return `transaction ${hash}\n${this.network.explorerTx(hash)}`;
  }
}

export function str(value: Flags[string]): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
