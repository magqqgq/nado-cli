import { describe, expect, it } from 'vitest';

import {
  fmtNumber,
  fmtProductIds,
  fmtUsd,
} from '../../utils/formatting.js';

describe('fmtNumber', () => {
  it('formats a positive number with default 2 decimals', () => {
    expect(fmtNumber(1234.5)).toBe('1,234.50');
  });

  it('formats with custom decimal places', () => {
    expect(fmtNumber(1234.5678, 4)).toBe('1,234.5678');
  });

  it('formats zero', () => {
    expect(fmtNumber(0)).toBe('0.00');
  });

  it('formats a negative number', () => {
    expect(fmtNumber(-42.1, 1)).toBe('-42.1');
  });

  it('parses a string input', () => {
    expect(fmtNumber('9999.99')).toBe('9,999.99');
  });

  it('returns the original string for NaN input', () => {
    expect(fmtNumber('abc')).toBe('abc');
  });
});

describe('fmtUsd', () => {
  it('prefixes with $', () => {
    expect(fmtUsd(100)).toBe('$100.00');
  });

  it('formats large values with commas', () => {
    expect(fmtUsd(1234567.89)).toBe('$1,234,567.89');
  });

  it('accepts a string value', () => {
    expect(fmtUsd('50.5')).toBe('$50.50');
  });
});

describe('fmtProductIds', () => {
  it('formats an array of product IDs', () => {
    expect(fmtProductIds([1, 2, 3])).toBe('[1, 2, 3]');
  });

  it('handles empty array', () => {
    expect(fmtProductIds([])).toBe('[]');
  });

  it('handles single element', () => {
    expect(fmtProductIds([42])).toBe('[42]');
  });
});
