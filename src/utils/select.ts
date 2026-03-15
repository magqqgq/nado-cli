import * as readline from 'node:readline';

import { getSharedReadline } from './confirm.js';

/**
 * Prompts the user to select one option from a numbered list.
 * Returns the selected option value, or null if cancelled.
 */
export async function select<T>(
  message: string,
  options: { label: string; value: T }[],
): Promise<T> {
  if (options.length === 0) {
    throw new Error('No options provided for selection.');
  }

  const lines = options.map((opt, i) => `  ${i + 1}) ${opt.label}`);
  console.error(`${message}\n${lines.join('\n')}`);

  const shared = getSharedReadline();

  const ask = (rl: readline.Interface, close: boolean) =>
    new Promise<T>((resolve, reject) => {
      rl.question('Select: ', (answer) => {
        if (close) rl.close();
        const idx = parseInt(answer.trim(), 10) - 1;
        if (isNaN(idx) || idx < 0 || idx >= options.length) {
          reject(new Error('Invalid selection. Aborted.'));
          return;
        }
        resolve(options[idx].value);
      });
    });

  if (shared) {
    return ask(shared, false);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  return ask(rl, true);
}
