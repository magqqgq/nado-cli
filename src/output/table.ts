import { toPrintableObject } from '@nadohq/client';
import chalk from 'chalk';
import Table from 'cli-table3';

import type { CommandResult } from '../handlers/types.js';

export function renderTable(result: CommandResult): string {
  if (result.headers?.length && result.rows?.length) {
    return renderExplicitTable(result.headers, result.rows);
  }

  const data = toPrintableObject(result.data);

  if (
    Array.isArray(data) &&
    data.length > 0 &&
    typeof data[0] === 'object' &&
    data[0] !== null
  ) {
    return renderArrayAsTable(data as Record<string, unknown>[]);
  }

  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    return renderObjectAsTable(data as Record<string, unknown>);
  }

  return JSON.stringify(data, null, 2);
}

function renderExplicitTable(headers: string[], rows: string[][]): string {
  const table = new Table({
    head: headers.map((h) => chalk.cyan(h)),
  });
  for (const row of rows) {
    table.push(row);
  }
  return table.toString();
}

function renderArrayAsTable(data: Record<string, unknown>[]): string {
  const keys = Object.keys(data[0]).filter((k) => {
    const v = data[0][k];
    return v === null || v === undefined || typeof v !== 'object';
  });

  if (keys.length === 0) {
    return JSON.stringify(data, null, 2);
  }

  const table = new Table({
    head: keys.map((k) => chalk.cyan(k)),
  });

  const maxRows = 100;
  for (const item of data.slice(0, maxRows)) {
    table.push(keys.map((k) => fmtCell(item[k])));
  }

  let output = table.toString();
  if (data.length > maxRows) {
    output += chalk.dim(`\n… and ${data.length - maxRows} more rows`);
  }
  return output;
}

function renderObjectAsTable(data: Record<string, unknown>): string {
  const table = new Table();

  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'object' && value !== null) {
      if (Array.isArray(value)) {
        if (value.length === 0) {
          table.push({ [chalk.cyan(key)]: chalk.dim('[]') });
        } else if (value.every((v) => typeof v !== 'object' || v === null)) {
          table.push({
            [chalk.cyan(key)]: value.map((v) => fmtCell(v)).join(', '),
          });
        } else {
          for (const [i, item] of value.entries()) {
            const label = value.length === 1 ? key : `${key}[${i}]`;
            table.push({
              [chalk.cyan(label)]: fmtNestedValue(item),
            });
          }
        }
      } else {
        table.push({
          [chalk.cyan(key)]: fmtNestedValue(value),
        });
      }
    } else {
      table.push({ [chalk.cyan(key)]: fmtCell(value) });
    }
  }

  return table.toString();
}

function fmtNestedValue(value: unknown): string {
  if (value === null || value === undefined) return chalk.dim('-');
  if (typeof value !== 'object') return fmtCell(value);

  if (Array.isArray(value)) {
    if (value.length === 0) return chalk.dim('[]');
    if (value.every((v) => typeof v !== 'object' || v === null)) {
      return value.map((v) => fmtCell(v)).join(', ');
    }
    return value.map((item) => fmtCompact(item)).join('\n');
  }

  return Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${fmtNestedValue(v)}`)
    .join('\n');
}

/** Single-line comma-separated rendering for objects inside arrays. */
function fmtCompact(value: unknown): string {
  if (value === null || value === undefined) return chalk.dim('-');
  if (typeof value !== 'object') return fmtCell(value);
  if (Array.isArray(value)) return value.map((v) => fmtCompact(v)).join(', ');
  return Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${fmtCompact(v)}`)
    .join(', ');
}

function fmtCell(value: unknown): string {
  if (value === null || value === undefined) return chalk.dim('-');
  if (typeof value === 'number') return value.toLocaleString('en-US');
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value as boolean | bigint | symbol);
}
