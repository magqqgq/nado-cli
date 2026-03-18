import { ProductEngineType } from '@nadohq/client';
import chalk from 'chalk';
import { Argument, Command, Option } from 'commander';

import {
  cancelAllProductOrders,
  cancelAndPlace,
  cancelOrders,
  cancelProductOrders,
  cancelTriggerOrders,
  cancelTriggerProductOrders,
  closeAllPositions,
  closePosition,
  placeOrder,
  placeOrderWithTpSl,
  placeTriggerOrder,
  placeTpSlFromPosition,
  placeTwapOrder,
  type TriggerType,
} from '../handlers/trade.js';
import {
  resolveMarketArg,
  resolveMarketArgs,
  runConfirmed,
  splitMarketArgs,
} from './helpers.js';

const TRIGGER_TYPES: TriggerType[] = [
  'oracle_price_above',
  'oracle_price_below',
  'last_price_above',
  'last_price_below',
  'mid_price_above',
  'mid_price_below',
];

export function createTradeCommand(): Command {
  const trade = new Command('trade').description(
    'Trading commands: long, short, buy, sell, close, cancel, twap, trigger, tp, sl',
  );

  addPerpCommand(trade, 'long', 'long');
  addPerpCommand(trade, 'short', 'short');
  addSpotCommand(trade, 'buy', 'long');
  addSpotCommand(trade, 'sell', 'short');
  addTpSlCommand(trade, 'tp', 'tp');
  addTpSlCommand(trade, 'sl', 'sl');

  trade
    .command('close')
    .description('Close an open position (cross or isolated)')
    .argument('<market>', 'Symbol, name, or product ID (e.g. BTC, ETH, 1)')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .action(
      async (marketArg: string, opts: { slippage: string }, cmd: Command) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          const slippage = parseFloat(opts.slippage);

          const summary = [
            '',
            chalk.bold(`  Close ${m.marketName} position`),
            `  Slippage: ${slippage}%`,
            '',
          ].join('\n');

          return {
            summary,
            execute: () =>
              closePosition(ctx, {
                productId: m.productId,
                slippagePct: slippage,
              }),
          };
        });
      },
    );

  trade
    .command('close-all')
    .description('Close all open perp positions')
    .addOption(
      new Option(
        '-s, --side <side>',
        'Filter: close only long or short positions',
      ).choices(['long', 'short']),
    )
    .option(
      '--product-ids <ids>',
      'Filter by markets (comma-separated symbols or IDs)',
      splitMarketArgs,
    )
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .action(
      async (
        opts: { side?: string; productIds?: string[]; slippage: string },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const slippage = parseFloat(opts.slippage);

          let productIds: number[] | undefined;
          if (opts.productIds) {
            const resolved = await resolveMarketArgs(ctx, opts.productIds);
            productIds = resolved.map((m) => m.productId);
          }

          const filters: string[] = [];
          if (opts.side) filters.push(`  Side:     ${opts.side}`);
          if (productIds) filters.push(`  Markets:  ${productIds.join(', ')}`);

          const summary = [
            '',
            chalk.bold('  Close all open positions'),
            ...filters,
            `  Slippage: ${slippage}%`,
            '',
          ].join('\n');

          return {
            summary,
            execute: () =>
              closeAllPositions(ctx, {
                slippagePct: slippage,
                productIds,
                side: opts.side as 'long' | 'short' | undefined,
              }),
          };
        });
      },
    );

  trade
    .command('cancel')
    .description('Cancel specific orders by digest')
    .argument('<market>', 'Market the orders belong to')
    .argument(
      '<digests...>',
      'Order digests to cancel (from "nado account orders")',
    )
    .action(
      async (
        marketArg: string,
        digests: string[],
        _opts: unknown,
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          const productIds = digests.map(() => m.productId);

          const summary = [
            '',
            chalk.bold(
              `  Cancel ${digests.length} order(s) on ${m.marketName}`,
            ),
            ...digests.map((d) => chalk.dim(`  • ${d}`)),
            '',
          ].join('\n');

          return {
            summary,
            execute: () => cancelOrders(ctx, { productIds, digests }),
          };
        });
      },
    );

  trade
    .command('cancel-all')
    .description(
      'Cancel all open orders and trigger orders (TP/SL/TWAP) for a market',
    )
    .argument('<market>', 'Symbol, name, or product ID')
    .action(async (marketArg: string, _opts: unknown, cmd: Command) => {
      await runConfirmed(cmd, async (ctx) => {
        const m = await resolveMarketArg(ctx, marketArg);

        const summary = [
          '',
          chalk.bold(`  Cancel all orders on ${m.marketName}`),
          chalk.dim('  Includes limit orders and trigger orders (TP/SL/TWAP)'),
          '',
        ].join('\n');

        return {
          summary,
          execute: () =>
            cancelAllProductOrders(ctx, { productIds: [m.productId] }),
        };
      });
    });

  trade
    .command('cancel-trigger')
    .description(
      'Cancel specific trigger orders (TWAP, stop-loss, take-profit) by digest',
    )
    .argument('<market>', 'Market the trigger orders belong to')
    .argument(
      '<digests...>',
      'Trigger order digests (from "nado account trigger-orders")',
    )
    .action(
      async (
        marketArg: string,
        digests: string[],
        _opts: unknown,
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          const productIds = digests.map(() => m.productId);

          const summary = [
            '',
            chalk.bold(
              `  Cancel ${digests.length} trigger order(s) on ${m.marketName}`,
            ),
            ...digests.map((d) => chalk.dim(`  • ${d}`)),
            '',
          ].join('\n');

          return {
            summary,
            execute: () => cancelTriggerOrders(ctx, { productIds, digests }),
          };
        });
      },
    );

  trade
    .command('cancel-trigger-all')
    .description(
      'Cancel all trigger orders (TWAP, stop-loss, take-profit) for a market',
    )
    .argument('<market>', 'Symbol, name, or product ID')
    .action(async (marketArg: string, _opts: unknown, cmd: Command) => {
      await runConfirmed(cmd, async (ctx) => {
        const m = await resolveMarketArg(ctx, marketArg);

        const summary = [
          '',
          chalk.bold(`  Cancel all trigger orders on ${m.marketName}`),
          '',
        ].join('\n');

        return {
          summary,
          execute: () =>
            cancelTriggerProductOrders(ctx, {
              productIds: [m.productId],
            }),
        };
      });
    });

  trade
    .command('cancel-and-place')
    .description('Atomically cancel orders and place a new one')
    .argument('<market>', 'Market for the new order')
    .addArgument(sideArgument())
    .argument('<amount>', 'Order size in base units')
    .requiredOption(
      '--cancel-digests <digests>',
      'Comma-separated order digests to cancel',
      splitMarketArgs,
    )
    .requiredOption(
      '--cancel-market <market>',
      'Market the cancelled orders belong to',
    )
    .option('-p, --price <price>', 'Limit price (omit for market order)')
    .option('-m, --margin <mode>', 'Margin mode: cross or isolated', 'cross')
    .option('--leverage <leverage>', 'Leverage for isolated margin')
    .option('--tif <tif>', 'Time in force: gtc, ioc, fok, post_only')
    .option('--reduce-only', 'Reduce-only order')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .action(
      async (
        marketArg: string,
        side: string,
        amountStr: string,
        opts: {
          cancelDigests: string[];
          cancelMarket: string;
          price?: string;
          margin: string;
          leverage?: string;
          tif?: string;
          reduceOnly?: boolean;
          slippage: string;
        },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          const cancelM = await resolveMarketArg(ctx, opts.cancelMarket);
          const amount = parseFloat(amountStr);
          const price = opts.price ? parseFloat(opts.price) : undefined;
          const cancelProductIds = opts.cancelDigests.map(
            () => cancelM.productId,
          );

          const summary = [
            '',
            chalk.bold(
              `  Cancel ${opts.cancelDigests.length} order(s) on ${cancelM.marketName}`,
            ),
            ...opts.cancelDigests.map((d) => chalk.dim(`  • ${d}`)),
            '',
            chalk.bold(`  + Place ${side} ${amount} ${m.marketName}`),
            `  Type:     ${price ? `limit @ $${price}` : 'market'}`,
            `  Margin:   ${opts.margin}`,
            opts.leverage ? `  Leverage: ${opts.leverage}x` : null,
            opts.tif ? `  TIF:      ${opts.tif}` : null,
            opts.reduceOnly ? '  Reduce:   yes' : null,
            !price ? `  Slippage: ${opts.slippage}%` : null,
            '',
          ]
            .filter((line): line is string => line != null)
            .join('\n');

          return {
            summary,
            execute: () =>
              cancelAndPlace(ctx, {
                cancelProductIds,
                cancelDigests: opts.cancelDigests,
                productId: m.productId,
                side: side as 'long' | 'short',
                amount,
                price,
                marginMode: opts.margin as 'cross' | 'isolated',
                leverage: opts.leverage ? parseFloat(opts.leverage) : undefined,
                timeInForce: opts.tif,
                reduceOnly: opts.reduceOnly ?? false,
                slippagePct: parseFloat(opts.slippage),
              }),
          };
        });
      },
    );

  trade
    .command('twap')
    .description('Place a TWAP order (split across time)')
    .argument('<market>', 'Symbol, name, or product ID')
    .addArgument(sideArgument())
    .argument('<amount>', 'Total order size in base units')
    .argument('<duration>', 'Duration in minutes')
    .option('--interval <seconds>', 'Seconds between sub-orders', '30')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .option('--reduce-only', 'Reduce-only order')
    .action(
      async (
        marketArg: string,
        side: string,
        amountStr: string,
        durationStr: string,
        opts: { interval: string; slippage: string; reduceOnly?: boolean },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          const amount = parseFloat(amountStr);
          const duration = parseFloat(durationStr);
          const interval = parseInt(opts.interval, 10);
          const numOrders = Math.floor((duration * 60) / interval) + 1;

          const summary = [
            '',
            chalk.bold(
              `  TWAP ${side} ${amount} ${m.marketName} over ${duration}min`,
            ),
            `  Sub-orders: ~${numOrders}`,
            `  Interval:   ${interval}s`,
            `  Slippage:   ${opts.slippage}%`,
            opts.reduceOnly ? '  Reduce:     yes' : null,
            '',
          ]
            .filter((line): line is string => line != null)
            .join('\n');

          return {
            summary,
            execute: () =>
              placeTwapOrder(ctx, {
                productId: m.productId,
                side: side as 'long' | 'short',
                amount,
                durationMinutes: duration,
                intervalSeconds: interval,
                slippagePct: parseFloat(opts.slippage),
                reduceOnly: opts.reduceOnly,
              }),
          };
        });
      },
    );

  trade
    .command('trigger')
    .description('Place a trigger order (stop-loss, take-profit)')
    .argument('<market>', 'Symbol, name, or product ID')
    .addArgument(sideArgument())
    .argument('<amount>', 'Order size in base units')
    .requiredOption(
      '--trigger-price <price>',
      'Price at which the trigger fires',
    )
    .addOption(
      new Option('--trigger-type <type>', 'Trigger condition')
        .choices(TRIGGER_TYPES)
        .makeOptionMandatory(),
    )
    .option('-p, --price <price>', 'Limit price (omit for stop-market)')
    .option('-m, --margin <mode>', 'Margin mode: cross or isolated', 'cross')
    .option('--leverage <leverage>', 'Leverage for isolated margin')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .option(
      '--no-reduce-only',
      'Allow increasing position (default: reduce-only)',
    )
    .action(
      async (
        marketArg: string,
        side: string,
        amountStr: string,
        opts: {
          triggerPrice: string;
          triggerType: string;
          price?: string;
          margin: string;
          leverage?: string;
          slippage: string;
          reduceOnly: boolean;
        },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(ctx, marketArg);
          const amount = parseFloat(amountStr);
          const triggerPrice = parseFloat(opts.triggerPrice);
          const price = opts.price ? parseFloat(opts.price) : undefined;

          const summary = [
            '',
            chalk.bold(`  Trigger ${side} ${amount} ${m.marketName}`),
            `  Trigger:  ${opts.triggerType} @ $${triggerPrice}`,
            `  Order:    ${price ? `limit @ $${price}` : 'market'}`,
            `  Margin:   ${opts.margin}`,
            opts.leverage ? `  Leverage: ${opts.leverage}x` : null,
            `  Reduce:   ${opts.reduceOnly ? 'yes' : 'no'}`,
            '',
          ]
            .filter((line): line is string => line != null)
            .join('\n');

          return {
            summary,
            execute: () =>
              placeTriggerOrder(ctx, {
                productId: m.productId,
                side: side as 'long' | 'short',
                amount,
                triggerPrice,
                triggerType: opts.triggerType as TriggerType,
                price,
                marginMode: opts.margin as 'cross' | 'isolated',
                leverage: opts.leverage ? parseFloat(opts.leverage) : undefined,
                slippagePct: parseFloat(opts.slippage),
                reduceOnly: opts.reduceOnly,
              }),
          };
        });
      },
    );

  return trade;
}

