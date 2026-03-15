/** Format an array of product IDs for display, e.g. `[1, 2, 3]`. */
export function fmtProductIds(productIds: number[]): string {
  return `[${productIds.join(', ')}]`;
}

/** Format a number with commas and fixed decimal places. */
export function fmtNumber(value: number | string, decimals = 2): string {
  const num = typeof value === 'string' ? parseFloat(value) : value;
  if (isNaN(num)) return String(value);
  return num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Format a USD value with $ prefix. */
export function fmtUsd(value: number | string, decimals = 2): string {
  return `$${fmtNumber(value, decimals)}`;
}
