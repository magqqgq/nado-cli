import type { OutputFormat } from '../config.js';
import type { CommandResult } from '../handlers/types.js';
import { renderJson } from './json.js';
import { renderTable } from './table.js';

export { renderJson } from './json.js';
export { renderTable } from './table.js';

export function render(result: CommandResult, format: OutputFormat): void {
  const output = format === 'json' ? renderJson(result) : renderTable(result);
  console.log(output);
}
