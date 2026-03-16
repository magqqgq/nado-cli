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

export function roundToIncrement(value: BigNumber, increment: BigNumber): BigNumber {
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
}

export async function resolveMarketData(
  client: NadoClient,
  productId: number,
): Promise<MarketData> {
  const allMarkets = await client.market.getAllMarkets();
  const market = allMarkets.find((m) => m.productId === productId);
  if (!market) {
    throw new Error(
      `Unknown product ${productId}. Use get_all_markets to find valid product IDs.`,
    );
  }
  return {
    priceIncrement: market.priceIncrement,
    sizeIncrement: market.sizeIncrement,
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
    toBigDecimal(addDecimals(Math.abs(amount))),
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

  if (isLong) {
    // POTENTIAL BUG: Market buy slippage is applied to the *bid* price, but when
    // buying you cross the *ask* (the price sellers are offering). Using
    // `bid * (1 + slippage)` sets the limit price near the mid-market, which may
    // sit below the ask in wide-spread markets and cause the IOC to miss entirely.
    // Consider using `ask * (1 + slippage)` instead for more reliable fills.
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

  // POTENTIAL BUG: Market sell slippage is applied to the *ask* price, but when
  // selling you cross the *bid* (the price buyers are offering). Using
  // `ask * (1 - slippage)` may still sit above the bid in wide-spread markets,
  // causing the IOC to miss. Consider using `bid * (1 - slippage)` instead.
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
): { margin: BigDecimalish } | undefined {
  if (marginMode !== 'isolated') return undefined;
  if (reduceOnly) return { margin: 0 };
  if (leverage == null) {
    throw new Error('leverage is required when marginMode is "isolated".');
  }
  return {
    // Number is inaccurate when working with X18. anything doing these ops should be with BigNumber
    margin: addDecimals(Math.abs((amount * Number(resolvedPrice)) / leverage)),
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
  // Why not just cache the loaded mkts?
  /** Pre-resolved market data to avoid redundant getAllMarkets calls. */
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
  const { priceIncrement, sizeIncrement } = marketData ??
    await resolveMarketData(client, productId);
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
      // NOTE: `expiration` is set to `Date.now()` (milliseconds since epoch), but
      // `calculateTwapExpiration` returns seconds. These two code paths use
      // inconsistent units. Does the protocol engine accept milliseconds here,
      // or should this be `Math.floor(Date.now() / 1000)`? Worth verifying against
      // the SDK contract to ensure orders don't immediately expire.

      // I think this just needs a comment to explain that this is effectively no expiration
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
  const { priceIncrement, sizeIncrement } = marketData ??
    await resolveMarketData(client, productId);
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
      // NOTE: Same milliseconds vs. seconds inconsistency as in `buildEngineOrder`
      // above — see comment there.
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
