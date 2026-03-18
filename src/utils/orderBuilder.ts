import type {
  BigDecimalish,
  NadoClient,
  OrderExecutionType,
} from '@nadohq/client';
import {
  addDecimals,
  getOrderNonce,
  packOrderAppendix,
  toBigDecimal,
} from '@nadohq/client';
import BigNumber from 'bignumber.js';

const TIF_TO_EXECUTION_TYPE: Record<string, OrderExecutionType> = {
  gtc: 'default',
  ioc: 'ioc',
  fok: 'fok',
  post_only: 'post_only',
};

export function toExecutionType(tif: string): OrderExecutionType {
  return TIF_TO_EXECUTION_TYPE[tif] ?? 'default';
}

export const DEFAULT_SLIPPAGE_PCT = 2;

export function roundToIncrement(
  value: BigNumber,
  increment: BigNumber,
): BigNumber {
  if (increment.isZero()) return value;
  return value
    .dividedBy(increment)
    .integerValue(BigNumber.ROUND_DOWN)
    .times(increment);
}

export interface BuiltOrderParams {
  productId: number;
  order: {
    price: BigDecimalish;
    amount: BigDecimalish;
    expiration: BigDecimalish;
    nonce: string;
    appendix: bigint;
  };
}

export interface MarketData {
  priceIncrement: BigNumber;
  sizeIncrement: BigNumber;
  maxLeverage?: number;
  oraclePrice?: BigNumber;
}

let allMarketsCache:
  | Awaited<ReturnType<NadoClient['market']['getAllMarkets']>>
  | undefined;

/** @internal Exposed for testing only. */
export function _resetMarketDataCache(): void {
  allMarketsCache = undefined;
}

export async function resolveMarketData(
  client: NadoClient,
  productId: number,
): Promise<MarketData> {
  if (!allMarketsCache) {
    allMarketsCache = await client.market.getAllMarkets();
  }
  const market = allMarketsCache.find((m) => m.productId === productId);
  if (!market) {
    throw new Error(
      `Unknown product ${productId}. Use get_all_markets to find valid product IDs.`,
    );
  }

  const longWeightInitial = market.product?.longWeightInitial;
  const maxLeverage =
    longWeightInitial && !longWeightInitial.eq(1)
      ? Math.round(1 / (1 - longWeightInitial.toNumber()))
      : undefined;

  return {
    priceIncrement: market.priceIncrement,
    sizeIncrement: market.sizeIncrement,
    maxLeverage,
    oraclePrice: market.product?.oraclePrice,
  };
}

interface ResolvedAmount {
  absAmountX18: BigNumber;
  signedAmountX18: BigNumber;
}

function resolveAmount(
  amount: number,
  sizeIncrement: BigNumber,
): ResolvedAmount {
  const isLong = amount > 0;
  const absAmountX18 = roundToIncrement(
    addDecimals(toBigDecimal(Math.abs(amount))),
    sizeIncrement,
  );
  const signedAmountX18 = isLong ? absAmountX18 : absAmountX18.negated();
  return { absAmountX18, signedAmountX18 };
}

async function resolvePrice(
  client: NadoClient,
  productId: number,
  isLong: boolean,
  slippagePct: number,
  priceIncrement: BigNumber,
  price?: number,
): Promise<string> {
  if (price != null) {
    return roundToIncrement(new BigNumber(price), priceIncrement).toFixed();
  }

  const marketPrice = await client.market.getLatestMarketPrice({ productId });
  const slippageFrac = slippagePct / 100;

  // Match the trade app: start from the same-side top of book and use
  // slippage to cross the spread.
  //   Buy (long):  safeBid × (1 + slippage)
  //   Sell (short): safeAsk × (1 − slippage)
  if (isLong) {
    const bidPrice = marketPrice.bid;
    if (bidPrice.lte(0)) {
      throw new Error(
        `No bid price available for product ${productId}. Cannot place market buy order.`,
      );
    }
    return roundToIncrement(
      bidPrice.times(1 + slippageFrac),
      priceIncrement,
    ).toFixed();
  }

  const askPrice = marketPrice.ask;
  if (askPrice.lte(0)) {
    throw new Error(
      `No ask price available for product ${productId}. Cannot place market sell order.`,
    );
  }
  return roundToIncrement(
    askPrice.times(1 - slippageFrac),
    priceIncrement,
  ).toFixed();
}

