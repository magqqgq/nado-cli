import { createRequire } from 'node:module';

import { Command } from 'commander';

import { createAccountCommand } from './commands/account.js';
import { createAuthCommand, createSetupCommand } from './commands/auth.js';
import { createFundsCommand } from './commands/funds.js';
import { createMarketCommand } from './commands/market.js';
import { createNlpCommand } from './commands/nlp.js';
import { createShellCommand } from './commands/shell.js';
import { createTradeCommand } from './commands/trade.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

export function createProgram(): Command {
  const program = new Command()
    .name('nado')
    .description(
      'CLI for the Nado Protocol - perpetual futures and spot trading on Ink',
    )
    .version(version)
    .option('--format <format>', 'Output format: table or json')
    .option(
      '--network <network>',
      'Data environment: nadoMainnet or nadoTestnet',
    )
    .option('--owner <address>', 'Subaccount owner address')
    .option('--subaccount <name>', 'Subaccount name')
    .option('-y, --force', 'Skip confirmation prompts')
    .option('--dry-run', 'Show what would be executed without submitting');

  program.addCommand(createMarketCommand());
  program.addCommand(createAccountCommand());
  program.addCommand(createTradeCommand());
  program.addCommand(createFundsCommand());
  program.addCommand(createNlpCommand());
  program.addCommand(createAuthCommand());
  program.addCommand(createSetupCommand());
  program.addCommand(createShellCommand(program));

  return program;
}
