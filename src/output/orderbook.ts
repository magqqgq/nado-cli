import chalk from 'chalk';

export interface OrderbookLevel {
  price: number;
  size: number;
}

interface OrderbookSnapshot {
  asks: OrderbookLevel[];
  bids: OrderbookLevel[];
}

const BLOCK = '\u2588';

export function renderOrderbook(
  market: string,
  snapshot: OrderbookSnapshot,
): string {
  const termWidth = process.stdout.columns || 80;
  const now = new Date();
  const timestamp = now.toLocaleTimeString('en-GB', { hour12: false });

  const title = `${market} Order Book (watching)`;
  const updated = `Last updated: ${timestamp}`;
  const headerLine = title + ' '.repeat(Math.max(1, termWidth - title.length - updated.length)) + chalk.dim(updated);

  const asks = [...snapshot.asks]
    .sort((a, b) => b.price - a.price)
    .slice(-15);
  const bids = [...snapshot.bids]
    .sort((a, b) => b.price - a.price)
    .slice(0, 15);

  const allLevels = [...asks, ...bids];
  if (allLevels.length === 0) {
    return [headerLine, '', chalk.dim('  No orderbook data'), ''].join('\n');
  }

  const maxSize = Math.max(...allLevels.map((l) => l.size));
  const priceDecs = guessPriceDecimals(allLevels);
  const sizeDecs = guessSizeDecimals(allLevels);

  const priceColW = Math.max(
    6,
    ...allLevels.map((l) => fmtPrice(l.price, priceDecs).length),
  );
  const sizeColW = Math.max(
    6,
    ...allLevels.map((l) => fmtSize(l.size, sizeDecs).length),
  );

  const labelPadding = 4;
  const barMaxW = Math.max(
    10,
    termWidth - priceColW - sizeColW - labelPadding * 2,
  );

  const colHeader =
    chalk.dim(pad('price', priceColW)) +
    '  ' +
    chalk.dim(padLeft('size', sizeColW)) +
    '    ' +
    chalk.dim('depth');

  const lines: string[] = [headerLine, '', colHeader];

  for (const level of asks) {
    const barLen = maxSize > 0 ? Math.max(1, Math.round((level.size / maxSize) * barMaxW)) : 0;
    const bar = chalk.redBright(BLOCK.repeat(barLen));
    lines.push(
      chalk.red(pad(fmtPrice(level.price, priceDecs), priceColW)) +
        '  ' +
        chalk.red(padLeft(fmtSize(level.size, sizeDecs), sizeColW)) +
        '    ' +
        bar,
    );
  }

  const spread = asks.length > 0 && bids.length > 0
    ? Math.abs(asks[asks.length - 1].price - bids[0].price)
    : 0;
  const spreadStr = `spread: ${fmtPrice(spread, priceDecs)}`;
  const spreadPad = Math.max(0, Math.floor((termWidth - spreadStr.length) / 2));
  lines.push('');
  lines.push(' '.repeat(spreadPad) + chalk.bold.yellow(spreadStr));
  lines.push('');

  for (const level of bids) {
    const barLen = maxSize > 0 ? Math.max(1, Math.round((level.size / maxSize) * barMaxW)) : 0;
    const bar = chalk.green(BLOCK.repeat(barLen));
    lines.push(
      chalk.greenBright(pad(fmtPrice(level.price, priceDecs), priceColW)) +
        '  ' +
        chalk.greenBright(padLeft(fmtSize(level.size, sizeDecs), sizeColW)) +
        '    ' +
        bar,
    );
  }

  lines.push('');
  lines.push(chalk.dim('Press Ctrl+C to exit'));

  return lines.join('\n');
}

function fmtPrice(value: number, decimals: number): string {
  return value.toFixed(decimals);
}

function fmtSize(value: number, decimals: number): string {
  return value.toFixed(decimals);
}

function pad(str: string, width: number): string {
  return str.padEnd(width);
}

function padLeft(str: string, width: number): string {
  return str.padStart(width);
}

// Why do we need to guess anything if we can just get the market config via a query?
function guessPriceDecimals(levels: OrderbookLevel[]): number {
  let maxDec = 1;
  for (const l of levels) {
    const s = l.price.toString();
    const dot = s.indexOf('.');
    if (dot >= 0) maxDec = Math.max(maxDec, s.length - dot - 1);
  }
  return Math.min(maxDec, 6);
}

function guessSizeDecimals(levels: OrderbookLevel[]): number {
  let maxDec = 2;
  for (const l of levels) {
    const s = l.size.toString();
    const dot = s.indexOf('.');
    if (dot >= 0) maxDec = Math.max(maxDec, s.length - dot - 1);
  }
  return Math.min(maxDec, 6);
}