function sideArgument(): Argument {
  return new Argument('<side>', 'Order side: long or short').choices([
    'long',
    'short',
  ]);
}

function addPerpCommand(
  parent: Command,
  name: 'long' | 'short',
  side: 'long' | 'short',
): void {
  const label = side === 'long' ? 'Long' : 'Short';

  parent
    .command(name)
    .description(`Place a perp ${side} order`)
    .argument('<market>', 'Symbol, name, or product ID (e.g. BTC, ETH, 1)')
    .argument('<amount>', 'Order size in base units (e.g. 0.01)')
    .option('-p, --price <price>', 'Limit price (omit for market order)')
    .option('-m, --margin <mode>', 'Margin mode: cross or isolated', 'cross')
    .option('--leverage <leverage>', 'Leverage for isolated margin')
    .option('--tif <tif>', 'Time in force: gtc, ioc, fok, post_only')
    .option('--reduce-only', 'Reduce-only order')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .option('--tp <price>', 'Take-profit trigger price')
    .option('--sl <price>', 'Stop-loss trigger price')
    .action(
      async (
        marketArg: string,
        amountStr: string,
        opts: {
          price?: string;
          margin: string;
          leverage?: string;
          tif?: string;
          reduceOnly?: boolean;
          slippage: string;
          tp?: string;
          sl?: string;
        },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(
            ctx,
            marketArg,
            ProductEngineType.PERP,
          );
          const amount = parseFloat(amountStr);
          const price = opts.price ? parseFloat(opts.price) : undefined;
          const tp = opts.tp ? parseFloat(opts.tp) : undefined;
          const sl = opts.sl ? parseFloat(opts.sl) : undefined;
          const hasTpSl = tp != null || sl != null;

          const tpTriggerType =
            side === 'long' ? 'oracle_price_above' : 'oracle_price_below';
          const slTriggerType =
            side === 'long' ? 'oracle_price_below' : 'oracle_price_above';

          const summary = [
            '',
            chalk.bold(`  ${label} ${amount} ${m.marketName}`),
            `  Type:     ${price ? `limit @ $${price}` : 'market'}`,
            `  Margin:   ${opts.margin}`,
            opts.leverage ? `  Leverage: ${opts.leverage}x` : null,
            opts.tif ? `  TIF:      ${opts.tif}` : null,
            opts.reduceOnly ? '  Reduce:   yes' : null,
            !price ? `  Slippage: ${opts.slippage}%` : null,
            tp != null
              ? `  TP:       $${tp} (${tpTriggerType}, stop-market)`
              : null,
            sl != null
              ? `  SL:       $${sl} (${slTriggerType}, stop-market)`
              : null,
            '',
          ]
            .filter((line): line is string => line != null)
            .join('\n');

          const orderArgs = {
            productId: m.productId,
            side,
            amount,
            price,
            marginMode: opts.margin as 'cross' | 'isolated',
            leverage: opts.leverage ? parseFloat(opts.leverage) : undefined,
            timeInForce: opts.tif,
            reduceOnly: opts.reduceOnly ?? false,
            slippagePct: parseFloat(opts.slippage),
          };

          return {
            summary,
            execute: () =>
              hasTpSl
                ? placeOrderWithTpSl(ctx, { order: orderArgs, tp, sl })
                : placeOrder(ctx, { orders: orderArgs }),
          };
        });
      },
    );
}

