import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { ChainEnv } from '@nadohq/client';
import TOML from 'toml';

import { ALL_DATA_ENVS, type DataEnv, getDataEnvConfig } from './dataEnv.js';

export type OutputFormat = 'table' | 'json';

/** Resolved server/client configuration. */
export interface ServerConfig {
  dataEnv: DataEnv;
  chainEnv: ChainEnv;
  rpcUrl?: string;
  privateKey?: string;
  /** When using a linked signer, this is the main wallet that owns the subaccount. */
  subaccountOwner?: string;
  subaccountName: string;
}

/** CLI-level config that wraps ServerConfig with presentation options. */
export interface CliConfig extends ServerConfig {
  format: OutputFormat;
  force: boolean;
  dryRun: boolean;
}

/** Values that can be set via CLI flags (all optional overrides). */
export interface CliFlags {
  network?: string;
  owner?: string;
  subaccount?: string;
  format?: string;
  force?: boolean;
  dryRun?: boolean;
}

export interface TomlConfig {
  default?: {
    data_env?: string;
    subaccount_name?: string;
  };
  credentials?: {
    private_key?: string;
    subaccount_owner?: string;
    // why do we need this to be a separate config?
    testnet?: {
      private_key?: string;
      subaccount_owner?: string;
    };
  };
}

const CONFIG_DIR = path.join(os.homedir(), '.config', 'nado');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.toml');

export function loadTomlConfig(): TomlConfig {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
    return TOML.parse(raw) as TomlConfig;
  } catch {
    // nit: could perhaps log the error
    return {};
  }
}

export function saveTomlConfig(config: TomlConfig): void {
  ensureConfigDir();
  const lines: string[] = [];

  // NOTE: This is a manual TOML serializer using string interpolation.
  // If any value contains a double-quote character (e.g. a subaccount name
  // like my"name), the resulting file will be invalid TOML. Consider using a
  // proper TOML serialization library (e.g. @iarna/toml or smol-toml).
  lines.push('[default]');
  lines.push(`data_env = "${config.default?.data_env ?? 'nadoMainnet'}"`);
  lines.push(
    `subaccount_name = "${config.default?.subaccount_name ?? 'default'}"`,
  );
  lines.push('');

  const creds = config.credentials;
  if (creds?.private_key || creds?.subaccount_owner) {
    lines.push('[credentials]');
    if (creds.private_key) lines.push(`private_key = "${creds.private_key}"`);
    if (creds.subaccount_owner)
      lines.push(`subaccount_owner = "${creds.subaccount_owner}"`);
    lines.push('');
  }

  const testnet = creds?.testnet;
  if (testnet?.private_key || testnet?.subaccount_owner) {
    lines.push('[credentials.testnet]');
    if (testnet.private_key)
      lines.push(`private_key = "${testnet.private_key}"`);
    if (testnet.subaccount_owner)
      lines.push(`subaccount_owner = "${testnet.subaccount_owner}"`);
    lines.push('');
  }

  fs.writeFileSync(CONFIG_PATH, lines.join('\n') + '\n');
}

function resolveDataEnv(flag?: string, env?: string, toml?: string): DataEnv {
  const raw = flag ?? env ?? toml ?? 'nadoMainnet';
  if (!ALL_DATA_ENVS.includes(raw as DataEnv)) {
    throw new Error(
      `Invalid data env "${raw}". Must be one of: ${ALL_DATA_ENVS.join(', ')}`,
    );
  }
  return raw as DataEnv;
}

/**
 * Load configuration with precedence: CLI flags > env vars > TOML config file > defaults.
 */
export function loadConfig(flags: CliFlags = {}): CliConfig {
  const toml = loadTomlConfig();

  const dataEnv = resolveDataEnv(
    flags.network,
    process.env.DATA_ENV,
    toml.default?.data_env,
  );

  const isTestnet = dataEnv === 'nadoTestnet';
  const envConfig = getDataEnvConfig(dataEnv);

  const testnetCreds = toml.credentials?.testnet;
  // NOTE: When dataEnv is 'nadoTestnet', the testnet credentials fall back to
  // the top-level mainnet credentials if no testnet-specific ones exist.
  // This could lead to accidentally signing testnet transactions with a
  // mainnet private key. Intentional? Worth making explicit or disabling fallback.
  const tomlKey = isTestnet
    ? (testnetCreds?.private_key ?? toml.credentials?.private_key)
    : toml.credentials?.private_key;
  const tomlOwner = isTestnet
    ? (testnetCreds?.subaccount_owner ?? toml.credentials?.subaccount_owner)
    : toml.credentials?.subaccount_owner;

  const privateKey = process.env.PRIVATE_KEY ?? tomlKey;
  const subaccountOwner =
    flags.owner ?? process.env.SUBACCOUNT_OWNER ?? tomlOwner;
  const subaccountName =
    flags.subaccount ??
    process.env.SUBACCOUNT_NAME ??
    toml.default?.subaccount_name ??
    'default';

  const format = resolveFormat(flags.format, process.env.NADO_FORMAT);

  return {
    dataEnv,
    chainEnv: envConfig.defaultChainEnv,
    rpcUrl: process.env.RPC_URL,
    privateKey,
    subaccountOwner,
    subaccountName,
    format,
    force: flags.force ?? false,
    dryRun: flags.dryRun ?? false,
  };
}

function resolveFormat(flag?: string, env?: string): OutputFormat {
  const raw = flag ?? env;
  if (raw === 'json') return 'json';
  if (raw === 'table') return 'table';
  // NOTE: Any unrecognized value (e.g. NADO_FORMAT=csv) falls through silently
  // to the TTY auto-detect instead of throwing an error. Consider warning the
  // user if raw is set but doesn't match 'json' or 'table'.
  return process.stdout.isTTY ? 'table' : 'json';
}

/** Returns the config file path (for display in `auth` commands). */
export function getConfigPath(): string {
  return CONFIG_PATH;
}

/** Ensures the config directory exists. */
export function ensureConfigDir(): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
}
