import chalk from 'chalk';
import type { Command } from 'commander';

import { type ProductEngineType } from '@nadohq/client';
import { loadConfig, type CliConfig } from '../config.js';
import { createNadoContext, type NadoContext } from '../context.js';
import type { CommandResult } from '../handlers/types.js';
import { render } from '../output/index.js';
import { confirm } from '../utils/confirm.js';
import { formatError } from '../utils/errors.js';

import {
  getMarkets,
  resolveAllProducts,
  resolveProduct,
  type Market,
} from '../utils/resolveMarket.js';

/**
 * Resolves config + context from the Commander tree, calls the handler,
 * and renders the output. Catches and displays errors gracefully.
 */
export async function run(
  command: Command,
  handler: (ctx: NadoContext, config: CliConfig) => Promise<CommandResult>,
): Promise<void> {
  try {
    const flags = command.optsWithGlobals();
    const config = loadConfig(flags);
    const ctx = createNadoContext(config);
    const result = await handler(ctx, config);
    render(result, config.format);
  } catch (err) {
    console.error(chalk.red(`Error: ${formatError(err)}`));
    process.exitCode = 1;
  }
}

/**
 * Like `run()` but for write operations that require interactive confirmation.
 * The `prepare` callback resolves arguments and returns a human-readable
 * summary plus an `execute` thunk. The summary is shown on stderr, the user
 * is prompted for y/N (unless `--force`), and only then is the handler called.
 */
export async function runConfirmed(
  command: Command,
  prepare: (
    ctx: NadoContext,
    config: CliConfig,
  ) =>
    | Promise<{ summary: string; execute: () => Promise<CommandResult> }>
    | { summary: string; execute: () => Promise<CommandResult> },
): Promise<void> {
  try {
    const flags = command.optsWithGlobals();
    const config = loadConfig(flags);
    const ctx = createNadoContext(config);
    const { summary, execute } = await prepare(ctx, config);

    console.error(summary);

    if (config.dryRun) {
      console.error(chalk.cyan('Dry run — no changes made.'));
      return;
    }

    if (!config.force) {
      const ok = await confirm('Proceed?');
      if (!ok) {
        console.error(chalk.yellow('Aborted'));
        return;
      }
    }

    const result = await execute();
    render(result, config.format);
  } catch (err) {
    console.error(chalk.red(`Error: ${formatError(err)}`));
    process.exitCode = 1;
  }
}

/**
 * Like `run()` but for long-lived watch commands that manage their own output
 * (e.g. real-time orderbook). The handler returns a Promise that resolves when
 * the user exits (Ctrl+C).
 */
export async function runWatch(
  command: Command,
  handler: (ctx: NadoContext, config: CliConfig) => Promise<void>,
): Promise<void> {
  try {
    const flags = command.optsWithGlobals();
    const config = loadConfig(flags);
    const ctx = createNadoContext(config);
    await handler(ctx, config);
  } catch (err) {
    console.error(chalk.red(`Error: ${formatError(err)}`));
    process.exitCode = 1;
  }
}

export function requireOwner(config: CliConfig): string {
  if (!config.subaccountOwner) {
    throw new Error(
      'Subaccount owner required. Use --owner <address>, set PRIVATE_KEY, or configure credentials in ~/.config/nado/config.toml',
    );
  }
  return config.subaccountOwner;
}

/**
 * Resolve a single market identifier (symbol, name, or product ID) to a
 * Market object. Fetches market metadata on first call (cached after).
 * Pass `typeFilter` to restrict to spot or perp markets.
 */
export async function resolveMarketArg(
  ctx: NadoContext,
  input: string,
  typeFilter?: ProductEngineType,
): Promise<Market> {
  const markets = await getMarkets(ctx.dataEnv, ctx.chainEnv);
  return resolveProduct(markets, input, typeFilter);
}

/**
 * Resolve multiple market identifiers to Market objects.
 * Pass `typeFilter` to restrict to spot or perp markets.
 */
export async function resolveMarketArgs(
  ctx: NadoContext,
  inputs: string[],
  typeFilter?: ProductEngineType,
): Promise<Market[]> {
  const markets = await getMarkets(ctx.dataEnv, ctx.chainEnv);
  return inputs.map((input) => resolveProduct(markets, input, typeFilter));
}

/**
 * Resolve multiple market identifiers, returning *all* matching markets per
 * input (e.g. "BTC" → both the spot and perp product). Useful for queries
 * where narrowing to a single type would silently hide results.
 */
export async function resolveMarketArgsAll(
  ctx: NadoContext,
  inputs: string[],
): Promise<Market[]> {
  const markets = await getMarkets(ctx.dataEnv, ctx.chainEnv);
  const seen = new Set<number>();
  const result: Market[] = [];
  for (const input of inputs) {
    for (const m of resolveAllProducts(markets, input)) {
      if (!seen.has(m.productId)) {
        seen.add(m.productId);
        result.push(m);
      }
    }
  }
  return result;
}

/**
 * Split a comma-separated option value into individual market tokens.
 * Used as a Commander argParser for --product-ids style options.
 * The returned strings are resolved to IDs later inside the action handler.
 */
export function splitMarketArgs(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
