import { type ChainEnv, ProductEngineType } from '@nadohq/client';

import { type DataEnv, getMetadataUrl } from '../dataEnv.js';

interface ApiPerpMetadata {
  marketName: string;
  symbol: string;
  icon: { asset: string };
  altSearchTerms: string[];
  quoteProductId: number;
  marketCategories: string[];
}

interface ApiSpotMetadata {
  token: {
    address: string;
    chainId: number;
    tokenDecimals: number;
    symbol: string;
    icon: { asset: string };
  };
  quoteProductId: number;
  marketName: string;
  altSearchTerms: string[];
  marketCategories: string[];
}

interface ApiEnvMetadata {
  perp: Record<string, ApiPerpMetadata>;
  spot: Record<string, ApiSpotMetadata>;
}

export interface Market {
  productId: number;
  symbol: string;
  marketName: string;
  type: ProductEngineType;
  decimals?: number;
  altSearchTerms: string[];
}

const cache = new Map<ChainEnv, Market[]>();

export async function getMarkets(
  dataEnv: DataEnv,
  chainEnv: ChainEnv,
): Promise<Market[]> {
  const existing = cache.get(chainEnv);
  if (existing) return existing;

  const url = getMetadataUrl(dataEnv);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch product metadata from ${url}: ${res.status} ${res.statusText}`,
    );
  }

  const allEnvs = (await res.json()) as Record<string, ApiEnvMetadata>;
  const env = allEnvs[chainEnv];
  if (!env) {
    throw new Error(
      `No product metadata found for chain env "${chainEnv}" in ${url}`,
    );
  }

  const markets: Market[] = [];

  for (const [id, entry] of Object.entries(env.perp)) {
    markets.push({
      productId: Number(id),
      symbol: entry.symbol,
      marketName: entry.marketName,
      type: ProductEngineType.PERP,
      altSearchTerms: entry.altSearchTerms ?? [],
    });
  }

  for (const [id, entry] of Object.entries(env.spot)) {
    markets.push({
      productId: Number(id),
      symbol: entry.token.symbol,
      marketName: entry.marketName,
      type: ProductEngineType.SPOT,
      decimals: entry.token.tokenDecimals,
      altSearchTerms: entry.altSearchTerms ?? [],
    });
  }

  cache.set(chainEnv, markets);
  return markets;
}

/**
 * Strips a single lowercase wrapper prefix from a token symbol so that
 * "kbtc" -> "btc", "weth" -> "eth", "kpepe" -> "pepe", etc.
 * Returns the original string if it doesn't look like a wrapped symbol.
 *
 * Not sure we need this - we should fuzzy match through all `altSearchTerms` + `marketName` + `symbol`.
 */
function stripWrapperPrefix(sym: string): string {
  if (sym.length > 1 && /^[a-z][A-Za-z]/.test(sym)) {
    return sym.slice(1);
  }
  return sym;
}

/**
 * Resolves a user-provided market identifier (symbol, market name, alt term,
 * or raw product ID) to a single Market. When the input matches both a perp
 * and a spot market at the same priority, the perp is preferred.
 *
 * Pass `typeFilter` to restrict resolution to a specific market type (e.g.
 * `ProductEngineType.SPOT` for spot commands, `ProductEngineType.PERP` for
 * perp commands). Numeric product IDs are validated against the filter.
 */
export function resolveProduct(
  markets: Market[],
  input: string,
  typeFilter?: ProductEngineType,
): Market {
  const trimmed = input.trim();
  const typeLabel =
    typeFilter === ProductEngineType.SPOT
      ? 'spot'
      : typeFilter === ProductEngineType.PERP
        ? 'perp'
        : undefined;

  if (/^\d+$/.test(trimmed)) {
    const id = parseInt(trimmed, 10);
    const found = markets.find((m) => m.productId === id);
    if (!found) {
      throw new Error(
        `No market with product ID ${id}. Run "nado market list" to list available markets.`,
      );
    }
    if (typeFilter != null && found.type !== typeFilter) {
      throw new Error(
        `Product ${id} (${found.marketName}) is not a ${typeLabel} market.`,
      );
    }
    return found;
  }

  const filtered = typeFilter != null ? markets.filter((m) => m.type === typeFilter) : markets;
  const q = trimmed.toLowerCase();

  const candidates: { market: Market; priority: number }[] = [];

  for (const m of filtered) {
    const sym = m.symbol.toLowerCase();
    const name = m.marketName.toLowerCase();
    const alts = m.altSearchTerms.map((a) => a.toLowerCase());

    if (sym === q || name === q) {
      candidates.push({ market: m, priority: 0 });
    } else if (alts.includes(q)) {
      candidates.push({ market: m, priority: 1 });
    } else if (sym.startsWith(q) || name.startsWith(q)) {
      candidates.push({ market: m, priority: 2 });
    } else if (stripWrapperPrefix(sym) === q) {
      candidates.push({ market: m, priority: 3 });
    }
  }

  if (candidates.length === 0) {
    const suffix = typeLabel ? ` ${typeLabel}` : '';
    throw new Error(
      `Unknown${suffix} market "${input}". Run "nado market list" to list available markets.`,
    );
  }

  candidates.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.market.type !== b.market.type) {
      return a.market.type === ProductEngineType.PERP ? -1 : 1;
    }
    return 0;
  });

  const best = candidates[0];
  const samePriority = candidates.filter((c) => c.priority === best.priority);

  // NOTE: When `samePriority.length <= 2`, the first candidate is returned
  // without further disambiguation. The sort above places the PERP before SPOT
  // on ties, so a 2-match case (one perp, one spot) silently returns the perp.
  // This is intentional per the JSDoc, but a user typing 'BTC' expecting spot
  // could be surprised. Consider logging which market was selected when the
  // result is ambiguous between types.
  if (samePriority.length <= 2) {
    return samePriority[0].market;
  }

  const names = samePriority
    .map((c) => `${c.market.marketName} (${c.market.productId})`)
    .join(', ');
  throw new Error(`Ambiguous market "${input}". Matches: ${names}`);
}

/**
 * Like `resolveProduct` but returns *all* matching markets instead of picking
 * one. Useful for commands like `account orders` where `BTC` should match both
 * the spot and perp product.
 */
export function resolveAllProducts(
  markets: Market[],
  input: string,
): Market[] {
  const trimmed = input.trim();

  if (/^\d+$/.test(trimmed)) {
    const id = parseInt(trimmed, 10);
    const found = markets.find((m) => m.productId === id);
    if (!found) {
      throw new Error(
        `No market with product ID ${id}. Run "nado market list" to list available markets.`,
      );
    }
    return [found];
  }

  const q = trimmed.toLowerCase();
  const candidates: { market: Market; priority: number }[] = [];

  for (const m of markets) {
    const sym = m.symbol.toLowerCase();
    const name = m.marketName.toLowerCase();
    const alts = m.altSearchTerms.map((a) => a.toLowerCase());

    if (sym === q || name === q) {
      candidates.push({ market: m, priority: 0 });
    } else if (alts.includes(q)) {
      candidates.push({ market: m, priority: 1 });
    } else if (sym.startsWith(q) || name.startsWith(q)) {
      candidates.push({ market: m, priority: 2 });
    } else if (stripWrapperPrefix(sym) === q) {
      candidates.push({ market: m, priority: 3 });
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      `Unknown market "${input}". Run "nado market list" to list available markets.`,
    );
  }

  const bestPriority = Math.min(...candidates.map((c) => c.priority));
  return candidates
    .filter((c) => c.priority === bestPriority)
    .map((c) => c.market);
}

export async function getTokenDecimals(
  dataEnv: DataEnv,
  chainEnv: ChainEnv,
  productId: number,
): Promise<number> {
  const markets = await getMarkets(dataEnv, chainEnv);
  const market = markets.find((m) => m.productId === productId);
  if (market?.decimals == null) {
    throw new Error(
      `Unknown token decimals for product ${productId} on ${chainEnv}.`,
    );
  }
  return market.decimals;
}
