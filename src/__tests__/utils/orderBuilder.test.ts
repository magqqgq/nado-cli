/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import BigNumber from 'bignumber.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  _resetMarketDataCache,
  buildEngineOrder,
  buildPriceTriggerOrder,
  calculateTwapExpiration,
  roundToIncrement,
  toExecutionType,
  type MarketData,
} from '../../utils/orderBuilder.js';

// ---------------------------------------------------------------------------
// Mock @nadohq/client so we don't need real network calls
// ---------------------------------------------------------------------------

vi.mock('@nadohq/client', async () => {
  const BN = (await import('bignumber.js')).default;
  const E18 = new BN('1000000000000000000');
  return {
    NADO_PRODUCT_DECIMALS: 18,
    addDecimals: (v: unknown) => new BN(String(v)).times(E18),
    removeDecimals: (v: unknown) => new BN(String(v)).dividedBy(E18),
    toBigDecimal: (v: bigint | number) => new BN(v.toString()),
    getOrderNonce: () => '0xdeadbeef',
    packOrderAppendix: (opts: Record<string, unknown>) => {
      return BigInt(
        (opts.orderExecutionType === 'ioc' ? 1 : 0) | (opts.reduceOnly ? 2 : 0),
      );
    },
    ProductEngineType: { PERP: 'perp', SPOT: 'spot' },
  };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mockClient(bid: number, ask: number): any {
  return {
    market: {
      getAllMarkets: vi.fn().mockResolvedValue([
        {
          productId: 1,
          priceIncrement: new BigNumber('0.1'),
          sizeIncrement: new BigNumber('1000000000000000'),
        },
        {
          productId: 3,
          priceIncrement: new BigNumber('0.01'),
          sizeIncrement: new BigNumber('100000000000000'),
        },
      ]),
      getLatestMarketPrice: vi.fn().mockResolvedValue({
        bid: new BigNumber(bid),
        ask: new BigNumber(ask),
      }),
    },
  };
}

const md1: MarketData = {
  priceIncrement: new BigNumber('0.1'),
  sizeIncrement: new BigNumber('1000000000000000'),
};

// ---------------------------------------------------------------------------
// toExecutionType
// ---------------------------------------------------------------------------

describe('toExecutionType', () => {
  it('maps gtc to default', () => {
    expect(toExecutionType('gtc')).toBe('default');
  });

  it('maps ioc to ioc', () => {
    expect(toExecutionType('ioc')).toBe('ioc');
  });

  it('maps fok to fok', () => {
    expect(toExecutionType('fok')).toBe('fok');
  });

  it('maps post_only to post_only', () => {
    expect(toExecutionType('post_only')).toBe('post_only');
  });

  it('falls back to default for unknown values', () => {
    expect(toExecutionType('unknown')).toBe('default');
  });
});

// ---------------------------------------------------------------------------
// roundToIncrement
// ---------------------------------------------------------------------------

describe('roundToIncrement', () => {
  it('rounds to nearest increment (default ROUND_HALF_UP)', () => {
    // 105.7 / 10 = 10.57 -> rounds to 11 -> 110
    const result = roundToIncrement(
      new BigNumber('105.7'),
      new BigNumber('10'),
    );
    expect(result.toNumber()).toBe(110);
  });

  it('rounds down when explicit ROUND_DOWN is passed', () => {
    // 105.7 / 10 = 10.57 -> rounds down to 10 -> 100
    const result = roundToIncrement(
      new BigNumber('105.7'),
      new BigNumber('10'),
      BigNumber.ROUND_DOWN,
    );
    expect(result.toNumber()).toBe(100);
  });

  it('returns exact value when already aligned', () => {
    const result = roundToIncrement(new BigNumber('100'), new BigNumber('10'));
    expect(result.toNumber()).toBe(100);
  });

  it('returns the value unchanged when increment is zero', () => {
    const result = roundToIncrement(new BigNumber('105.7'), new BigNumber('0'));
    expect(result.toNumber()).toBe(105.7);
  });

  it('rounds small decimal increments with default rounding', () => {
    // 0.0157 / 0.005 = 3.14 -> rounds to 3 -> 0.015
    const result = roundToIncrement(
      new BigNumber('0.0157'),
      new BigNumber('0.005'),
    );
    expect(result.toNumber()).toBe(0.015);
  });

  it('handles negative values (default ROUND_HALF_UP)', () => {
    // -105.7 / 10 = -10.57 -> dp(0) rounds to -11 -> -110
    const result = roundToIncrement(
      new BigNumber('-105.7'),
      new BigNumber('10'),
    );
    expect(result.toNumber()).toBe(-110);
  });

  it('handles very small increments (default rounding)', () => {
    // 1.23456789 / 0.0001 = 12345.6789 -> rounds to 12346 -> 1.2346
    const result = roundToIncrement(
      new BigNumber('1.23456789'),
      new BigNumber('0.0001'),
    );
    expect(result.toFixed(4)).toBe('1.2346');
  });

  it('handles large values (default rounding)', () => {
    // 99999.99 / 100 = 999.9999 -> rounds to 1000 -> 100000
    const result = roundToIncrement(
      new BigNumber('99999.99'),
      new BigNumber('100'),
    );
    expect(result.toNumber()).toBe(100000);
  });
});

// ---------------------------------------------------------------------------
// calculateTwapExpiration
// ---------------------------------------------------------------------------

describe('calculateTwapExpiration', () => {
  it('returns a timestamp in the future', () => {
    const now = Math.floor(Date.now() / 1000);
    const expiration = calculateTwapExpiration(10, 30);
    expect(expiration).toBeGreaterThanOrEqual(now + 275 - 1);
    expect(expiration).toBeLessThanOrEqual(now + 275 + 2);
  });

  it('includes 5s buffer', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T00:00:00Z'));

    const baseUnix = Math.floor(
      new Date('2025-01-01T00:00:00Z').getTime() / 1000,
    );
    const expiration = calculateTwapExpiration(5, 60);
    expect(expiration).toBe(baseUnix + 245);

    vi.useRealTimers();
  });

  it('handles 2 orders with 1s interval', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-01T12:00:00Z'));

    const baseUnix = Math.floor(
      new Date('2025-06-01T12:00:00Z').getTime() / 1000,
    );
    const expiration = calculateTwapExpiration(2, 1);
    expect(expiration).toBe(baseUnix + 6);

    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// buildEngineOrder
// ---------------------------------------------------------------------------

// sizeIncrement = 1e15, so 0.01 -> addDecimals -> 1e16 -> rounded to 1e16 (10 * 1e15)
const AMOUNT_0_01_X18 = '10000000000000000';

describe('buildEngineOrder', () => {
  beforeEach(() => _resetMarketDataCache());

  it('builds a market long order (ioc, bid + slippage)', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildEngineOrder({
      client,
      productId: 1,
      amount: 0.01,
      slippagePct: 2,
      orderExecutionType: 'ioc',
      reduceOnly: false,
    });

    // bid 50000 * 1.02 = 51000, rounded to 0.1 increment
    expect(result).toEqual({
      productId: 1,
      order: {
        price: '51000.000000000000000000',
        amount: AMOUNT_0_01_X18,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 1n, // ioc=1, reduceOnly=0
      },
    });
  });

  it('builds a market short order (ioc, ask - slippage)', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildEngineOrder({
      client,
      productId: 1,
      amount: -0.01,
      slippagePct: 2,
      orderExecutionType: 'ioc',
      reduceOnly: false,
    });

    // ask 50100 * 0.98 = 49098, rounded to 0.1
    expect(result).toEqual({
      productId: 1,
      order: {
        price: '49098.000000000000000000',
        amount: `-${AMOUNT_0_01_X18}`,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 1n,
      },
    });
  });

  it('builds a limit order at exact price with default execution', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildEngineOrder({
      client,
      productId: 1,
      amount: 0.01,
      price: 49000,
      orderExecutionType: 'default',
      reduceOnly: false,
    });

    expect(result).toEqual({
      productId: 1,
      order: {
        price: '49000.000000000000000000',
        amount: AMOUNT_0_01_X18,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 0n, // default=0, reduceOnly=0
      },
    });
  });

  it('skips getAllMarkets when marketData is pre-resolved', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildEngineOrder({
      client,
      productId: 1,
      amount: 0.01,
      price: 49000,
      orderExecutionType: 'default',
      reduceOnly: false,
      marketData: md1,
    });

    expect(client.market.getAllMarkets).not.toHaveBeenCalled();
    expect(result).toEqual({
      productId: 1,
      order: {
        price: '49000.000000000000000000',
        amount: AMOUNT_0_01_X18,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 0n,
      },
    });
  });

  it('throws when bid is zero for a long market order', async () => {
    const client = mockClient(0, 50100);
    await expect(
      buildEngineOrder({
        client,
        productId: 1,
        amount: 0.01,
        orderExecutionType: 'ioc',
        reduceOnly: false,
      }),
    ).rejects.toThrow('No bid price');
  });

  it('throws when ask is zero for a short market order', async () => {
    const client = mockClient(50000, 0);
    await expect(
      buildEngineOrder({
        client,
        productId: 1,
        amount: -0.01,
        orderExecutionType: 'ioc',
        reduceOnly: false,
      }),
    ).rejects.toThrow('No ask price');
  });

  it('throws for unknown product when no marketData provided', async () => {
    const client = mockClient(50000, 50100);
    await expect(
      buildEngineOrder({
        client,
        productId: 999,
        amount: 0.01,
        price: 100,
        orderExecutionType: 'default',
        reduceOnly: false,
      }),
    ).rejects.toThrow('Unknown product 999');
  });

  it('throws when isolated margin is used without leverage', async () => {
    const client = mockClient(50000, 50100);
    await expect(
      buildEngineOrder({
        client,
        productId: 1,
        amount: 0.01,
        price: 50000,
        orderExecutionType: 'default',
        reduceOnly: false,
        marginMode: 'isolated',
      }),
    ).rejects.toThrow('leverage is required');
  });
});