function addSpotCommand(
  parent: Command,
  name: 'buy' | 'sell',
  side: 'long' | 'short',
): void {
  const label = side === 'long' ? 'Buy' : 'Sell';

  parent
    .command(name)
    .description(`${label} a spot token`)
    .argument('<market>', 'Symbol, name, or product ID (e.g. BTC, ETH, 2)')
    .argument('<amount>', 'Order size in base units (e.g. 0.1)')
    .option('-p, --price <price>', 'Limit price (omit for market order)')
    .option('--tif <tif>', 'Time in force: gtc, ioc, fok, post_only')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .option('--no-borrow', 'Disallow borrowing (sets spotLeverage to false)')
    .action(
      async (
        marketArg: string,
        amountStr: string,
        opts: {
          price?: string;
          tif?: string;
          slippage: string;
          borrow: boolean;
        },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(
            ctx,
            marketArg,
            ProductEngineType.SPOT,
          );
          const amount = parseFloat(amountStr);
          const price = opts.price ? parseFloat(opts.price) : undefined;

          const summary = [
            '',
            chalk.bold(`  ${label} ${amount} ${m.marketName}`),
            `  Type:     ${price ? `limit @ $${price}` : 'market'}`,
            opts.tif ? `  TIF:      ${opts.tif}` : null,
            !opts.borrow ? '  Borrow:   no' : null,
            !price ? `  Slippage: ${opts.slippage}%` : null,
            '',
          ]
            .filter((line): line is string => line != null)
            .join('\n');

          return {
            summary,
            execute: () =>
              placeOrder(ctx, {
                orders: {
                  productId: m.productId,
                  side,
                  amount,
                  price,
                  timeInForce: opts.tif,
                  slippagePct: parseFloat(opts.slippage),
                  spotLeverage: opts.borrow,
                },
              }),
          };
        });
      },
    );
}

