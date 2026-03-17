import {
  nowInSeconds,
  ProductEngineType,
  removeDecimals,
  toBigDecimal,
  toPrintableObject,
  type BigDecimalish,
} from '@nadohq/client';
import chalk from 'chalk';
import { Command } from 'commander';

import { loadConfig } from '../config.js';
import { createNadoContext } from '../context.js';
import {
  getAccountStats,
  getFeeRates,
  getHistoricalOrders,
  getSubaccountSummary,
} from '../handlers/account.js';
import { getOpenOrders } from '../handlers/market.js';
import type { CommandResult } from '../handlers/types.js';
import { renderJson } from '../output/json.js';
import { formatSummaryTable } from '../output/summaryTable.js';
import { fmtUsd } from '../utils/formatting.js';
import { getMarkets } from '../utils/resolveMarket.js';
import {
  requireOwner,
  resolveMarketArgs,
  resolveMarketArgsAll,
  run,
  splitMarketArgs,
} from './helpers.js';

export function createAccountCommand(): Command {
  const account = new Command('account').description(
    'Account, positions, and order commands',
  );

  account
    .command('summary')
    .description('Get subaccount summary with balances and health')
    .action(async (_opts: unknown, cmd: Command) => {
      try {
        const flags = cmd.optsWithGlobals();
        const config = loadConfig(flags);
        const ctx = createNadoContext(config);
        const owner = requireOwner(config);
        const result = await getSubaccountSummary(ctx, {
          subaccountOwner: owner,
          subaccountName: config.subaccountName,
        });
        if (config.format === 'json') {
          console.log(renderJson(result));
        } else {
          console.log(formatSummaryTable(result.data));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(chalk.red(`Error: ${msg}`));
        process.exitCode = 1;
      }
    });

  account
    .command('positions')
    .description('List all open perp positions (cross and isolated)')
    .action(async (_opts: unknown, cmd: Command) => {
      try {
        const flags = cmd.optsWithGlobals();
        const config = loadConfig(flags);
        const ctx = createNadoContext(config);
        const owner = requireOwner(config);

        const metaMarkets = await getMarkets(ctx.dataEnv, ctx.chainEnv);
        const nameById = new Map(
          metaMarkets.map((m) => [m.productId, m.marketName]),
        );

        const [summary, isolated, snapshotResp] = await Promise.all([
          ctx.client.subaccount.getSubaccountSummary({
            subaccountOwner: owner,
            subaccountName: config.subaccountName,
          }),
          ctx.client.subaccount.getIsolatedPositions({
            subaccountOwner: owner,
            subaccountName: config.subaccountName,
          }),
          ctx.client.context.indexerClient.getMultiSubaccountSnapshots({
            subaccounts: [
              { subaccountOwner: owner, subaccountName: config.subaccountName },
            ],
            timestamps: [nowInSeconds()],
          }),
        ]);

        // Build a map of productId → netEntryUnrealized from the latest snapshot
        const netEntryByProduct = new Map<number, BigDecimalish>();
        const snapshotsByAccount = Object.values(snapshotResp.snapshots);
        for (const byTimestamp of snapshotsByAccount) {
          for (const snap of Object.values(byTimestamp)) {
            for (const bal of snap.balances) {
              const neu = bal.trackedVars?.netEntryUnrealized;
              if (neu != null && !toBigDecimal(neu).isZero()) {
                netEntryByProduct.set(bal.productId, neu);
              }
            }
          }
        }

        // Collect perp product IDs to fetch orderbook bid/ask
        const perpIds: number[] = [];
        for (const b of summary.balances) {
          if (b.type === ProductEngineType.PERP && !b.amount.isZero()) {
            perpIds.push(b.productId);
          }
        }
        for (const iso of isolated) {
          if (!iso.baseBalance.amount.isZero()) {
            perpIds.push(iso.baseBalance.productId);
          }
        }

        // Fetch market prices (bid/ask) for exit price estimation
        const exitPriceByProduct = new Map<
          number,
          { bid?: BigDecimalish; ask?: BigDecimalish }
        >();
        if (perpIds.length > 0) {
          const pricesResp = await ctx.client.market.getLatestMarketPrices({
            productIds: perpIds,
          });
          for (const mp of pricesResp.marketPrices) {
            exitPriceByProduct.set(mp.productId, {
              bid: mp.bid,
              ask: mp.ask,
            });
          }
        }

        if (config.format === 'json') {
          const crossPerps = summary.balances.filter(
            (b) => b.type === ProductEngineType.PERP && !b.amount.isZero(),
          );
          console.log(
            renderJson({
              data: { crossPositions: crossPerps, isolatedPositions: isolated },
            }),
          );
          return;
        }

        const rows: string[][] = [];

        for (const b of summary.balances) {
          if (b.type !== ProductEngineType.PERP || b.amount.isZero()) continue;
          rows.push(
            buildPositionRow(
              b,
              nameById,
              netEntryByProduct,
              exitPriceByProduct,
              'cross',
            ),
          );
        }

        for (const iso of isolated) {
          const b = iso.baseBalance;
          if (b.amount.isZero()) continue;
          rows.push(
            buildPositionRow(
              b,
              nameById,
              netEntryByProduct,
              exitPriceByProduct,
              'isolated',
            ),
          );
        }

        if (rows.length === 0) {
          console.log(chalk.dim('No open positions'));
          return;
        }

        const { renderTable } = await import('../output/table.js');
        console.log(
          renderTable({
            data: null,
            headers: [
              'Market',
              'Side',
              'Size',
              'Notional',
              'Entry',
              'Mark',
              'Est. PnL',
              'Mode',
            ],
            rows,
          }),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(chalk.red(`Error: ${msg}`));
        process.exitCode = 1;
      }
    });

  account
    .command('orders')
    .description('List open orders (all markets or filtered)')
    .argument(
      '[markets...]',
      'Optional: symbols, names, or product IDs to filter',
    )
    .action(async (marketArgs: string[], _opts: unknown, cmd: Command) => {
      await run(cmd, async (ctx, config) => {
        const owner = requireOwner(config);

        let productIds: number[];
        let nameById: Map<number, string>;

        const metaMarkets = await getMarkets(ctx.dataEnv, ctx.chainEnv);
        const metaNameById = new Map(
          metaMarkets.map((m) => [m.productId, m.marketName]),
        );

        if (marketArgs.length > 0) {
          const resolved = await resolveMarketArgsAll(ctx, marketArgs);
          productIds = resolved.map((m) => m.productId);
          nameById = new Map(resolved.map((m) => [m.productId, m.marketName]));
        } else {
          const engineMarkets = await ctx.client.market.getAllMarkets();
          productIds = engineMarkets
            .map((m) => m.productId)
            .filter((id) => id !== 0);
          nameById = metaNameById;
        }

        // Some products (e.g. NLP pool token) exist on the engine but have no
        // orderbook. When querying all markets, batch into chunks and silently
        // skip products that the engine rejects.
        const allProductOrders: Array<{
          productId: number;
          orders: unknown[];
        }> = [];

        const BATCH_SIZE = 10;
        for (let i = 0; i < productIds.length; i += BATCH_SIZE) {
          const batch = productIds.slice(i, i + BATCH_SIZE);
          try {
            const batchResult = await getOpenOrders(ctx, {
              subaccountOwner: owner,
              subaccountName: config.subaccountName,
              productIds: batch,
            });
            const batchPrinted = toPrintableObject(batchResult.data) as {
              productOrders: Array<{ productId: number; orders: unknown[] }>;
            };
            allProductOrders.push(...(batchPrinted.productOrders ?? []));
          } catch {
            for (const pid of batch) {
              try {
                const single = await getOpenOrders(ctx, {
                  subaccountOwner: owner,
                  subaccountName: config.subaccountName,
                  productIds: [pid],
                });
                const sp = toPrintableObject(single.data) as {
                  productOrders: Array<{
                    productId: number;
                    orders: unknown[];
                  }>;
                };
                allProductOrders.push(...(sp.productOrders ?? []));
              } catch {
                // product doesn't support orders — skip
              }
            }
          }
        }

        const result: CommandResult = {
          data: { productOrders: allProductOrders },
        };

        const rows: string[][] = [];
        for (const po of allProductOrders as Array<{
          productId: number;
          orders: Array<{
            productId: number;
            price: string;
            totalAmount: string;
            unfilledAmount: string;
            placementTime: number;
            digest: string;
          }>;
        }>) {
          for (const o of po.orders) {
            const total = parseFloat(o.totalAmount);
            const unfilled = parseFloat(o.unfilledAmount);
            const side = total >= 0 ? 'long' : 'short';
            const placed = new Date(o.placementTime * 1000)
              .toISOString()
              .replace('T', ' ')
              .slice(0, 19);
            rows.push([
              nameById.get(po.productId) ?? String(po.productId),
              side,
              o.price,
              Math.abs(total).toString(),
              Math.abs(unfilled).toString(),
              placed,
              o.digest.slice(0, 10) + '…',
            ]);
          }
        }

        if (rows.length === 0) {
          result.headers = [];
          result.rows = [];
          result.data = { message: 'No open orders' } as never;
          return result;
        }

        result.headers = [
          'Market',
          'Side',
          'Price',
          'Total',
          'Unfilled',
          'Placed',
          'Digest',
        ];
        result.rows = rows;
        return result;
      });
    });

  account
    .command('history')
    .description('Get historical orders (filled, cancelled, expired)')
    .option('-l, --limit <count>', 'Max results to return', '100')
    .option(
      '--product-ids <ids>',
      'Filter by markets (comma-separated symbols or IDs, e.g. BTC,ETH)',
      splitMarketArgs,
    )
    .action(
      async (opts: { limit: string; productIds?: string[] }, cmd: Command) => {
        await run(cmd, async (ctx, config) => {
          const owner = requireOwner(config);
          const productIds = opts.productIds
            ? (await resolveMarketArgs(ctx, opts.productIds)).map(
                (m) => m.productId,
              )
            : undefined;
          return getHistoricalOrders(ctx, {
            subaccountOwner: owner,
            subaccountName: config.subaccountName,
            limit: parseInt(opts.limit, 10),
            productIds,
          });
        });
      },
    );

  account
    .command('fees')
    .description('Get maker/taker fee rates')
    .action(async (_opts: unknown, cmd: Command) => {
      await run(cmd, (ctx, config) => {
        const owner = requireOwner(config);
        return getFeeRates(ctx, {
          subaccountOwner: owner,
          subaccountName: config.subaccountName,
        });
      });
    });

  account
    .command('stats')
    .description('Get trading statistics over a time period')
    .option('-d, --days <count>', 'Number of days to look back', '30')
    .option(
      '--product-ids <ids>',
      'Filter by markets (comma-separated symbols or IDs, e.g. BTC,ETH)',
      splitMarketArgs,
    )
    .action(
      async (opts: { days: string; productIds?: string[] }, cmd: Command) => {
        await run(cmd, async (ctx, config) => {
          const owner = requireOwner(config);
          const productIds = opts.productIds
            ? (await resolveMarketArgs(ctx, opts.productIds)).map(
                (m) => m.productId,
              )
            : undefined;
          return getAccountStats(ctx, {
            subaccountOwner: owner,
            subaccountName: config.subaccountName,
            days: parseInt(opts.days, 10),
            productIds,
          });
        });
      },
    );

  return account;
}

function buildPositionRow(
  b: { productId: number; amount: BigDecimalish; oraclePrice: BigDecimalish },
  nameById: Map<number, string>,
  netEntryByProduct: Map<number, BigDecimalish>,
  exitPriceByProduct: Map<number, { bid?: BigDecimalish; ask?: BigDecimalish }>,
  mode: string,
): string[] {
  const amount = toBigDecimal(b.amount);
  const size = removeDecimals(amount);
  const isLong = size.gt(0);
  const side = isLong ? 'long' : 'short';
  const oracle = toBigDecimal(b.oraclePrice);

  // Use orderbook bid (longs) or ask (shorts) as the estimated exit price,
  // falling back to oracle when the orderbook side is unavailable.
  const mp = exitPriceByProduct.get(b.productId);
  const exitRaw = isLong ? mp?.bid : mp?.ask;
  const exitPrice = exitRaw != null ? toBigDecimal(exitRaw) : oracle;
  const notional = size.abs().times(exitPrice);

  const netEntryRaw = netEntryByProduct.get(b.productId);
  let entry = '-';
  let pnlStr: string;

  if (netEntryRaw != null) {
    const netEntry = toBigDecimal(netEntryRaw);
    if (!amount.isZero()) {
      entry = netEntry.div(amount).abs().toFixed(2);
    }
    const pnl = removeDecimals(amount.times(exitPrice).minus(netEntry));
    pnlStr = fmtPnl(pnl.toNumber());
  } else {
    pnlStr = chalk.dim('-');
  }

  return [
    nameById.get(b.productId) ?? `#${b.productId}`,
    side,
    size.abs().toFixed(6),
    fmtUsd(notional.toNumber()),
    entry,
    exitPrice.toFixed(2),
    pnlStr,
    mode,
  ];
}

function fmtPnl(n: number): string {
  const s = fmtUsd(Math.abs(n));
  if (n >= 0) return chalk.green(`+${s}`);
  return chalk.red(`-${s}`);
}
