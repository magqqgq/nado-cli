import * as readline from 'node:readline';

let sharedReadline: readline.Interface | null = null;

/**
 * Register an external readline interface (e.g. the shell REPL) so that
 * `confirm()` and `select()` reuse it instead of creating a competing one on stdin.
 */
export function setSharedReadline(rl: readline.Interface | null): void {
  sharedReadline = rl;
}

export function getSharedReadline(): readline.Interface | null {
  return sharedReadline;
}

// Is there no lib for building cli's?
/**
 * Prompts the user for y/n confirmation in the terminal.
 * Returns true if the user confirms, false otherwise.
 */
export async function confirm(message: string): Promise<boolean> {
  if (sharedReadline) {
    return new Promise((resolve) => {
      sharedReadline!.question(`${message} [y/N] `, (answer) => {
        resolve(answer.trim().toLowerCase() === 'y');
      });
    });
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });

  return new Promise((resolve) => {
    rl.question(`${message} [y/N] `, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'y');
    });
  });
}
