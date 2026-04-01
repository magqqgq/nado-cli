import type {
  BigDecimalish,
  NadoClient,
  OrderExecutionType,
} from '@nadohq/client';
import {
  addDecimals,
  getOrderNonce,
  NADO_PRODUCT_DECIMALS,
  packOrderAppendix,
  removeDecimals,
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

/**
 * Matches the trade app's `roundToIncrement` (client/utils/rounding.ts).
 * Default rounding mode is BigNumber's default (ROUND_HALF_UP) when not
 * specified — asset amounts should pass ROUND_DOWN explicitly.
 */
export function roundToIncrement(
  value: BigNumber,
  increment: BigNumber,
  roundingMode?: BigNumber.RoundingMode,
): BigNumber {
  if (increment.isZero()) return value;
  return value.dividedBy(increment).dp(0, roundingMode).times(increment);
}

/**
 * Matches the trade app's `roundToString` (client/utils/rounding.ts).
 * Converts a value to a fixed-point string, defaulting to ROUND_DOWN.
 */
export function roundToString(
  val: BigNumber.Value,
  decimals: number,
  roundingMode: BigNumber.RoundingMode = BigNumber.ROUND_DOWN,
): string {
  return new BigNumber(val).toFixed(decimals, roundingMode);
}

/**
 * Matches the trade app's `toMutationPriceInput` (usePlaceOrderMutationFn.ts).
 * Rounds to priceIncrement, then formats with NADO_PRODUCT_DECIMALS to
 * prevent scientific notation.
 */
export function toMutationPriceInput(
  price: BigNumber,
  priceIncrement: BigNumber,
): string {
  const roundedPrice = roundToIncrement(price, priceIncrement);
  return roundToString(roundedPrice, NADO_PRODUCT_DECIMALS);
}

/**
 * Matches the trade app's `toMutationAmountInput` (usePlaceOrderMutationFn.ts).
 * Rounds to sizeIncrement, then formats as an integer string.
 */
export function toMutationAmountInput(
  amount: BigNumber,
  sizeIncrement?: BigNumber,
): string {
  const roundedAmount = sizeIncrement
    ? roundToIncrement(amount, sizeIncrement)
    : amount;
  return roundToString(roundedAmount, 0);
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
    BigNumber.ROUND_DOWN,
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
): Promise<BigNumber> {
  if (price != null) {
    return roundToIncrement(new BigNumber(price), priceIncrement);
  }

  const marketPrice = await client.market.getLatestMarketPrice({ productId });
  const slippageFrac = slippagePct / 100;

  if (isLong) {
    const bidPrice = marketPrice.bid;
    if (bidPrice.lte(0)) {
      throw new Error(
        `No bid price available for product ${productId}. Cannot place market buy order.`,
      );
    }
    return roundToIncrement(bidPrice.times(1 + slippageFrac), priceIncrement);
  }

  const askPrice = marketPrice.ask;
  if (askPrice.lte(0)) {
    throw new Error(
      `No ask price available for product ${productId}. Cannot place market sell order.`,
    );
  }
  return roundToIncrement(askPrice.times(1 - slippageFrac), priceIncrement);
}

/**
 * Resolves the execution price for a price-trigger (stop-market / stop-limit) order.
 *
 * Matches the trade app's behavior (useTpSlSingleOrderSubmitHandler.ts):
 *   - stop-limit (price provided): uses the explicit limit price, rounded to increment
 *   - stop-market (no price): derives the execution price from the trigger price with
 *     slippage applied — `triggerPrice * (1 ± slippage)`
 *
 * This avoids the stale-price problem where using the *current* market price at
 * order-creation time would produce an execution price that can't fill when the
 * trigger fires far from the current price.
 */
function resolveTriggerOrderPrice(
  isLong: boolean,
  slippagePct: number,
  priceIncrement: BigNumber,
  price?: number,
  triggerPrice?: number,
): BigNumber {
  if (price != null) {
    return roundToIncrement(new BigNumber(price), priceIncrement);
  }

  if (triggerPrice == null) {
    throw new Error(
      'Either price or triggerPrice must be provided for trigger orders.',
    );
  }

  const slippageFrac = slippagePct / 100;
  const multiplier = isLong ? 1 + slippageFrac : 1 - slippageFrac;
  return roundToIncrement(
    new BigNumber(triggerPrice).times(multiplier),
    priceIncrement,
  );
}

function resolveIsolatedMargin(
  marginMode: 'cross' | 'isolated' | undefined,
  reduceOnly: boolean,
  leverage: number | undefined,
  amount: number,
  resolvedPrice: BigNumber,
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

  const marginWithoutInitialPnl = signedAmount
    .times(resolvedPrice)
    .dividedBy(effectiveLeverage)
    .abs();

  let takerMarginAdjustment = new BigNumber(0);
  if (opts?.isMarketOrder && opts.oraclePrice) {
    const weight = signedAmount.isPositive()
      ? 1 - 1 / effectiveLeverage
      : 1 + 1 / effectiveLeverage;
    takerMarginAdjustment = BigNumber.max(
      signedAmount
        .negated()
        .times(opts.oraclePrice.minus(resolvedPrice))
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
      price: toMutationPriceInput(resolvedPrice, priceIncrement),
      amount: toMutationAmountInput(signedAmountX18, sizeIncrement),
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
  /**
   * The trigger price for stop-market orders. When `price` is omitted (stop-market),
   * the execution price is derived from this trigger price with slippage applied,
   * matching the trade app's behavior. Without this, the current market price
   * would be used instead, which can cause orders to not fill when the trigger
   * fires far from the current price.
   */
  triggerPrice?: number;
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
    triggerPrice,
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
  const resolvedPrice = resolveTriggerOrderPrice(
    isLong,
    slippagePct,
    priceIncrement,
    price,
    triggerPrice,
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
      price: toMutationPriceInput(resolvedPrice, priceIncrement),
      amount: toMutationAmountInput(signedAmountX18, sizeIncrement),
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

/**
 * Matches the trade app's `getTwapOrderAmounts` (twap/utils.ts).
 * Splits totalAmount into numOrders equal parts, rounds each to the
 * sizeIncrement (ROUND_DOWN), then redistributes the rounding remainder
 * by adding one sizeIncrement step at a time to the first N orders.
 */
export function calculateTwapPerOrderAmounts(
  totalAmount: BigNumber,
  numOrders: number,
  sizeIncrement: BigNumber,
): BigNumber[] {
  const decimalAdjustedSizeIncrement = removeDecimals(sizeIncrement);
  const perOrderAmount = totalAmount.dividedBy(numOrders);

  const roundedAmounts = Array.from({ length: numOrders }, () =>
    roundToIncrement(
      perOrderAmount,
      decimalAdjustedSizeIncrement,
      BigNumber.ROUND_DOWN,
    ),
  );

  let roundingDiff = totalAmount.minus(
    roundedAmounts.reduce((sum, a) => sum.plus(a), new BigNumber(0)),
  );

  for (let i = 0; i < numOrders; i++) {
    if (roundingDiff.isZero()) break;

    const adjustment = roundingDiff.isPositive()
      ? decimalAdjustedSizeIncrement
      : decimalAdjustedSizeIncrement.negated();

    roundedAmounts[i] = roundedAmounts[i].plus(adjustment);
    roundingDiff = roundingDiff.minus(adjustment);
  }

  return roundedAmounts;
}
