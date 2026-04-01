import type { BalanceSide, BalanceWithProduct } from '@nadohq/client';
import {
  addDecimals,
  getOrderNonce,
  packOrderAppendix,
  ProductEngineType,
  removeDecimals,
  toBigDecimal,
} from '@nadohq/client';
import BigNumber from 'bignumber.js';

import chalk from 'chalk';

import type { NadoContext } from '../context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { fmtProductIds } from '../utils/formatting.js';
import {
  buildEngineOrder,
  buildPriceTriggerOrder,
  calculateTwapExpiration,
  calculateTwapPerOrderAmounts,
  DEFAULT_SLIPPAGE_PCT,
  resolveMarketData,
  roundToIncrement,
  toExecutionType,
  toMutationAmountInput,
  toMutationPriceInput,
} from '../utils/orderBuilder.js';
import { requireSigner } from '../utils/requireSigner.js';
import type { CommandResult } from './types.js';

type TpSlTriggerType = 'oracle_price_above' | 'oracle_price_below';

/**
 * Matches the trade app's TPSL_MAX_ORDER_SIZE_WITH_DECIMALS (1e27 in X18).
 * Used for full-position TP/SL so the order covers the entire position even
 * if it grows after placement.  1e9 human units → 1e27 after addDecimals.
 */
const TPSL_MAX_ORDER_SIZE = 1e9;

const REDUCE_ONLY_IOC_APPENDIX = packOrderAppendix({
  orderExecutionType: 'ioc',
  reduceOnly: true,
});

const REDUCE_ONLY_IOC_ISOLATED_APPENDIX = packOrderAppendix({
  orderExecutionType: 'ioc',
  reduceOnly: true,
  isolated: { margin: 0 },
});

function warnOnCancelFailure(label: string) {
  return (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(chalk.yellow(`Warning: ${label} failed: ${msg}`));
  };
}

// ---------------------------------------------------------------------------
// place_order (buy / sell)
// ---------------------------------------------------------------------------

export interface PlaceOrderSingle {
  productId: number;
  side: BalanceSide;
  amount: number;
  price?: number;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  timeInForce?: string;
  reduceOnly?: boolean;
  slippagePct?: number;
  spotLeverage?: boolean;
  borrowMargin?: boolean;
}

export interface PlaceOrderArgs {
  orders: PlaceOrderSingle | PlaceOrderSingle[];
}

