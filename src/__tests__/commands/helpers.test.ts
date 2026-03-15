import { describe, expect, it } from 'vitest';

import { splitMarketArgs } from '../../commands/helpers.js';

describe('splitMarketArgs', () => {
  it('splits comma-separated values', () => {
    expect(splitMarketArgs('BTC,ETH,SOL')).toEqual(['BTC', 'ETH', 'SOL']);
  });

  it('trims whitespace around tokens', () => {
    expect(splitMarketArgs('BTC , ETH , SOL')).toEqual(['BTC', 'ETH', 'SOL']);
  });

  it('filters out empty strings', () => {
    expect(splitMarketArgs('BTC,,ETH,')).toEqual(['BTC', 'ETH']);
  });

  it('returns a single element for no commas', () => {
    expect(splitMarketArgs('BTC')).toEqual(['BTC']);
  });

  it('handles an empty string', () => {
    expect(splitMarketArgs('')).toEqual([]);
  });
});
