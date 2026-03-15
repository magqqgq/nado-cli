import { ProductEngineType } from '@nadohq/client';
import { describe, expect, it } from 'vitest';

import { type Market, resolveProduct } from '../../utils/resolveMarket.js';

const MARKETS: Market[] = [
  {
    productId: 0,
    symbol: 'USDT0',
    marketName: 'USDT0',
    type: ProductEngineType.SPOT,
    altSearchTerms: ['usdt', 'tether'],
  },
  {
    productId: 1,
    symbol: 'kBTC',
    marketName: 'kBTC/USDT0',
    type: ProductEngineType.SPOT,
    altSearchTerms: ['Wrapped Bitcoin'],
  },
  {
    productId: 2,
    symbol: 'BTC',
    marketName: 'BTCUSDT0',
    type: ProductEngineType.PERP,
    altSearchTerms: ['bitcoin'],
  },
  {
    productId: 3,
    symbol: 'wETH',
    marketName: 'wETH/USDT0',
    type: ProductEngineType.SPOT,
    altSearchTerms: ['Wrapped Ethereum'],
  },
  {
    productId: 4,
    symbol: 'ETH',
    marketName: 'ETHUSDT0',
    type: ProductEngineType.PERP,
    altSearchTerms: ['ethereum', 'ether'],
  },
  {
    productId: 5,
    symbol: 'SOL',
    marketName: 'SOLUSDT0',
    type: ProductEngineType.PERP,
    altSearchTerms: ['solana'],
  },
  {
    productId: 7,
    symbol: 'DOGE',
    marketName: 'DOGEUSDT0',
    type: ProductEngineType.PERP,
    altSearchTerms: ['dogecoin'],
  },
  {
    productId: 9,
    symbol: 'SHIB',
    marketName: 'SHIBUSDT0',
    type: ProductEngineType.PERP,
    altSearchTerms: [],
  },
];

describe('resolveProduct', () => {
  describe('by product ID', () => {
    it('resolves a numeric product ID string', () => {
      expect(resolveProduct(MARKETS, '1').productId).toBe(1);
    });

    it('resolves product ID 0', () => {
      expect(resolveProduct(MARKETS, '0').symbol).toBe('USDT0');
    });

    it('throws for unknown product ID', () => {
      expect(() => resolveProduct(MARKETS, '999')).toThrow(
        'No market with product ID 999',
      );
    });
  });

  describe('by exact symbol', () => {
    it('resolves an exact symbol match (case-insensitive)', () => {
      expect(resolveProduct(MARKETS, 'sol').productId).toBe(5);
    });

    it('resolves BTC to perp (exact match)', () => {
      const result = resolveProduct(MARKETS, 'BTC');
      expect(result.productId).toBe(2);
      expect(result.type).toBe(ProductEngineType.PERP);
    });

    it('resolves ETH to perp (exact match)', () => {
      const result = resolveProduct(MARKETS, 'eth');
      expect(result.productId).toBe(4);
    });

    it('resolves wrapped symbol exactly', () => {
      expect(resolveProduct(MARKETS, 'kBTC').productId).toBe(1);
      expect(resolveProduct(MARKETS, 'wETH').productId).toBe(3);
    });
  });

  describe('by market name', () => {
    it('resolves by exact market name', () => {
      expect(resolveProduct(MARKETS, 'BTCUSDT0').productId).toBe(2);
    });

    it('resolves case-insensitively', () => {
      expect(resolveProduct(MARKETS, 'ethusdt0').productId).toBe(4);
    });

    it('resolves spot market name', () => {
      expect(resolveProduct(MARKETS, 'kBTC/USDT0').productId).toBe(1);
    });
  });

  describe('by alt search term', () => {
    it('resolves by alt search term', () => {
      expect(resolveProduct(MARKETS, 'bitcoin').productId).toBe(2);
    });

    it('resolves solana alt term', () => {
      expect(resolveProduct(MARKETS, 'solana').productId).toBe(5);
    });

    it('resolves dogecoin alt term', () => {
      expect(resolveProduct(MARKETS, 'dogecoin').productId).toBe(7);
    });
  });

  describe('by prefix match', () => {
    it('resolves by symbol prefix', () => {
      expect(resolveProduct(MARKETS, 'DOG').productId).toBe(7);
    });

    it('resolves by market name prefix', () => {
      expect(resolveProduct(MARKETS, 'SHIB').productId).toBe(9);
    });
  });

  describe('error cases', () => {
    it('throws for a completely unknown input', () => {
      expect(() => resolveProduct(MARKETS, 'ZZZZZ')).toThrow(
        'Unknown market "ZZZZZ"',
      );
    });

    it('handles whitespace-padded input', () => {
      expect(resolveProduct(MARKETS, '  SOL  ').productId).toBe(5);
    });
  });

  describe('with typeFilter', () => {
    it('resolves kBTC to spot when filtered to SPOT', () => {
      const result = resolveProduct(
        MARKETS,
        'kBTC',
        ProductEngineType.SPOT,
      );
      expect(result.productId).toBe(1);
      expect(result.type).toBe(ProductEngineType.SPOT);
    });

    it('resolves BTC to perp when filtered to PERP', () => {
      const result = resolveProduct(
        MARKETS,
        'BTC',
        ProductEngineType.PERP,
      );
      expect(result.productId).toBe(2);
      expect(result.type).toBe(ProductEngineType.PERP);
    });

    it('resolves wETH to spot when filtered to SPOT', () => {
      const result = resolveProduct(
        MARKETS,
        'wETH',
        ProductEngineType.SPOT,
      );
      expect(result.productId).toBe(3);
      expect(result.type).toBe(ProductEngineType.SPOT);
    });

    it('throws when numeric ID does not match type filter', () => {
      expect(() =>
        resolveProduct(MARKETS, '1', ProductEngineType.PERP),
      ).toThrow('Product 1 (kBTC/USDT0) is not a perp market.');
    });

    it('throws when no market of the filtered type exists', () => {
      expect(() =>
        resolveProduct(MARKETS, 'SOL', ProductEngineType.SPOT),
      ).toThrow('Unknown spot market "SOL"');
    });

    it('resolves alt search term with type filter', () => {
      const result = resolveProduct(
        MARKETS,
        'Wrapped Bitcoin',
        ProductEngineType.SPOT,
      );
      expect(result.productId).toBe(1);
    });

    it('allows numeric ID when type matches', () => {
      const result = resolveProduct(
        MARKETS,
        '3',
        ProductEngineType.SPOT,
      );
      expect(result.productId).toBe(3);
      expect(result.symbol).toBe('wETH');
    });
  });

  describe('stripped wrapper prefix', () => {
    it('resolves "btc" to kBTC spot via stripped prefix', () => {
      const result = resolveProduct(
        MARKETS,
        'btc',
        ProductEngineType.SPOT,
      );
      expect(result.productId).toBe(1);
      expect(result.symbol).toBe('kBTC');
    });

    it('resolves "eth" to wETH spot via stripped prefix', () => {
      const result = resolveProduct(
        MARKETS,
        'eth',
        ProductEngineType.SPOT,
      );
      expect(result.productId).toBe(3);
      expect(result.symbol).toBe('wETH');
    });

    it('prefers exact match over stripped prefix', () => {
      const result = resolveProduct(MARKETS, 'BTC');
      expect(result.productId).toBe(2);
      expect(result.type).toBe(ProductEngineType.PERP);
    });
  });
});