export async function placeOrder(
  ctx: NadoContext,
  args: PlaceOrderArgs,
): Promise<CommandResult> {
  requireSigner('place_order', ctx);

  const orderList = Array.isArray(args.orders) ? args.orders : [args.orders];

  try {
    const uniqueProductIds = [...new Set(orderList.map((o) => o.productId))];
    const marketDataMap = new Map(
      await Promise.all(
        uniqueProductIds.map(async (pid) => {
          const md = await resolveMarketData(ctx.client, pid);
          return [pid, md] as const;
        }),
      ),
    );

    const built = await Promise.all(
      orderList.map(async (o) => {
        const isMarketOrder = o.price == null;
        const executionType = isMarketOrder
          ? 'ioc'
          : toExecutionType(o.timeInForce ?? 'gtc');

        const orderParams = await buildEngineOrder({
          client: ctx.client,
          productId: o.productId,
          amount: o.side === 'short' ? -o.amount : o.amount,
          price: o.price,
          slippagePct: o.slippagePct ?? DEFAULT_SLIPPAGE_PCT,
          orderExecutionType: executionType,
          reduceOnly: o.reduceOnly ?? false,
          marginMode: o.marginMode ?? 'cross',
          leverage: o.leverage,
          marketData: marketDataMap.get(o.productId),
        });

        return {
          ...orderParams,
          order: {
            subaccountOwner: ctx.subaccountOwner,
            subaccountName: ctx.subaccountName,
            ...orderParams.order,
          },
          spotLeverage: o.spotLeverage,
          borrowMargin: o.borrowMargin,
        };
      }),
    );

    const data = await ctx.client.market.placeOrders({ orders: built });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'place_order',
      `Failed to place ${orderList.length} order(s)`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// place_order with inline TP/SL
// ---------------------------------------------------------------------------

export interface PlaceOrderWithTpSlArgs {
  order: PlaceOrderSingle;
  tp?: number;
  sl?: number;
}

export async function placeOrderWithTpSl(
  ctx: NadoContext,
  args: PlaceOrderWithTpSlArgs,
): Promise<CommandResult> {
  requireSigner('place_order', ctx);

  const orderResult = await placeOrder(ctx, { orders: args.order });

  const resultData = orderResult.data as {
    data?: Array<{ digest?: string }> | { digest?: string };
  };
  const digest: string | undefined = Array.isArray(resultData.data)
    ? resultData.data[0]?.digest
    : resultData.data?.digest;
  const isLimitOrder = args.order.price != null;
  const closeSide: BalanceSide = args.order.side === 'long' ? 'short' : 'long';

  const buildTriggerArgs = (
    triggerPrice: number,
    triggerType: TpSlTriggerType,
  ): PlaceTriggerOrderArgs => ({
    productId: args.order.productId,
    side: closeSide,
    amount: args.order.amount,
    triggerPrice,
    triggerType,
    reduceOnly: true,
    marginMode: args.order.marginMode,
    leverage: args.order.leverage,
    slippagePct: args.order.slippagePct,
  });

  const dependency =
    isLimitOrder && digest ? { digest, onPartialFill: true } : undefined;

  const triggerPromises: Promise<CommandResult>[] = [];

  if (args.tp != null) {
    const tpTriggerType: TpSlTriggerType =
      args.order.side === 'long' ? 'oracle_price_above' : 'oracle_price_below';
    triggerPromises.push(
      placeTriggerOrderWithDependency(
        ctx,
        buildTriggerArgs(args.tp, tpTriggerType),
        dependency,
      ),
    );
  }

  if (args.sl != null) {
    const slTriggerType: TpSlTriggerType =
      args.order.side === 'long' ? 'oracle_price_below' : 'oracle_price_above';
    triggerPromises.push(
      placeTriggerOrderWithDependency(
        ctx,
        buildTriggerArgs(args.sl, slTriggerType),
        dependency,
      ),
    );
  }

  const triggerResults = await Promise.all(triggerPromises);

  return {
    data: {
      order: orderResult.data,
      tp: args.tp != null ? triggerResults.shift()?.data : undefined,
      sl: args.sl != null ? triggerResults.shift()?.data : undefined,
    },
  };
}

async function placeTriggerOrderWithDependency(
  ctx: NadoContext,
  args: PlaceTriggerOrderArgs,
  dependency?: { digest: string; onPartialFill: boolean },
): Promise<CommandResult> {
  requireSigner('place_trigger_order', ctx);

  try {
    const marketData = await resolveMarketData(ctx.client, args.productId);

    const orderParams = await buildPriceTriggerOrder({
      client: ctx.client,
      productId: args.productId,
      amount: args.side === 'short' ? -args.amount : args.amount,
      price: args.price,
      triggerPrice: args.triggerPrice,
      slippagePct: args.slippagePct ?? DEFAULT_SLIPPAGE_PCT,
      reduceOnly: args.reduceOnly ?? true,
      marginMode: args.marginMode ?? 'cross',
      leverage: args.leverage,
      marketData,
    });

    const roundedTriggerPrice = toMutationPriceInput(
      new BigNumber(args.triggerPrice),
      marketData.priceIncrement,
    );

    const data = await ctx.client.market.placeTriggerOrder({
      productId: orderParams.productId,
      order: {
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
        ...orderParams.order,
      },
      triggerCriteria: {
        type: 'price' as const,
        criteria: {
          triggerPrice: roundedTriggerPrice,
          type: args.triggerType,
          dependency,
        },
      },
      borrowMargin: args.borrowMargin,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'place_trigger_order',
      `Failed to place TP/SL trigger ${args.side} order for product ${args.productId}`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// place TP/SL from existing position
// ---------------------------------------------------------------------------

export interface PlaceTpSlFromPositionArgs {
  productId: number;
  triggerPrice: number;
  type: 'tp' | 'sl';
  amount?: number;
  price?: number;
  slippagePct?: number;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
}

export async function placeTpSlFromPosition(
  ctx: NadoContext,
  args: PlaceTpSlFromPositionArgs,
): Promise<CommandResult> {
  requireSigner('place_trigger_order', ctx);

  try {
    const [summary, isolatedPositions] = await Promise.all([
      ctx.client.subaccount.getSubaccountSummary({
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
      }),
      ctx.client.subaccount
        .getIsolatedPositions({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
        })
        .catch(() => []),
    ]);

    const crossBalance = summary.balances.find(
      (b) =>
        b.productId === args.productId && b.type === ProductEngineType.PERP,
    );
    const hasCrossPosition = crossBalance && !crossBalance.amount.isZero();

    const isolatedPos = isolatedPositions.find(
      (p) =>
        p.baseBalance.productId === args.productId &&
        !p.baseBalance.amount.isZero(),
    );

    if (!hasCrossPosition && !isolatedPos) {
      throw new Error(
        `No open position found for product ${args.productId}. ` +
          'Use "nado account summary" to check current positions.',
      );
    }

    const balance = hasCrossPosition ? crossBalance : isolatedPos!.baseBalance;
    const positionSide: BalanceSide = balance.amount.isPositive()
      ? 'long'
      : 'short';
    const closeSide: BalanceSide = positionSide === 'long' ? 'short' : 'long';

    const isTriggerPriceAbove =
      positionSide === 'long' ? args.type === 'tp' : args.type !== 'tp';
    const triggerType: TpSlTriggerType = isTriggerPriceAbove
      ? 'oracle_price_above'
      : 'oracle_price_below';

    const amount = args.amount ?? TPSL_MAX_ORDER_SIZE;

    const result = await placeTriggerOrder(ctx, {
      productId: args.productId,
      side: closeSide,
      amount,
      triggerPrice: args.triggerPrice,
      triggerType,
      reduceOnly: true,
      marginMode: args.marginMode,
      leverage: args.leverage,
      price: args.price,
      slippagePct: args.slippagePct,
    });

    return {
      data: {
        ...(result.data as Record<string, unknown>),
        summary: {
          type: args.type,
          productId: args.productId,
          positionSide,
          closeSide,
          triggerType,
          triggerPrice: args.triggerPrice,
          amount: args.amount ?? 'full position',
          orderType: args.price ? `stop-limit @ $${args.price}` : 'stop-market',
        },
      },
    };
  } catch (err) {
    throw new ToolExecutionError(
      'place_trigger_order',
      `Failed to place ${args.type.toUpperCase()} for product ${args.productId}`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// cancel_and_place
// ---------------------------------------------------------------------------

export interface CancelAndPlaceArgs {
  cancelProductIds: number[];
  cancelDigests: string[];
  productId: number;
  side: BalanceSide;
  amount: number;
  price?: number;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  timeInForce?: string;
  reduceOnly?: boolean;
  slippagePct?: number;
}

export async function cancelAndPlace(
  ctx: NadoContext,
  args: CancelAndPlaceArgs,
): Promise<CommandResult> {
  requireSigner('cancel_and_place', ctx);

  try {
    const isMarketOrder = args.price == null;
    const executionType = isMarketOrder
      ? 'ioc'
      : toExecutionType(args.timeInForce ?? 'gtc');

    const orderParams = await buildEngineOrder({
      client: ctx.client,
      productId: args.productId,
      amount: args.side === 'short' ? -args.amount : args.amount,
      price: args.price,
      slippagePct: args.slippagePct ?? DEFAULT_SLIPPAGE_PCT,
      orderExecutionType: executionType,
      reduceOnly: args.reduceOnly ?? false,
      marginMode: args.marginMode ?? 'cross',
      leverage: args.leverage,
    });

    const data = await ctx.client.market.cancelAndPlace({
      cancelOrders: {
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
        productIds: args.cancelProductIds,
        digests: args.cancelDigests,
      },
      placeOrder: {
        ...orderParams,
        order: {
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
          ...orderParams.order,
        },
      },
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'cancel_and_place',
      'Failed to cancel and place order. Verify the digests are valid using "nado account orders".',
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// close_position
// ---------------------------------------------------------------------------

export interface ClosePositionArgs {
  productId: number;
  slippagePct?: number;
}

export async function closePosition(
  ctx: NadoContext,
  args: ClosePositionArgs,
): Promise<CommandResult> {
  requireSigner('close_position', ctx);
  const slippagePct = args.slippagePct ?? DEFAULT_SLIPPAGE_PCT;

  try {
    // 1. Cancel open orders on this product to free margin
    await Promise.all([
      ctx.client.market
        .cancelProductOrders({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
          productIds: [args.productId],
        })
        .catch(warnOnCancelFailure('cancel open orders')),
      ctx.client.market
        .cancelTriggerProductOrders({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
          productIds: [args.productId],
        })
        .catch(warnOnCancelFailure('cancel trigger orders')),
    ]);

    // 2. Query positions + market data
    const [summary, isolatedPositions, allMarkets] = await Promise.all([
      ctx.client.subaccount.getSubaccountSummary({
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
      }),
      ctx.client.subaccount
        .getIsolatedPositions({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
        })
        .catch(() => []),
      ctx.client.market.getAllMarkets(),
    ]);

    const marketByProductId = new Map(allMarkets.map((m) => [m.productId, m]));

    const crossBalance = summary.balances.find(
      (b) =>
        b.productId === args.productId && b.type === ProductEngineType.PERP,
    );
    const hasCrossPosition = crossBalance && !crossBalance.amount.isZero();

    const isolatedPos = isolatedPositions.find(
      (p) =>
        p.baseBalance.productId === args.productId &&
        !p.baseBalance.amount.isZero(),
    );

    if (!hasCrossPosition && !isolatedPos) {
      return {
        data: {
          summary: {
            productId: args.productId,
            positionsClosed: 0,
            note:
              'No open position found (checked both cross and isolated margin). ' +
              'Cancelled any remaining orders and trigger orders (TP/SL).',
          },
        },
      };
    }

    // 3. Build close order using orderbook price with slippage
    const balance = hasCrossPosition ? crossBalance : isolatedPos!.baseBalance;
    const marginMode = hasCrossPosition ? 'cross' : 'isolated';
    const marketPrice = await ctx.client.market.getLatestMarketPrice({
      productId: args.productId,
    });
    const orderParams = buildCloseOrderFromBalance(
      balance,
      marketByProductId,
      slippagePct,
      marginMode,
      ctx.subaccountOwner,
      ctx.subaccountName,
      marketPrice,
    );

    const result = await ctx.client.market.placeOrder(orderParams);

    const size = removeDecimals(balance.amount.abs());
    return {
      data: {
        ...result,
        summary: {
          productId: args.productId,
          marginMode,
          closedSide: balance.amount.isPositive() ? 'long' : 'short',
          closedSize: size.toFixed(),
          slippagePct: `${slippagePct}%`,
        },
      },
    };
  } catch (err) {
    throw new ToolExecutionError(
      'close_position',
      `Failed to close position for product ${args.productId}`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// close_all_positions
// ---------------------------------------------------------------------------

export interface CloseAllPositionsArgs {
  slippagePct?: number;
  productIds?: number[];
  side?: 'long' | 'short';
}

export async function closeAllPositions(
  ctx: NadoContext,
  args: CloseAllPositionsArgs,
): Promise<CommandResult> {
  requireSigner('close_all_positions', ctx);
  const slippagePct = args.slippagePct ?? DEFAULT_SLIPPAGE_PCT;

  try {
    // 1. Query positions + market data
    const [summary, isolatedPositions, allMarkets] = await Promise.all([
      ctx.client.subaccount.getSubaccountSummary({
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
      }),
      ctx.client.subaccount
        .getIsolatedPositions({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
        })
        .catch(() => []),
      ctx.client.market.getAllMarkets(),
    ]);

    const matchesFilter = (productId: number, isPositive: boolean): boolean => {
      if (args.productIds && !args.productIds.includes(productId)) return false;
      if (args.side === 'long' && !isPositive) return false;
      if (args.side === 'short' && isPositive) return false;
      return true;
    };

    const crossPositions = summary.balances.filter((b) => {
      if (b.type !== ProductEngineType.PERP) return false;
      if (b.amount.isZero()) return false;
      return matchesFilter(b.productId, b.amount.isPositive());
    });

    const filteredIsolated = isolatedPositions.filter((p) => {
      if (p.baseBalance.amount.isZero()) return false;
      return matchesFilter(
        p.baseBalance.productId,
        p.baseBalance.amount.isPositive(),
      );
    });

    if (crossPositions.length === 0 && filteredIsolated.length === 0) {
      // No open positions — clean up any orphaned trigger orders
      // (e.g. leftover TP after SL closed the position, or vice versa)
      const cleanupProductIds =
        args.productIds ??
        allMarkets
          .filter((m) => m.type === ProductEngineType.PERP)
          .map((m) => m.productId);

      if (cleanupProductIds.length > 0) {
        await ctx.client.market
          .cancelTriggerProductOrders({
            subaccountOwner: ctx.subaccountOwner,
            subaccountName: ctx.subaccountName,
            productIds: cleanupProductIds,
          })
          .catch(warnOnCancelFailure('cancel orphaned trigger orders'));
      }

      return {
        data: {
          summary: {
            positionsClosed: 0,
            note: 'No open perp positions found. Cancelled any remaining trigger orders (TP/SL).',
          },
        },
      };
    }

    // 2. Cancel open orders on affected products to free margin
    const affectedProductIds = [
      ...new Set([
        ...crossPositions.map((b) => b.productId),
        ...filteredIsolated.map((p) => p.baseBalance.productId),
      ]),
    ];

    await Promise.all([
      ctx.client.market
        .cancelProductOrders({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
          productIds: affectedProductIds,
        })
        .catch(warnOnCancelFailure('cancel open orders')),
      ctx.client.market
        .cancelTriggerProductOrders({
          subaccountOwner: ctx.subaccountOwner,
          subaccountName: ctx.subaccountName,
          productIds: affectedProductIds,
        })
        .catch(warnOnCancelFailure('cancel trigger orders')),
    ]);

    // 3. Fetch orderbook prices and build close orders
    const marketByProductId = new Map(allMarkets.map((m) => [m.productId, m]));

    const pricesResp = await ctx.client.market.getLatestMarketPrices({
      productIds: affectedProductIds,
    });
    const marketPriceByProductId = new Map(
      pricesResp.marketPrices.map(
        (mp: { productId: number; bid: BigNumber; ask: BigNumber }) => [
          mp.productId,
          { bid: mp.bid, ask: mp.ask },
        ],
      ),
    );

    const closeOrders = [
      ...crossPositions.map((b) =>
        buildCloseOrderFromBalance(
          b,
          marketByProductId,
          slippagePct,
          'cross',
          ctx.subaccountOwner,
          ctx.subaccountName,
          marketPriceByProductId.get(b.productId),
        ),
      ),
      ...filteredIsolated.map((p) =>
        buildCloseOrderFromBalance(
          p.baseBalance as BalanceWithProduct,
          marketByProductId,
          slippagePct,
          'isolated',
          ctx.subaccountOwner,
          ctx.subaccountName,
          marketPriceByProductId.get(p.baseBalance.productId),
        ),
      ),
    ];

    // 4. Submit all close orders in a single batch
    const result = await ctx.client.market.placeOrders({
      orders: closeOrders,
    });

    const positionSummary = [
      ...crossPositions.map((p) => ({
        productId: p.productId,
        marginMode: 'cross' as const,
        side: p.amount.isPositive() ? 'long' : 'short',
        size: removeDecimals(p.amount.abs()).toFixed(),
      })),
      ...filteredIsolated.map((p) => ({
        productId: p.baseBalance.productId,
        marginMode: 'isolated' as const,
        side: p.baseBalance.amount.isPositive() ? 'long' : 'short',
        size: removeDecimals(p.baseBalance.amount.abs()).toFixed(),
      })),
    ];

    return {
      data: {
        ...result,
        summary: {
          positionsClosed: closeOrders.length,
          slippagePct: `${slippagePct}%`,
          positions: positionSummary,
        },
      },
    };
  } catch (err) {
    throw new ToolExecutionError(
      'close_all_positions',
      'Failed to close all positions',
      err,
    );
  }
}

/**
 * Builds a close order from a position balance using the orderbook price.
 * Uses bid/ask from the orderbook with slippage applied, matching the trade
 * app behavior. Falls back to oracle price when the orderbook side is empty.
 *
 * Close long (sell): safeAsk × (1 − slippage)
 * Close short (buy): safeBid × (1 + slippage)
 */
function buildCloseOrderFromBalance(
  balance: BalanceWithProduct,
  marketByProductId: Map<
    number,
    { priceIncrement: BigNumber; sizeIncrement: BigNumber }
  >,
  slippagePct: number,
  marginMode: 'cross' | 'isolated',
  subaccountOwner: string,
  subaccountName: string,
  marketPrice?: { bid: BigNumber; ask: BigNumber },
): {
  productId: number;
  order: {
    subaccountOwner: string;
    subaccountName: string;
    price: string;
    amount: string;
    expiration: number;
    nonce: string;
    appendix: bigint;
  };
} {
  const market = marketByProductId.get(balance.productId);
  if (!market) {
    throw new Error(`No market found for product ${balance.productId}.`);
  }

  const closeAmount = roundToIncrement(
    balance.amount.negated(),
    market.sizeIncrement,
    BigNumber.ROUND_DOWN,
  );
  if (closeAmount.isZero()) {
    throw new Error(
      `Close amount is zero after rounding for product ${balance.productId}.`,
    );
  }

  const isBuy = closeAmount.isPositive();
  const slippageMultiplier = isBuy
    ? 1 + slippagePct / 100
    : 1 - slippagePct / 100;

  const basePrice = isBuy
    ? marketPrice?.bid.gt(0)
      ? marketPrice.bid
      : balance.oraclePrice
    : marketPrice?.ask.gt(0)
      ? marketPrice.ask
      : balance.oraclePrice;

  const closePrice = roundToIncrement(
    basePrice.times(slippageMultiplier),
    market.priceIncrement,
  );

  const appendix =
    marginMode === 'isolated'
      ? REDUCE_ONLY_IOC_ISOLATED_APPENDIX
      : REDUCE_ONLY_IOC_APPENDIX;

  return {
    productId: balance.productId,
    order: {
      subaccountOwner,
      subaccountName,
      price: toMutationPriceInput(closePrice, market.priceIncrement),
      amount: toMutationAmountInput(closeAmount, market.sizeIncrement),
      expiration: Date.now(),
      nonce: getOrderNonce(),
      appendix,
    },
  };
}

// ---------------------------------------------------------------------------
// cancel_orders
// ---------------------------------------------------------------------------

export interface CancelOrdersArgs {
  productIds: number[];
  digests: string[];
}

export async function cancelOrders(
  ctx: NadoContext,
  args: CancelOrdersArgs,
): Promise<CommandResult> {
  requireSigner('cancel_orders', ctx);

  try {
    const data = await ctx.client.market.cancelOrders({
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      productIds: args.productIds,
      digests: args.digests,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'cancel_orders',
      'Failed to cancel orders. Verify the digests are valid using get_open_orders.',
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// cancel_product_orders
// ---------------------------------------------------------------------------

export interface CancelProductOrdersArgs {
  productIds: number[];
}

export async function cancelProductOrders(
  ctx: NadoContext,
  args: CancelProductOrdersArgs,
): Promise<CommandResult> {
  requireSigner('cancel_product_orders', ctx);

  try {
    const data = await ctx.client.market.cancelProductOrders({
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      productIds: args.productIds,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'cancel_product_orders',
      `Failed to cancel orders for products ${fmtProductIds(args.productIds)}. Use get_all_markets to verify product IDs.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// cancel_all_product_orders (engine + trigger)
// ---------------------------------------------------------------------------

export async function cancelAllProductOrders(
  ctx: NadoContext,
  args: CancelProductOrdersArgs,
): Promise<CommandResult> {
  requireSigner('cancel_product_orders', ctx);

  try {
    const [engineResult, triggerResult] = await Promise.allSettled([
      ctx.client.market.cancelProductOrders({
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
        productIds: args.productIds,
      }),
      ctx.client.market.cancelTriggerProductOrders({
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
        productIds: args.productIds,
      }),
    ]);

    return {
      data: {
        orders: engineResult.status === 'fulfilled' ? engineResult.value : null,
        triggerOrders:
          triggerResult.status === 'fulfilled' ? triggerResult.value : null,
      },
    };
  } catch (err) {
    throw new ToolExecutionError(
      'cancel_product_orders',
      `Failed to cancel orders for products ${fmtProductIds(args.productIds)}. Use get_all_markets to verify product IDs.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// cancel_trigger_orders
// ---------------------------------------------------------------------------

export interface CancelTriggerOrdersArgs {
  productIds: number[];
  digests: string[];
}

export async function cancelTriggerOrders(
  ctx: NadoContext,
  args: CancelTriggerOrdersArgs,
): Promise<CommandResult> {
  requireSigner('cancel_trigger_orders', ctx);

  try {
    const data = await ctx.client.market.cancelTriggerOrders({
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      productIds: args.productIds,
      digests: args.digests,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'cancel_trigger_orders',
      'Failed to cancel trigger orders. Verify the digests are valid using get_trigger_orders.',
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// cancel_trigger_product_orders
// ---------------------------------------------------------------------------

export interface CancelTriggerProductOrdersArgs {
  productIds: number[];
}

export async function cancelTriggerProductOrders(
  ctx: NadoContext,
  args: CancelTriggerProductOrdersArgs,
): Promise<CommandResult> {
  requireSigner('cancel_trigger_product_orders', ctx);

  try {
    const data = await ctx.client.market.cancelTriggerProductOrders({
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      productIds: args.productIds,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'cancel_trigger_product_orders',
      `Failed to cancel trigger orders for products ${fmtProductIds(args.productIds)}. Use get_all_markets to verify product IDs.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// place_trigger_order
// ---------------------------------------------------------------------------

export type TriggerType =
  | 'oracle_price_above'
  | 'oracle_price_below'
  | 'last_price_above'
  | 'last_price_below'
  | 'mid_price_above'
  | 'mid_price_below';

export interface PlaceTriggerOrderArgs {
  productId: number;
  side: BalanceSide;
  amount: number;
  price?: number;
  triggerPrice: number;
  triggerType: TriggerType;
  reduceOnly?: boolean;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  slippagePct?: number;
  borrowMargin?: boolean;
}

export async function placeTriggerOrder(
  ctx: NadoContext,
  args: PlaceTriggerOrderArgs,
): Promise<CommandResult> {
  requireSigner('place_trigger_order', ctx);

  try {
    const marketData = await resolveMarketData(ctx.client, args.productId);

    const orderParams = await buildPriceTriggerOrder({
      client: ctx.client,
      productId: args.productId,
      amount: args.side === 'short' ? -args.amount : args.amount,
      price: args.price,
      triggerPrice: args.triggerPrice,
      slippagePct: args.slippagePct ?? DEFAULT_SLIPPAGE_PCT,
      reduceOnly: args.reduceOnly ?? true,
      marginMode: args.marginMode ?? 'cross',
      leverage: args.leverage,
      marketData,
    });

    const roundedTriggerPrice = toMutationPriceInput(
      new BigNumber(args.triggerPrice),
      marketData.priceIncrement,
    );

    const data = await ctx.client.market.placeTriggerOrder({
      productId: orderParams.productId,
      order: {
        subaccountOwner: ctx.subaccountOwner,
        subaccountName: ctx.subaccountName,
        ...orderParams.order,
      },
      triggerCriteria: {
        type: 'price' as const,
        criteria: {
          triggerPrice: roundedTriggerPrice,
          type: args.triggerType,
        },
      },
      borrowMargin: args.borrowMargin,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'place_trigger_order',
      `Failed to place trigger ${args.side} order for product ${args.productId}`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// place_twap_order
// ---------------------------------------------------------------------------

export interface PlaceTwapOrderArgs {
  productId: number;
  side: BalanceSide;
  amount: number;
  intervalSeconds?: number;
  durationMinutes: number;
  slippagePct?: number;
  reduceOnly?: boolean;
}

export async function placeTwapOrder(
  ctx: NadoContext,
  args: PlaceTwapOrderArgs,
): Promise<CommandResult> {
  requireSigner('place_twap_order', ctx);

  const intervalSeconds = args.intervalSeconds ?? 30;
  const slippagePct = args.slippagePct ?? DEFAULT_SLIPPAGE_PCT;
  const reduceOnly = args.reduceOnly ?? false;

  try {
    const numOrders =
      Math.floor((args.durationMinutes * 60) / intervalSeconds) + 1;
    if (numOrders < 2) {
      throw new Error(
        `TWAP requires at least 2 orders. Duration ${args.durationMinutes}min / interval ${intervalSeconds}s = ${numOrders} orders.`,
      );
    }

    const allMarkets = await ctx.client.market.getAllMarkets();
    const market = allMarkets.find((m) => m.productId === args.productId);
    const sizeIncrement = market ? market.sizeIncrement : new BigNumber(1);
    const priceIncrement = market ? market.priceIncrement : new BigNumber(1);

    const marketPrice = await ctx.client.market.getLatestMarketPrice({
      productId: args.productId,
    });
    const isLong = args.side === 'long';
    const refPrice = isLong ? marketPrice.ask : marketPrice.bid;
    if (refPrice.lte(0)) {
      throw new Error(
        `No ${isLong ? 'ask' : 'bid'} price available for product ${args.productId}.`,
      );
    }

    const orderAssetAmount = toBigDecimal(args.amount);
    const orderAmountWithSign = isLong
      ? orderAssetAmount
      : orderAssetAmount.negated();

    const perOrderAmounts = calculateTwapPerOrderAmounts(
      orderAmountWithSign,
      numOrders,
      sizeIncrement,
    );

    const perOrderAmountsX18 = perOrderAmounts.map((amt) => addDecimals(amt));

    const totalAmountX18 = perOrderAmountsX18.reduce(
      (sum, a) => sum.plus(a),
      new BigNumber(0),
    );

    const orderPrice = isLong
      ? toMutationPriceInput(
          roundToIncrement(refPrice.times(1000), priceIncrement),
          priceIncrement,
        )
      : toMutationPriceInput(new BigNumber(0), priceIncrement);

    const expiration = calculateTwapExpiration(numOrders, intervalSeconds);

    const appendix = packOrderAppendix({
      orderExecutionType: 'ioc',
      triggerType: 'twap_custom_amounts',
      reduceOnly,
      twap: {
        numOrders,
        slippageFrac: slippagePct / 100,
      },
    });

    const order = {
      subaccountOwner: ctx.subaccountOwner,
      subaccountName: ctx.subaccountName,
      price: orderPrice,
      amount: toMutationAmountInput(totalAmountX18),
      expiration,
      appendix,
    };

    const result = await ctx.client.market.placeTriggerOrders({
      orders: [
        {
          productId: args.productId,
          order,
          triggerCriteria: {
            type: 'time' as const,
            criteria: {
              interval: intervalSeconds,
              amounts: perOrderAmountsX18.map((amt) =>
                toMutationAmountInput(amt),
              ),
            },
          },
        },
      ],
    });

    return {
      data: {
        ...result,
        summary: {
          side: args.side,
          productId: args.productId,
          requestedAmount: args.amount,
          actualAmount: removeDecimals(totalAmountX18.abs()).toFixed(),
          numOrders,
          intervalSeconds,
          totalDuration: `${args.durationMinutes} minutes`,
          slippagePct: `${slippagePct}%`,
          referencePrice: refPrice.toFixed(),
        },
      },
    };
  } catch (err) {
    throw new ToolExecutionError(
      'place_twap_order',
      `Failed to place TWAP ${args.side} order for product ${args.productId}`,
      err,
    );
  }
}