// ---------------------------------------------------------------------------
// buildPriceTriggerOrder
// ---------------------------------------------------------------------------

describe('buildPriceTriggerOrder', () => {
  beforeEach(() => _resetMarketDataCache());

  it('builds a stop-market long trigger (ioc, triggerPrice + slippage, reduceOnly)', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildPriceTriggerOrder({
      client,
      productId: 1,
      amount: 0.01,
      triggerPrice: 48000,
      slippagePct: 2,
      reduceOnly: true,
    });

    // no price -> stop-market uses triggerPrice * (1 + slippage) = 48000 * 1.02 = 48960
    expect(result).toEqual({
      productId: 1,
      order: {
        price: '48960.000000000000000000',
        amount: AMOUNT_0_01_X18,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 3n, // ioc=1 | reduceOnly=2
      },
    });
  });

  it('builds a stop-limit short trigger (default execution, exact price)', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildPriceTriggerOrder({
      client,
      productId: 1,
      amount: -0.01,
      price: 48000,
      reduceOnly: true,
    });

    // explicit price -> limit order, execution = 'default'
    expect(result).toEqual({
      productId: 1,
      order: {
        price: '48000.000000000000000000',
        amount: `-${AMOUNT_0_01_X18}`,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 2n, // default=0 | reduceOnly=2
      },
    });
  });

  it('skips getAllMarkets when marketData is pre-resolved', async () => {
    const client = mockClient(50000, 50100);
    const result = await buildPriceTriggerOrder({
      client,
      productId: 1,
      amount: 0.01,
      triggerPrice: 48000,
      reduceOnly: true,
      marketData: md1,
    });

    expect(client.market.getAllMarkets).not.toHaveBeenCalled();
    // triggerPrice * (1 + default 2% slippage) = 48000 * 1.02 = 48960
    expect(result).toEqual({
      productId: 1,
      order: {
        price: '48960.000000000000000000',
        amount: AMOUNT_0_01_X18,
        expiration: expect.any(Number),
        nonce: '0xdeadbeef',
        appendix: 3n,
      },
    });
  });
});
