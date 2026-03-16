import type { NadoClient } from '@nadohq/client';
import { ProductEngineType, removeDecimals } from '@nadohq/client';
import type { IndexerMatchEvent } from '@nadohq/indexer-client';
import BigNumber from 'bignumber.js';

import type { NadoContext } from '../context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { fmtNumber, fmtUsd } from '../utils/formatting.js';
import { getMarkets } from '../utils/resolveMarket.js';
import type { CommandResult } from './types.js';

// ---------------------------------------------------------------------------
// get_subaccount_summary
// ---------------------------------------------------------------------------

export interface GetSubaccountSummaryArgs {
  subaccountOwner: string;
  subaccountName: string;
}

export async function getSubaccountSummary(
  ctx: NadoContext,
  args: GetSubaccountSummaryArgs,
): Promise<CommandResult> {
  try {
    const [summary, isolatedPositions, markets] = await Promise.all([
      ctx.client.subaccount.getSubaccountSummary({
        subaccountOwner: args.subaccountOwner,
        subaccountName: args.subaccountName,
      }),
      ctx.client.subaccount
        .getIsolatedPositions({
          subaccountOwner: args.subaccountOwner,
          subaccountName: args.subaccountName,
        })
        .catch(() => []),
      getMarkets(ctx.dataEnv, ctx.chainEnv).catch(() => []),
    ]);

    const symbolByProductId = new Map(
      markets.map((m) => [m.productId, m.symbol]),
    );

    const enrichedIsolated = isolatedPositions.map((pos) => ({
      ...pos,
      baseBalance: {
        symbol: symbolByProductId.get(pos.baseBalance.productId) ?? undefined,
        ...pos.baseBalance,
      },
    }));

    const data = {
      ...summary,
      balances: summary.balances.map((b) => ({
        symbol: symbolByProductId.get(b.productId) ?? undefined,
        ...b,
      })),
      isolatedPositions: enrichedIsolated,
    };

    const nonZeroBalances = summary.balances.filter((b) => !b.amount.isZero());
    const headers = [
      'Product',
      'Symbol',
      'Type',
      'Side',
      'Amount',
      'Value',
      'Oracle Price',
    ];
    const rows = nonZeroBalances.map((b) => {
      const symbol = symbolByProductId.get(b.productId) ?? '-';
      const isLong = b.amount.isPositive();
      const absAmount = removeDecimals(b.amount.abs());
      const value = absAmount.times(b.oraclePrice);
      return [
        String(b.productId),
        symbol,
        b.type === ProductEngineType.PERP ? 'perp' : 'spot',
        isLong ? 'long' : 'short',
        fmtNumber(absAmount.toNumber(), 6),
        fmtUsd(value.toNumber()),
        fmtUsd(b.oraclePrice.toNumber()),
      ];
    });

    return { data, headers, rows };
  } catch (err) {
    throw new ToolExecutionError(
      'get_subaccount_summary',
      `Failed to fetch summary for ${args.subaccountOwner}/${args.subaccountName}.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// get_fee_rates
// ---------------------------------------------------------------------------

export interface GetFeeRatesArgs {
  subaccountOwner: string;
  subaccountName: string;
}

export async function getFeeRates(
  ctx: NadoContext,
  args: GetFeeRatesArgs,
): Promise<CommandResult> {
  try {
    const data = await ctx.client.subaccount.getSubaccountFeeRates({
      subaccountOwner: args.subaccountOwner,
      subaccountName: args.subaccountName,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'get_fee_rates',
      `Failed to fetch fee rates for ${args.subaccountOwner}/${args.subaccountName}.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// get_account_stats
// ---------------------------------------------------------------------------

const PAGE_SIZE = 500;
const MAX_PAGES = 40;
const SECONDS_PER_DAY = 86_400;

interface MarketStats {
  symbol: string;
  productId: number;
  volume: number;
  trades: number;
  realizedPnl: number;
  fees: number;
}

interface AccountStats {
  period: { days: number; from: string; to: string };
  volume: { total: number; maker: number; taker: number };
  trades: { total: number; maker: number; taker: number };
  fees: number;
  realizedPnl: number;
  averageTradeSize: number;
  marketsTraded: number;
  byMarket: MarketStats[];
  byDay: Array<{ date: string; volume: number; trades: number; pnl: number }>;
}

async function fetchAllEvents(
  client: NadoClient,
  subaccountOwner: string,
  subaccountName: string,
  minTimestamp: number,
  productIds?: number[],
): Promise<IndexerMatchEvent[]> {
  const allEvents: IndexerMatchEvent[] = [];
  let cursor: string | undefined;

  let hitPageLimit = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const response =
      await client.context.indexerClient.getPaginatedSubaccountMatchEvents({
        subaccountOwner,
        subaccountName,
        productIds,
        limit: PAGE_SIZE,
        startCursor: cursor,
      });

    const events = response.events;
    if (events.length === 0) break;

    const oldest = Number(events[events.length - 1].timestamp);
    allEvents.push(...events);

    if (oldest <= minTimestamp) break;
    if (!response.meta.hasMore || !response.meta.nextCursor) break;
    cursor = response.meta.nextCursor;

    if (page === MAX_PAGES - 1 && response.meta.hasMore) {
      hitPageLimit = true;
    }
  }

  if (hitPageLimit) {
    console.error(
      `Warning: stats are based on the most recent ${allEvents.length.toLocaleString()} events. Older history was truncated.`,
    );
  }

  return allEvents.filter((e) => Number(e.timestamp) >= minTimestamp);
}

function sumSnapshotVolume(snapshot: {
  balances: Array<{
    trackedVars: { quoteVolumeCumulative: { toString(): string } };
  }>;
}): number {
  let total = new BigNumber(0);
  for (const balance of snapshot.balances) {
    total = total.plus(
      new BigNumber(balance.trackedVars.quoteVolumeCumulative.toString()).abs(),
    );
  }
  return removeDecimals(total).toNumber();
}

async function fetchSnapshotVolume(
  client: NadoClient,
  subaccountOwner: string,
  subaccountName: string,
  days: number,
): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const historicalTs = now - days * SECONDS_PER_DAY;

  const response =
    await client.context.indexerClient.getMultiSubaccountSnapshots({
      subaccounts: [{ subaccountOwner, subaccountName }],
      timestamps: [now, historicalTs],
    });

  const hexIds = response.subaccountHexIds;
  if (!hexIds?.length) return 0;

  const snapshots = response.snapshots[hexIds[0]];
  if (!snapshots) return 0;

  const tsKeys = Object.keys(snapshots).sort((a, b) => Number(b) - Number(a));

  const currentSnapshot = snapshots[tsKeys[0]];
  const historicalSnapshot = tsKeys.length > 1 ? snapshots[tsKeys[1]] : null;

  const currentVolume = currentSnapshot
    ? sumSnapshotVolume(currentSnapshot)
    : 0;
  const historicalVolume = historicalSnapshot
    ? sumSnapshotVolume(historicalSnapshot)
    : 0;

  return currentVolume - historicalVolume;
}

function round(n: number): number {
  const abs = Math.abs(n);
  if (abs === 0) return 0;
  if (abs >= 1) return Math.round(n * 100) / 100;
  const decimals = Math.min(6, Math.max(2, -Math.floor(Math.log10(abs)) + 2));
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function computeStats(
  events: IndexerMatchEvent[],
  days: number,
  symbolMap: Map<number, string>,
  snapshotVolume?: number,
): AccountStats {
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - days * SECONDS_PER_DAY;

  const marketAgg = new Map<
    number,
    { volume: number; trades: number; pnl: number; fees: number }
  >();
  const dayAgg = new Map<
    string,
    { volume: number; trades: number; pnl: number }
  >();

  let totalVolume = 0;
  let makerVolume = 0;
  let takerVolume = 0;
  let totalTrades = 0;
  let makerTrades = 0;
  let takerTrades = 0;
  let totalFees = 0;
  let totalPnl = 0;

  for (const event of events) {
    const ts = Number(event.timestamp);
    if (ts < cutoff) continue;

    const quoteWithFee = removeDecimals(event.quoteFilled.abs()).toNumber();
    const fee = removeDecimals(event.totalFee).toNumber();
    const volume = quoteWithFee - Math.abs(fee);
    const pnl = removeDecimals(event.realizedPnl ?? 0).toNumber();
    const isTaker = event.isTaker ?? true;
    const pid = event.productId;

    totalVolume += volume;
    totalFees += fee;
    totalPnl += pnl;
    totalTrades += 1;

    if (isTaker) {
      takerVolume += volume;
      takerTrades += 1;
    } else {
      makerVolume += volume;
      makerTrades += 1;
    }

    const m = marketAgg.get(pid) ?? { volume: 0, trades: 0, pnl: 0, fees: 0 };
    m.volume += volume;
    m.trades += 1;
    m.pnl += pnl;
    m.fees += fee;
    marketAgg.set(pid, m);

    const date = new Date(ts * 1000).toISOString().slice(0, 10);
    const d = dayAgg.get(date) ?? { volume: 0, trades: 0, pnl: 0 };
    d.volume += volume;
    d.trades += 1;
    d.pnl += pnl;
    dayAgg.set(date, d);
  }

  // Prefer on-chain cumulative snapshot volume when available; fall back to
  // the event-based sum (fee-excluded) for accounts with no snapshot data.
  const reportedVolume = snapshotVolume != null ? snapshotVolume : totalVolume;

  const byMarket: MarketStats[] = [...marketAgg.entries()]
    .sort((a, b) => b[1].volume - a[1].volume)
    .map(([pid, m]) => ({
      symbol: symbolMap.get(pid) ?? `product-${pid}`,
      productId: pid,
      volume: round(m.volume),
      trades: m.trades,
      realizedPnl: round(m.pnl),
      fees: round(m.fees),
    }));

  const byDay = [...dayAgg.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, d]) => ({
      date,
      volume: round(d.volume),
      trades: d.trades,
      pnl: round(d.pnl),
    }));

  return {
    period: {
      days,
      from: new Date(cutoff * 1000).toISOString().slice(0, 10),
      to: new Date(now * 1000).toISOString().slice(0, 10),
    },
    volume: {
      total: round(reportedVolume),
      maker: round(makerVolume),
      taker: round(takerVolume),
    },
    trades: { total: totalTrades, maker: makerTrades, taker: takerTrades },
    fees: round(totalFees),
    realizedPnl: round(totalPnl),
    averageTradeSize: totalTrades > 0 ? round(reportedVolume / totalTrades) : 0,
    marketsTraded: marketAgg.size,
    byMarket,
    byDay,
  };
}