function resolveIsolatedMargin(
  marginMode: 'cross' | 'isolated' | undefined,
  reduceOnly: boolean,
  leverage: number | undefined,
  amount: number,
  resolvedPrice: string,
  opts?: {
    isMarketOrder: boolean;
    oraclePrice?: BigNumber;
    maxLeverage?: number;
  },
): { margin: BigDecimalish } | undefined {
  if (marginMode !== 'isolated') return undefined;
  if (reduceOnly) return { margin: 0 };
  if (leverage == null) {
    throw new Error('leverage is required when marginMode is "isolated".');
  }

  const effectiveLeverage =
    opts?.maxLeverage != null
      ? Math.min(leverage, opts.maxLeverage - 0.2)
      : leverage;

  const signedAmount = toBigDecimal(amount);
  const orderPrice = toBigDecimal(resolvedPrice);

  const marginWithoutInitialPnl = signedAmount
    .times(orderPrice)
    .dividedBy(effectiveLeverage)
    .abs();

  // For market orders, adjust margin to offset potential negative PnL from
  // oracle-to-orderbook price deviation (matching trade app behavior).
  let takerMarginAdjustment = new BigNumber(0);
  if (opts?.isMarketOrder && opts.oraclePrice) {
    const weight = signedAmount.isPositive()
      ? 1 - 1 / effectiveLeverage
      : 1 + 1 / effectiveLeverage;
    takerMarginAdjustment = BigNumber.max(
      signedAmount
        .negated()
        .times(opts.oraclePrice.minus(orderPrice))
        .times(weight),
      0,
    );
  }

  return {
    margin: addDecimals(marginWithoutInitialPnl.plus(takerMarginAdjustment)),
  };
}

export interface BuildEngineOrderInput {
  client: NadoClient;
  productId: number;
  /** Signed amount in human units: positive = long, negative = short. */
  amount: number;
  price?: number;
  slippagePct?: number;
  orderExecutionType: OrderExecutionType;
  reduceOnly: boolean;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  /** Pre-resolved market data to skip the module-level cache lookup. */
  marketData?: MarketData;
}

export async function buildEngineOrder(
  input: BuildEngineOrderInput,
): Promise<BuiltOrderParams> {
  const {
    client,
    productId,
    amount,
    price,
    slippagePct = DEFAULT_SLIPPAGE_PCT,
    orderExecutionType,
    reduceOnly,
    marginMode,
    leverage,
    marketData,
  } = input;

  const isLong = amount > 0;
  const resolved = marketData ?? (await resolveMarketData(client, productId));
  const { priceIncrement, sizeIncrement } = resolved;
  const { signedAmountX18 } = resolveAmount(amount, sizeIncrement);
  const resolvedPrice = await resolvePrice(
    client,
    productId,
    isLong,
    slippagePct,
    priceIncrement,
    price,
  );
  const isolated = resolveIsolatedMargin(
    marginMode,
    reduceOnly,
    leverage,
    amount,
    resolvedPrice,
    {
      isMarketOrder: price == null,
      oraclePrice: resolved.oraclePrice,
      maxLeverage: resolved.maxLeverage,
    },
  );

  const appendix = packOrderAppendix({
    orderExecutionType,
    reduceOnly,
    isolated,
  });

  return {
    productId,
    order: {
      price: resolvedPrice,
      amount: signedAmountX18.toFixed(0),
      // Milliseconds — always in the past when interpreted as unix seconds,
      // so the engine treats it as a non-expiring order.
      expiration: Date.now(),
      nonce: getOrderNonce(),
      appendix,
    },
  };
}

export interface BuildPriceTriggerOrderInput {
  client: NadoClient;
  productId: number;
  /** Signed amount in human units: positive = long, negative = short. */
  amount: number;
  price?: number;
  slippagePct?: number;
  reduceOnly: boolean;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  /** Pre-resolved market data to avoid redundant getAllMarkets calls. */
  marketData?: MarketData;
}

export async function buildPriceTriggerOrder(
  input: BuildPriceTriggerOrderInput,
): Promise<BuiltOrderParams> {
  const {
    client,
    productId,
    amount,
    price,
    slippagePct = DEFAULT_SLIPPAGE_PCT,
    reduceOnly,
    marginMode,
    leverage,
    marketData,
  } = input;

  const isLong = amount > 0;
  const resolved = marketData ?? (await resolveMarketData(client, productId));
  const { priceIncrement, sizeIncrement } = resolved;
  const { signedAmountX18 } = resolveAmount(amount, sizeIncrement);
  const resolvedPrice = await resolvePrice(
    client,
    productId,
    isLong,
    slippagePct,
    priceIncrement,
    price,
  );
  const isolated = resolveIsolatedMargin(
    marginMode,
    reduceOnly,
    leverage,
    amount,
    resolvedPrice,
    {
      isMarketOrder: price == null,
      oraclePrice: resolved.oraclePrice,
      maxLeverage: resolved.maxLeverage,
    },
  );

  const executionType = price == null ? 'ioc' : 'default';

  const appendix = packOrderAppendix({
    orderExecutionType: executionType,
    triggerType: 'price',
    reduceOnly,
    isolated,
  });

  return {
    productId,
    order: {
      price: resolvedPrice,
      amount: signedAmountX18.toFixed(0),
      // Non-expiring: see comment in buildEngineOrder.
      expiration: Date.now(),
      nonce: getOrderNonce(),
      appendix,
    },
  };
}

/**
 * Computes a TWAP order expiration timestamp in unix seconds.
 * The trigger service validates expiration in seconds (not milliseconds).
 * Adds a 5s buffer so the last sub-order doesn't expire mid-execution.
 */
export function calculateTwapExpiration(
  numOrders: number,
  intervalSeconds: number,
): number {
  const runtimeSeconds = (numOrders - 1) * intervalSeconds;
  return Math.floor(Date.now() / 1000) + runtimeSeconds + 5;
}
