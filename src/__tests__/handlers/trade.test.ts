/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any */
import BigNumber from 'bignumber.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  placeOrderWithTpSl,
  placeTpSlFromPosition,
} from '../../handlers/trade.js';
import { _resetMarketDataCache } from '../../utils/orderBuilder.js';

// ---------------------------------------------------------------------------
// Mock @nadohq/client
// ---------------------------------------------------------------------------

vi.mock('@nadohq/client', async () => {
  const BN = (await import('bignumber.js')).default;
  const _E18 = new BN('1000000000000000000');
  return {
    NADO_PRODUCT_DECIMALS: 18,
    addDecimals: (v: unknown) => new BN(String(v)).times(_E18),
    removeDecimals: (v: unknown) => new BN(String(v)).dividedBy(_E18),
    toBigDecimal: (v: bigint | number) => new BN(v.toString()),
    getOrderNonce: () => '0xdeadbeef',
    packOrderAppendix: (opts: Record<string, unknown>) =>
      BigInt(
        (opts.orderExecutionType === 'ioc' ? 1 : 0) | (opts.reduceOnly ? 2 : 0),
      ),
    ProductEngineType: { PERP: 'perp', SPOT: 'spot' },
  };
});

vi.mock('../../utils/requireSigner.js', () => ({
  requireSigner: vi.fn(),
}));

