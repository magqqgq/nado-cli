import { removeDecimals, toPrintableObject } from '@nadohq/client';
import chalk from 'chalk';
import Table from 'cli-table3';

import { fmtNumber, fmtUsd } from '../utils/formatting.js';

interface HealthBucket {
  health: string;
  assets: string;
  liabilities: string;
}

interface Balance {
  symbol?: string;
  productId: number;
  type: number;
  amount: string;
  oraclePrice: string;
}

interface IsolatedPosition {
  baseBalance: {
    productId: number;
    symbol?: string;
    amount: string;
    oraclePrice: string;
  };
  quoteBalance: {
    amount: string;
  };
  healths: {
    initial: string;
    maintenance: string;
  };
  enrichment?: PositionEnrichment | null;
}

interface PositionEnrichment {
  entryPrice: number | null;
  exitPrice: number | null;
  unrealizedPnl: number | null;
  pnlFrac: number | null;
  liquidationPrice: number | null;
}

interface Summary {
  health: {
    initial: HealthBucket;
    maintenance: HealthBucket;
  };
  balances: Balance[];
  isolatedPositions: IsolatedPosition[];
  positionEnrichments?: Record<number, PositionEnrichment>;
}

const fromX18 = (v: string) => removeDecimals(v).toNumber();

function fmtAmt(n: number): string {
  if (n === 0) return '0';
  if (Math.abs(n) >= 1000) return fmtNumber(n, 2);
  if (Math.abs(n) >= 1) return fmtNumber(n, 4);
  return fmtNumber(n, Math.abs(n) >= 0.001 ? 6 : 8);
}

function fmtPnl(n: number | null): string {
  if (n == null) return chalk.dim('-');
  const prefix = n >= 0 ? '+' : '';
  const str = `${prefix}${fmtUsd(n)}`;
  return n >= 0 ? chalk.green(str) : chalk.red(str);
}

function fmtPnlPct(frac: number | null): string {
  if (frac == null) return chalk.dim('-');
  const pct = frac * 100;
  const prefix = pct >= 0 ? '+' : '';
  const str = `${prefix}${pct.toFixed(2)}%`;
  return pct >= 0 ? chalk.green(str) : chalk.red(str);
}

function fmtPrice(n: number | null): string {
  if (n == null) return chalk.dim('-');
  return fmtUsd(n);
}

export function formatSummaryTable(data: unknown): string {
  const d = toPrintableObject(data) as Summary;
  const sections: string[] = [];
  const enrichments = d.positionEnrichments ?? {};

  const healthTable = new Table({
    head: ['', 'Health', 'Assets', 'Liabilities'].map((h) => chalk.cyan(h)),
  });
  for (const [label, bucket] of [
    ['Initial', d.health.initial],
    ['Maintenance', d.health.maintenance],
  ] as [string, HealthBucket][]) {
    healthTable.push([
      label,
      fmtUsd(fromX18(bucket.health)),
      fmtUsd(fromX18(bucket.assets)),
      fmtUsd(fromX18(bucket.liabilities)),
    ]);
  }
  sections.push(chalk.bold('Health') + '\n' + healthTable.toString());

  const spotBalances = d.balances.filter((b) => {
    const amt = fromX18(b.amount);
    return Math.abs(amt) > 1e-12 && b.type !== 1;
  });
  const crossPerps = d.balances.filter((b) => {
    const amt = fromX18(b.amount);
    return Math.abs(amt) > 1e-12 && b.type === 1;
  });

  if (spotBalances.length > 0) {
    const balanceTable = new Table({
      head: ['Symbol', 'ID', 'Amount', 'Price', 'Value'].map((h) =>
        chalk.cyan(h),
      ),
    });

    for (const b of spotBalances) {
      const amt = fromX18(b.amount);
      const price = parseFloat(b.oraclePrice);
      const value = amt * price;

      balanceTable.push([
        b.symbol ?? `#${b.productId}`,
        String(b.productId),
        fmtAmt(amt),
        fmtUsd(price),
        fmtUsd(value),
      ]);
    }

    sections.push(
      chalk.bold(`Balances`) +
        chalk.dim(` (${spotBalances.length})`) +
        '\n' +
        balanceTable.toString(),
    );
  } else {
    sections.push(chalk.bold('Balances') + chalk.dim(' (none)'));
  }

  if (crossPerps.length > 0) {
    const crossTable = new Table({
      head: [
        'Market',
        'Side',
        'Size',
        'Entry',
        'Oracle',
        'Notional',
        'uPnL',
        'uPnL %',
        'Liq Price',
      ].map((h) => chalk.cyan(h)),
    });

    for (const b of crossPerps) {
      const size = fromX18(b.amount);
      const side = size > 0 ? 'long' : 'short';
      const oracle = parseFloat(b.oraclePrice);
      const notional = Math.abs(size) * oracle;
      const e = enrichments[b.productId];

      crossTable.push([
        b.symbol ?? `#${b.productId}`,
        side,
        fmtAmt(Math.abs(size)),
        fmtPrice(e?.entryPrice ?? null),
        fmtUsd(oracle),
        fmtUsd(notional),
        fmtPnl(e?.unrealizedPnl ?? null),
        fmtPnlPct(e?.pnlFrac ?? null),
        fmtPrice(e?.liquidationPrice ?? null),
      ]);
    }

    sections.push(
      chalk.bold(`Cross Positions`) +
        chalk.dim(` (${crossPerps.length})`) +
        '\n' +
        crossTable.toString(),
    );
  }

  if (d.isolatedPositions?.length > 0) {
    const isoTable = new Table({
      head: [
        'Market',
        'Side',
        'Size',
        'Entry',
        'Oracle',
        'Notional',
        'uPnL',
        'uPnL %',
        'Liq Price',
        'Margin',
      ].map((h) => chalk.cyan(h)),
    });

    for (const pos of d.isolatedPositions) {
      const base = pos.baseBalance;
      const size = fromX18(base.amount);
      if (Math.abs(size) < 1e-12) continue;
      const side = size > 0 ? 'long' : 'short';
      const oracle = parseFloat(base.oraclePrice);
      const notional = Math.abs(size) * oracle;
      const margin = fromX18(pos.quoteBalance.amount);
      const e = pos.enrichment;

      isoTable.push([
        base.symbol ?? `#${base.productId}`,
        side,
        fmtAmt(Math.abs(size)),
        fmtPrice(e?.entryPrice ?? null),
        fmtUsd(oracle),
        fmtUsd(notional),
        fmtPnl(e?.unrealizedPnl ?? null),
        fmtPnlPct(e?.pnlFrac ?? null),
        fmtPrice(e?.liquidationPrice ?? null),
        fmtUsd(margin),
      ]);
    }

    sections.push(
      chalk.bold(`Isolated Positions`) +
        chalk.dim(` (${d.isolatedPositions.length})`) +
        '\n' +
        isoTable.toString(),
    );
  }

  return sections.join('\n\n');
}