export interface GetAccountStatsArgs {
  subaccountOwner: string;
  subaccountName: string;
  days: number;
  productIds?: number[];
}

export async function getAccountStats(
  ctx: NadoContext,
  args: GetAccountStatsArgs,
): Promise<CommandResult<AccountStats>> {
  try {
    const minTimestamp =
      Math.floor(Date.now() / 1000) - args.days * SECONDS_PER_DAY;

    const [events, markets, snapshotVolume] = await Promise.all([
      fetchAllEvents(
        ctx.client,
        args.subaccountOwner,
        args.subaccountName,
        minTimestamp,
        args.productIds,
      ),
      getMarkets(ctx.dataEnv, ctx.chainEnv).catch(() => []),
      fetchSnapshotVolume(
        ctx.client,
        args.subaccountOwner,
        args.subaccountName,
        args.days,
      ).catch(() => undefined),
    ]);

    const symbolMap = new Map(markets.map((m) => [m.productId, m.symbol]));

    const data = computeStats(events, args.days, symbolMap, snapshotVolume);

    const headers = ['Market', 'Volume', 'Trades', 'PnL', 'Fees'];
    const rows = data.byMarket.map((m) => [
      m.symbol,
      fmtUsd(m.volume),
      String(m.trades),
      fmtUsd(m.realizedPnl),
      fmtUsd(m.fees),
    ]);
    rows.push([
      'TOTAL',
      fmtUsd(data.volume.total),
      String(data.trades.total),
      fmtUsd(data.realizedPnl),
      fmtUsd(data.fees),
    ]);

    return { data, headers, rows };
  } catch (err) {
    throw new ToolExecutionError(
      'get_account_stats',
      `Failed to fetch account stats for ${args.subaccountOwner}/${args.subaccountName}.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// get_historical_orders
// ---------------------------------------------------------------------------

export interface GetHistoricalOrdersArgs {
  subaccountOwner: string;
  subaccountName: string;
  productIds?: number[];
  limit: number;
}

export async function getHistoricalOrders(
  ctx: NadoContext,
  args: GetHistoricalOrdersArgs,
): Promise<CommandResult> {
  try {
    const data = await ctx.client.market.getHistoricalOrders({
      subaccounts: [
        {
          subaccountOwner: args.subaccountOwner,
          subaccountName: args.subaccountName,
        },
      ],
      productIds: args.productIds,
      limit: args.limit,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'get_historical_orders',
      `Failed to fetch orders for ${args.subaccountOwner}/${args.subaccountName}.`,
      err,
    );
  }
}
