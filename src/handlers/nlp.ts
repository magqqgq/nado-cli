import { addDecimals } from '@nadohq/client';

import type { NadoContext } from '../context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { requireSigner } from '../utils/requireSigner.js';
import type { CommandResult } from './types.js';

// ---------------------------------------------------------------------------
// get_nlp_pool_info
// ---------------------------------------------------------------------------

export async function getNlpPoolInfo(
  ctx: NadoContext,
): Promise<CommandResult> {
  try {
    const data = await ctx.client.context.engineClient.getNlpPoolInfo();
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'get_nlp_pool_info',
      'Failed to fetch NLP pool info.',
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// get_nlp_locked_balances
// ---------------------------------------------------------------------------

export interface GetNlpLockedBalancesArgs {
  subaccountOwner: string;
  subaccountName: string;
}

export async function getNlpLockedBalances(
  ctx: NadoContext,
  args: GetNlpLockedBalancesArgs,
): Promise<CommandResult> {
  try {
    const data = await ctx.client.context.engineClient.getNlpLockedBalances({
      subaccountOwner: args.subaccountOwner,
      subaccountName: args.subaccountName,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'get_nlp_locked_balances',
      `Failed to fetch NLP locked balances for ${args.subaccountOwner}/${args.subaccountName}.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// get_nlp_snapshots
// ---------------------------------------------------------------------------

export interface GetNlpSnapshotsArgs {
  granularity: number;
  limit: number;
  maxTimeInclusive?: number;
}

export async function getNlpSnapshots(
  ctx: NadoContext,
  args: GetNlpSnapshotsArgs,
): Promise<CommandResult> {
  try {
    const data = await ctx.client.context.indexerClient.getNlpSnapshots({
      granularity: args.granularity,
      limit: args.limit,
      maxTimeInclusive: args.maxTimeInclusive,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'get_nlp_snapshots',
      'Failed to fetch NLP vault snapshots.',
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// mint_nlp
// ---------------------------------------------------------------------------

export interface MintNlpArgs {
  quoteAmount: number;
  spotLeverage?: boolean;
}

export async function mintNlp(
  ctx: NadoContext,
  args: MintNlpArgs,
): Promise<CommandResult> {
  requireSigner('mint_nlp', ctx);

  try {
    const data = await ctx.client.spot.mintNlp({
      subaccountOwner: ctx.subaccountOwner!,
      subaccountName: ctx.subaccountName,
      quoteAmount: addDecimals(args.quoteAmount),
      spotLeverage: args.spotLeverage,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'mint_nlp',
      `Failed to mint NLP with ${args.quoteAmount} USDT0. Use get_nlp_max_mint_burn to check limits.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// burn_nlp
// ---------------------------------------------------------------------------

export interface BurnNlpArgs {
  nlpAmount: number;
}

export async function burnNlp(
  ctx: NadoContext,
  args: BurnNlpArgs,
): Promise<CommandResult> {
  requireSigner('burn_nlp', ctx);

  try {
    const data = await ctx.client.spot.burnNlp({
      subaccountOwner: ctx.subaccountOwner!,
      subaccountName: ctx.subaccountName,
      nlpAmount: addDecimals(args.nlpAmount),
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'burn_nlp',
      `Failed to burn ${args.nlpAmount} NLP. Use get_nlp_locked_balances to check unlocked balance.`,
      err,
    );
  }
}
