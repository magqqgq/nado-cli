import { toPrintableObject } from '@nadohq/client';
import { Command } from 'commander';

import {
  getAllMarkets,
  getCandlesticks,
  getFundingRate,
  getMarketLiquidity,
  getMarketPrice,
  getMarketPrices,
  getTickers,
  watchOrderbook,
} from '../handlers/market.js';
import { resolveMarketArg, resolveMarketArgs, run, runWatch } from './helpers.js';

export function createMarketCommand(): Command {
  const market = new Command('market').description('Market data commands');

  market
    .command('price')
    .description('Get best bid/ask for a market')
    // We never really call a perp ETH-PERP on the FE, the backend returned endpoint uses market names from the old Vertex days and was never changed
    // We could ask them to change it to ETHUSDT0 etc if we want
    .argument('<market>', 'Symbol, name, or product ID (e.g. BTC, ETH-PERP, 2)')
    .action(async (marketArg: string, _opts: unknown, cmd: Command) => {
      await run(cmd, async (ctx) => {
        const m = await resolveMarketArg(ctx, marketArg);
        const result = await getMarketPrice(ctx, { productId: m.productId });
        result.headers = ['Market', 'Product', 'Bid', 'Ask'];
        result.rows = result.rows?.map((row) => [m.marketName, ...row]);
        return result;
      });
    });

  market
    .command('prices')
    .description('Get bid/ask for multiple markets')
    .argument('<markets...>', 'Symbols, names, or product IDs')
    .action(async (marketArgs: string[], _opts: unknown, cmd: Command) => {
      await run(cmd, async (ctx) => {
        const resolved = await resolveMarketArgs(ctx, marketArgs);
        const productIds = resolved.map((m) => m.productId);
        const result = await getMarketPrices(ctx, { productIds });

        const printed = toPrintableObject(result.data) as { marketPrices: Array<{ productId: number; bid?: string; ask?: string }> };
        const prices = printed.marketPrices ?? [];
        const byId = new Map(prices.map((p) => [p.productId, p]));
        result.headers = ['Market', 'Product', 'Bid', 'Ask'];
        result.rows = resolved.map((m) => {
          const p = byId.get(m.productId);
          return [
            m.marketName,
            String(m.productId),
            p?.bid ?? '-',
            p?.ask ?? '-',
          ];
        });

        return result;
      });
    });

  market
    .command('orderbook')
    .description('Get orderbook depth for a market')
    .argument('<market>', 'Symbol, name, or product ID')
    .option(
      '-d, --depth <depth>',
      'Minimum depth in price ticks per side',
      '10',
    )
    .option('-w, --watch', 'Watch orderbook in real-time via WebSocket')
    .action(
      async (
        marketArg: string,
        opts: { depth: string; watch?: boolean },
        cmd: Command,
      ) => {
        if (opts.watch) {
          await runWatch(cmd, async (ctx) => {
            const m = await resolveMarketArg(ctx, marketArg);
            await watchOrderbook(ctx, {
              productId: m.productId,
              depth: parseInt(opts.depth, 10),
              marketName: m.marketName,
            });
          });
        } else {
          await run(cmd, async (ctx) => {
            const m = await resolveMarketArg(ctx, marketArg);
            return getMarketLiquidity(ctx, {
              productId: m.productId,
              depth: parseInt(opts.depth, 10),
            });
          });
        }
      },
    );

  market
    .command('candles')
    .description('Get candlestick (OHLCV) data for a market')
    .argument('<market>', 'Symbol, name, or product ID')
    .option(
      '-p, --period <seconds>',
      'Candlestick period in seconds (60, 300, 900, 3600, 14400, 86400)',
      '3600',
    )
    .option('-l, --limit <count>', 'Number of candles to return', '20')
    .action(
      async (
        marketArg: string,
        opts: { period: string; limit: string },
        cmd: Command,
      ) => {
        await run(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          return getCandlesticks(ctx, {
            productId: m.productId,
            period: parseInt(opts.period, 10),
            limit: parseInt(opts.limit, 10),
          });
        });
      },
    );

  market
    .command('funding')
    .description('Get current funding rate for a perp market')
    .argument('<market>', 'Perp symbol, name, or product ID')
    .action(async (marketArg: string, _opts: unknown, cmd: Command) => {
      await run(cmd, async (ctx) => {
        const m = await resolveMarketArg(ctx, marketArg);
        return getFundingRate(ctx, { productId: m.productId });
      });
    });

  market
    .command('tickers')
    .description('Get 24h ticker data for all markets')
    .option('-m, --market <type>', 'Filter by market type: spot or perp')
    .action(async (opts: { market?: string }, cmd: Command) => {
      await run(cmd, (ctx) =>
        getTickers(ctx, {
          market: opts.market as 'spot' | 'perp' | undefined,
        }),
      );
    });

  market
    .command('markets')
    .description('List all available markets')
    .action(async (_opts: unknown, cmd: Command) => {
      await run(cmd, (ctx) => getAllMarkets(ctx));
    });

  return market;
}