vi.mock('../../utils/orderBuilder.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    buildEngineOrder: vi.fn().mockResolvedValue({
      productId: 1,
      order: {
        price: '50000',
        amount: '10000000000000000',
        expiration: 1700000000000,
        nonce: '0xdeadbeef',
        appendix: 1n,
      },
    }),
    buildPriceTriggerOrder: vi.fn().mockResolvedValue({
      productId: 1,
      order: {
        price: '51000',
        amount: '10000000000000000',
        expiration: 1700000000000,
        nonce: '0xdeadbeef',
        appendix: 3n,
      },
    }),
  };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockCtx(overrides?: {
  placeOrdersResult?: any;
  placeTriggerOrderResult?: any;
  summaryBalances?: any[];
  isolatedPositions?: any[];
}): any {
  return {
    subaccountOwner: '0x1234567890abcdef1234567890abcdef12345678',
    subaccountName: 'default',
    client: {
      market: {
        getAllMarkets: vi.fn().mockResolvedValue([
          {
            productId: 1,
            priceIncrement: new BigNumber('0.1'),
            sizeIncrement: new BigNumber('1000000000000000'),
          },
        ]),
        getLatestMarketPrice: vi.fn().mockResolvedValue({
          bid: new BigNumber(50000),
          ask: new BigNumber(50100),
        }),
        placeOrders: vi.fn().mockResolvedValue(
          overrides?.placeOrdersResult ?? {
            status: 'success',
            data: [{ digest: '0xorderdigest123', error: null }],
          },
        ),
        placeOrder: vi.fn().mockResolvedValue(
          overrides?.placeOrdersResult ?? {
            status: 'success',
            data: { digest: '0xorderdigest123', error: null },
          },
        ),
        placeTriggerOrder: vi.fn().mockResolvedValue(
          overrides?.placeTriggerOrderResult ?? {
            status: 'success',
            data: { digest: '0xtriggerdigest456' },
          },
        ),
      },
      subaccount: {
        getSubaccountSummary: vi.fn().mockResolvedValue({
          balances: overrides?.summaryBalances ?? [],
        }),
        getIsolatedPositions: vi
          .fn()
          .mockResolvedValue(overrides?.isolatedPositions ?? []),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// placeOrderWithTpSl
// ---------------------------------------------------------------------------

describe('placeOrderWithTpSl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetMarketDataCache();
  });

  it('places main order + TP + SL trigger orders', async () => {
    const ctx = mockCtx();

    const result = await placeOrderWithTpSl(ctx, {
      order: {
        productId: 1,
        side: 'long',
        amount: 0.01,
        slippagePct: 2,
      },
      tp: 95000,
      sl: 80000,
    });

    expect(ctx.client.market.placeOrders).toHaveBeenCalledTimes(1);
    expect(ctx.client.market.placeTriggerOrder).toHaveBeenCalledTimes(2);

    const triggerCalls = ctx.client.market.placeTriggerOrder.mock.calls;

    // TP: long position → oracle_price_above
    const tpCall = triggerCalls[0][0];
    expect(tpCall.triggerCriteria.criteria.type).toBe('oracle_price_above');
    expect(tpCall.triggerCriteria.criteria.triggerPrice).toBe(
      '95000.000000000000000000',
    );
    expect(tpCall.triggerCriteria.criteria.dependency).toBeUndefined();

    // SL: long position → oracle_price_below
    const slCall = triggerCalls[1][0];
    expect(slCall.triggerCriteria.criteria.type).toBe('oracle_price_below');
    expect(slCall.triggerCriteria.criteria.triggerPrice).toBe(
      '80000.000000000000000000',
    );
    expect(slCall.triggerCriteria.criteria.dependency).toBeUndefined();

    const data = result.data as any;
    expect(data.order).toBeDefined();
    expect(data.tp).toBeDefined();
    expect(data.sl).toBeDefined();
  });

  it('places only TP when sl is not provided', async () => {
    const ctx = mockCtx();

    const result = await placeOrderWithTpSl(ctx, {
      order: {
        productId: 1,
        side: 'short',
        amount: 1.0,
        slippagePct: 2,
      },
      tp: 2000,
    });

    expect(ctx.client.market.placeTriggerOrder).toHaveBeenCalledTimes(1);

    // Short + TP → oracle_price_below
    const tpCall = ctx.client.market.placeTriggerOrder.mock.calls[0][0];
    expect(tpCall.triggerCriteria.criteria.type).toBe('oracle_price_below');
    expect(tpCall.triggerCriteria.criteria.triggerPrice).toBe(
      '2000.000000000000000000',
    );

    const data = result.data as any;
    expect(data.tp).toBeDefined();
    expect(data.sl).toBeUndefined();
  });

  it('places only SL when tp is not provided', async () => {
    const ctx = mockCtx();

    const result = await placeOrderWithTpSl(ctx, {
      order: {
        productId: 1,
        side: 'long',
        amount: 0.5,
        slippagePct: 2,
      },
      sl: 40000,
    });

    expect(ctx.client.market.placeTriggerOrder).toHaveBeenCalledTimes(1);

    // Long + SL → oracle_price_below
    const slCall = ctx.client.market.placeTriggerOrder.mock.calls[0][0];
    expect(slCall.triggerCriteria.criteria.type).toBe('oracle_price_below');

    const data = result.data as any;
    expect(data.tp).toBeUndefined();
    expect(data.sl).toBeDefined();
  });

  it('includes dependency for limit orders', async () => {
    const ctx = mockCtx();

    await placeOrderWithTpSl(ctx, {
      order: {
        productId: 1,
        side: 'long',
        amount: 0.01,
        price: 49000,
        slippagePct: 2,
      },
      tp: 95000,
      sl: 80000,
    });

    const triggerCalls = ctx.client.market.placeTriggerOrder.mock.calls;

    expect(triggerCalls[0][0].triggerCriteria.criteria.dependency).toEqual({
      digest: '0xorderdigest123',
      onPartialFill: true,
    });
    expect(triggerCalls[1][0].triggerCriteria.criteria.dependency).toEqual({
      digest: '0xorderdigest123',
      onPartialFill: true,
    });
  });

  it('uses correct trigger types for short positions', async () => {
    const ctx = mockCtx();

    await placeOrderWithTpSl(ctx, {
      order: {
        productId: 1,
        side: 'short',
        amount: 0.01,
      },
      tp: 2000,
      sl: 3000,
    });

    const triggerCalls = ctx.client.market.placeTriggerOrder.mock.calls;

    // Short + TP → oracle_price_below
    expect(triggerCalls[0][0].triggerCriteria.criteria.type).toBe(
      'oracle_price_below',
    );
    // Short + SL → oracle_price_above
    expect(triggerCalls[1][0].triggerCriteria.criteria.type).toBe(
      'oracle_price_above',
    );
  });
});

// ---------------------------------------------------------------------------
// placeTpSlFromPosition
// ---------------------------------------------------------------------------

describe('placeTpSlFromPosition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetMarketDataCache();
  });

  it('auto-detects long cross position and places TP', async () => {
    const ctx = mockCtx({
      summaryBalances: [
        {
          productId: 1,
          type: 'perp',
          amount: new BigNumber('10000000000000000'),
          oraclePrice: new BigNumber(50000),
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 95000,
      type: 'tp',
    });

    expect(ctx.client.market.placeTriggerOrder).toHaveBeenCalledTimes(1);

    const data = result.data as any;
    expect(data.summary.positionSide).toBe('long');
    expect(data.summary.closeSide).toBe('short');
    expect(data.summary.triggerType).toBe('oracle_price_above');
    expect(data.summary.triggerPrice).toBe(95000);
  });

  it('auto-detects short cross position and places SL', async () => {
    const ctx = mockCtx({
      summaryBalances: [
        {
          productId: 1,
          type: 'perp',
          amount: new BigNumber('-10000000000000000'),
          oraclePrice: new BigNumber(50000),
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 55000,
      type: 'sl',
    });

    const data = result.data as any;
    expect(data.summary.positionSide).toBe('short');
    expect(data.summary.closeSide).toBe('long');
    // Short + SL → oracle_price_above
    expect(data.summary.triggerType).toBe('oracle_price_above');
  });

  it('auto-detects short position and places TP', async () => {
    const ctx = mockCtx({
      summaryBalances: [
        {
          productId: 1,
          type: 'perp',
          amount: new BigNumber('-10000000000000000'),
          oraclePrice: new BigNumber(50000),
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 45000,
      type: 'tp',
    });

    const data = result.data as any;
    // Short + TP → oracle_price_below
    expect(data.summary.triggerType).toBe('oracle_price_below');
    expect(data.summary.closeSide).toBe('long');
  });

  it('uses full position size when amount is omitted', async () => {
    const positionAmount = new BigNumber('50000000000000000'); // 0.05 in x18
    const ctx = mockCtx({
      summaryBalances: [
        {
          productId: 1,
          type: 'perp',
          amount: positionAmount,
          oraclePrice: new BigNumber(50000),
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 95000,
      type: 'tp',
    });

    const data = result.data as any;
    expect(data.summary.amount).toBe('full position');
  });

  it('uses explicit amount when provided', async () => {
    const ctx = mockCtx({
      summaryBalances: [
        {
          productId: 1,
          type: 'perp',
          amount: new BigNumber('100000000000000000'),
          oraclePrice: new BigNumber(50000),
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 95000,
      type: 'tp',
      amount: 0.005,
    });

    const data = result.data as any;
    expect(data.summary.amount).toBe(0.005);
  });

  it('falls back to isolated position when no cross position exists', async () => {
    const ctx = mockCtx({
      summaryBalances: [],
      isolatedPositions: [
        {
          baseBalance: {
            productId: 1,
            type: 'perp',
            amount: new BigNumber('20000000000000000'),
            oraclePrice: new BigNumber(50000),
          },
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 60000,
      type: 'tp',
    });

    const data = result.data as any;
    expect(data.summary.positionSide).toBe('long');
  });

  it('throws when no position is found', async () => {
    const ctx = mockCtx({
      summaryBalances: [],
      isolatedPositions: [],
    });

    await expect(
      placeTpSlFromPosition(ctx, {
        productId: 1,
        triggerPrice: 95000,
        type: 'tp',
      }),
    ).rejects.toThrow('No open position found');
  });

  it('reports stop-limit order type when price is provided', async () => {
    const ctx = mockCtx({
      summaryBalances: [
        {
          productId: 1,
          type: 'perp',
          amount: new BigNumber('10000000000000000'),
          oraclePrice: new BigNumber(50000),
        },
      ],
    });

    const result = await placeTpSlFromPosition(ctx, {
      productId: 1,
      triggerPrice: 95000,
      type: 'tp',
      price: 94500,
    });

    const data = result.data as any;
    expect(data.summary.orderType).toBe('stop-limit @ $94500');
  });
});