function addTpSlCommand(
  parent: Command,
  name: 'tp' | 'sl',
  type: 'tp' | 'sl',
): void {
  const label = type === 'tp' ? 'Take-profit' : 'Stop-loss';

  parent
    .command(name)
    .description(
      `Place a ${label.toLowerCase()} trigger order on an existing position`,
    )
    .argument('<market>', 'Symbol, name, or product ID (e.g. BTC, ETH, 1)')
    .argument('<trigger-price>', 'Trigger price')
    .argument('[amount]', 'Order size (omit to close entire position)')
    .option('-p, --price <price>', 'Limit price (stop-limit instead of stop-market)')
    .option('-m, --margin <mode>', 'Margin mode: cross or isolated', 'cross')
    .option('--leverage <leverage>', 'Leverage for isolated margin')
    .option('--slippage <pct>', 'Slippage tolerance %', '2')
    .action(
      async (
        marketArg: string,
        triggerPriceStr: string,
        amountStr: string | undefined,
        opts: {
          price?: string;
          margin: string;
          leverage?: string;
          slippage: string;
        },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const m = await resolveMarketArg(
            ctx,
            marketArg,
            ProductEngineType.PERP,
          );
          const triggerPrice = parseFloat(triggerPriceStr);
          const amount = amountStr ? parseFloat(amountStr) : undefined;
          const price = opts.price ? parseFloat(opts.price) : undefined;

          const summary = [
            '',
            chalk.bold(`  ${label} on ${m.marketName}`),
            `  Trigger:  $${triggerPrice}`,
            amount != null
              ? `  Amount:   ${amount}`
              : '  Amount:   full position',
            `  Order:    ${price ? `stop-limit @ $${price}` : 'stop-market'}`,
            `  Margin:   ${opts.margin}`,
            opts.leverage ? `  Leverage: ${opts.leverage}x` : null,
            !price ? `  Slippage: ${opts.slippage}%` : null,
            '',
          ]
            .filter((line): line is string => line != null)
            .join('\n');

          return {
            summary,
            execute: () =>
              placeTpSlFromPosition(ctx, {
                productId: m.productId,
                triggerPrice,
                type,
                amount,
                price,
                marginMode: opts.margin as 'cross' | 'isolated',
                leverage: opts.leverage ? parseFloat(opts.leverage) : undefined,
                slippagePct: parseFloat(opts.slippage),
              }),
          };
        });
      },
    );
}
