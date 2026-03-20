import { removeDecimals } from '@nadohq/client';
import chalk from 'chalk';
import { Command } from 'commander';

import {
  burnNlp,
  getNlpLockedBalances,
  getNlpPoolInfo,
  getNlpSnapshots,
  mintNlp,
} from '../handlers/nlp.js';
import { fmtNumber } from '../utils/formatting.js';
import { requireOwner, run, runConfirmed } from './helpers.js';

export function createNlpCommand(): Command {
  const nlp = new Command('nlp').description('NLP vault commands');

  nlp
    .command('info')
    .description('Get NLP vault pool info and current state')
    .action(async (_opts: unknown, cmd: Command) => {
      await run(cmd, (ctx) => getNlpPoolInfo(ctx));
    });

  nlp
    .command('balance')
    .description('Get NLP locked/unlocked balances for a subaccount')
    .action(async (_opts: unknown, cmd: Command) => {
      await run(cmd, (ctx, config) => {
        const owner = requireOwner(config);
        return getNlpLockedBalances(ctx, {
          subaccountOwner: owner,
          subaccountName: config.subaccountName,
        });
      });
    });

  nlp
    .command('mint')
    .description('Deposit USDT0 into the NLP vault to mint NLP tokens')
    .argument('<amount>', 'Amount of USDT0 to deposit')
    .action(async (amountStr: string, _opts: unknown, cmd: Command) => {
      await runConfirmed(cmd, (ctx) => {
        const amount = parseFloat(amountStr);

        const summary = [
          '',
          chalk.bold(`  Mint NLP with ${amount} USDT0`),
          chalk.dim('  Minted tokens have a lock-up period'),
          '',
        ].join('\n');

        return {
          summary,
          execute: () => mintNlp(ctx, { quoteAmount: amount }),
        };
      });
    });

  nlp
    .command('burn')
    .description('Burn NLP tokens to withdraw USDT0 from the vault')
    .argument('<amount>', 'Amount of NLP tokens to burn')
    .action(async (amountStr: string, _opts: unknown, cmd: Command) => {
      await runConfirmed(cmd, async (ctx, config) => {
        const amount = parseFloat(amountStr);
        const owner = requireOwner(config);

        const balances =
          await ctx.client.context.engineClient.getNlpLockedBalances({
            subaccountOwner: owner,
            subaccountName: config.subaccountName,
          });
        const unlocked = removeDecimals(balances.balanceUnlocked.balance);

        const summary = [
          '',
          chalk.bold(`  Burn ${amount} NLP`),
          chalk.dim(
            `  Unlocked balance: ${fmtNumber(unlocked.toNumber(), 6)} NLP`,
          ),
          '',
        ].join('\n');

        return {
          summary,
          execute: () => burnNlp(ctx, { nlpAmount: amount }),
        };
      });
    });

  nlp
    .command('snapshots')
    .description('Get historical NLP vault snapshots')
    .option(
      '-g, --granularity <seconds>',
      'Snapshot interval in seconds (3600=hourly, 86400=daily)',
      '86400',
    )
    .option('-l, --limit <count>', 'Number of snapshots to return', '100')
    .action(
      async (opts: { granularity: string; limit: string }, cmd: Command) => {
        await run(cmd, (ctx) =>
          getNlpSnapshots(ctx, {
            granularity: parseInt(opts.granularity, 10),
            limit: parseInt(opts.limit, 10),
          }),
        );
      },
    );

  return nlp;
}
