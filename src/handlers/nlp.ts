import { addDecimals, removeDecimals } from '@nadohq/client';
import BigNumber from 'bignumber.js';

import type { NadoContext } from '../context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { fmtNumber, fmtUsd } from '../utils/formatting.js';
import { roundToString } from '../utils/orderBuilder.js';
import { requireSigner } from '../utils/requireSigner.js';
import type { CommandResult } from './types.js';

const SEQUENCER_FEE_USDT = 1;
const NLP_PRODUCT_ID = 11;

// ---------------------------------------------------------------------------
// get_nlp_pool_info
// ---------------------------------------------------------------------------

export async function getNlpPoolInfo(ctx: NadoContext): Promise<CommandResult> {
  try {
    const data = await ctx.client.context.engineClient.getNlpPoolInfo();

    const headers = [
      'Pool',
      'Owner',
      'Weight',
      'Positions',
      'Orders',
      'Equity',
      'Initial Health',
    ];

    const rows = data.nlpPools.map((pool) => {
      const info = pool.subaccountInfo;
      const equity = removeDecimals(info.health.unweighted.health);
      const initialHealth = removeDecimals(info.health.initial.health);
      const positionCount = info.balances.filter(
        (b) => !b.amount.isZero(),
      ).length;
      const owner = pool.ownerAddress;
      const shortOwner =
        owner.length > 12 ? `${owner.slice(0, 6)}…${owner.slice(-4)}` : owner;

      return [
        String(pool.poolId),
        shortOwner,
        pool.balanceWeight.toFixed(2),
        String(positionCount),
        String(pool.openOrders.length),
        fmtUsd(equity.toFixed(2)),
        fmtUsd(initialHealth.toFixed(2)),
      ];
    });

    return { data, headers, rows };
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

    const locked = removeDecimals(data.balanceLocked.balance);
    const unlocked = removeDecimals(data.balanceUnlocked.balance);
    const total = locked.plus(unlocked);

    const headers = ['', 'NLP Amount'];
    const rows: string[][] = [
      ['Unlocked', fmtNumber(unlocked.toNumber(), 6)],
      ['Locked', fmtNumber(locked.toNumber(), 6)],
      ['Total', fmtNumber(total.toNumber(), 6)],
    ];

    if (data.lockedBalances.length > 0) {
      rows.push(['', '']);
      for (const entry of data.lockedBalances) {
        const amount = removeDecimals(entry.balance);
        const unlockDate = new Date(entry.unlockedAt * 1000)
          .toISOString()
          .replace('T', ' ')
          .slice(0, 19);
        rows.push([`  Unlocks ${unlockDate}`, fmtNumber(amount.toNumber(), 6)]);
      }
    }

    return { data, headers, rows };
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
    const nlpOraclePrice = await getNlpOraclePrice(ctx);
    const estimate = nlpOraclePrice
      ? estimateMint(args.quoteAmount, nlpOraclePrice)
      : null;

    const data = await ctx.client.spot.mintNlp({
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      quoteAmount: roundToString(addDecimals(args.quoteAmount), 0),
      spotLeverage: args.spotLeverage,
    });
    return { data: { ...data, estimate } };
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
    const nlpOraclePrice = await getNlpOraclePrice(ctx);
    const estimate = nlpOraclePrice
      ? estimateBurn(args.nlpAmount, nlpOraclePrice)
      : null;

    const data = await ctx.client.spot.burnNlp({
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      nlpAmount: roundToString(addDecimals(args.nlpAmount), 0),
    });
    return { data: { ...data, estimate } };
  } catch (err) {
    throw new ToolExecutionError(
      'burn_nlp',
      `Failed to burn ${args.nlpAmount} NLP. Use get_nlp_locked_balances to check unlocked balance.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// Estimation helpers
// ---------------------------------------------------------------------------

async function getNlpOraclePrice(ctx: NadoContext): Promise<BigNumber | null> {
  try {
    const allMarkets = await ctx.client.market.getAllMarkets();
    const nlpMarket = allMarkets.find((m) => m.productId === NLP_PRODUCT_ID);
    return nlpMarket?.product?.oraclePrice ?? null;
  } catch {
    return null;
  }
}

function estimateMint(quoteAmount: number, nlpOraclePrice: BigNumber) {
  const afterFee = quoteAmount - SEQUENCER_FEE_USDT;
  const estimatedNlpAmount =
    afterFee > 0 ? new BigNumber(afterFee).div(nlpOraclePrice).toNumber() : 0;

  return {
    inputUsdt: quoteAmount,
    sequencerFeeUsdt: SEQUENCER_FEE_USDT,
    nlpSharePrice: nlpOraclePrice.toNumber(),
    estimatedNlpTokens: estimatedNlpAmount,
  };
}

function estimateBurn(nlpAmount: number, nlpOraclePrice: BigNumber) {
  const quoteAmount = new BigNumber(nlpAmount).times(nlpOraclePrice);
  const nlpFee = BigNumber.min(
    quoteAmount,
    BigNumber.max(1, quoteAmount.times(0.001)),
  );
  const totalFee = nlpFee.plus(SEQUENCER_FEE_USDT);
  const estimatedUsdt = quoteAmount.minus(totalFee);

  return {
    inputNlpTokens: nlpAmount,
    nlpSharePrice: nlpOraclePrice.toNumber(),
    grossQuoteUsdt: quoteAmount.toNumber(),
    nlpFeeUsdt: nlpFee.toNumber(),
    sequencerFeeUsdt: SEQUENCER_FEE_USDT,
    totalFeeUsdt: totalFee.toNumber(),
    estimatedOutputUsdt: estimatedUsdt.toNumber(),
  };
}
