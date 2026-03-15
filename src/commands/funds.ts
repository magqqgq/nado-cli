import chalk from 'chalk';
import { Command } from 'commander';

import {
  depositCollateral,
  transferQuote,
  withdrawCollateral,
} from '../handlers/funds.js';
import { select } from '../utils/select.js';
import { requireOwner, runConfirmed } from './helpers.js';

export function createFundsCommand(): Command {
  const funds = new Command('funds').description(
    'Deposit, withdraw, and transfer funds',
  );

  funds
    .command('deposit')
    .description('Deposit collateral from wallet into subaccount')
    .argument('<amount>', 'Amount to deposit (e.g. 100 for 100 USDT0)')
    .option('--product-id <id>', 'Spot product ID (0 = USDT0)', '0')
    .action(
      async (
        amountStr: string,
        opts: { productId: string },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const amount = parseFloat(amountStr);
          const productId = parseInt(opts.productId, 10);

          const summary = [
            '',
            chalk.bold(`  Deposit ${amount} (product ${productId})`),
            chalk.dim('  Requires wallet balance and gas'),
            '',
          ].join('\n');

          return {
            summary,
            execute: () => depositCollateral(ctx, { productId, amount }),
          };
        });
      },
    );

  funds
    .command('withdraw')
    .description('Withdraw collateral from subaccount to wallet')
    .argument('<amount>', 'Amount to withdraw (e.g. 100 for 100 USDT0)')
    .option('--product-id <id>', 'Spot product ID (0 = USDT0)', '0')
    .action(
      async (
        amountStr: string,
        opts: { productId: string },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx) => {
          const amount = parseFloat(amountStr);
          const productId = parseInt(opts.productId, 10);

          const summary = [
            '',
            chalk.bold(`  Withdraw ${amount} (product ${productId})`),
            chalk.dim('  A withdrawal fee may apply on top of this amount'),
            '',
          ].join('\n');

          return {
            summary,
            execute: () => withdrawCollateral(ctx, { productId, amount }),
          };
        });
      },
    );

  funds
    .command('transfer')
    .description('Transfer USDT0 between subaccounts')
    .argument('<amount>', 'Amount of USDT0 to transfer')
    .option('--from <name>', 'Source subaccount name')
    .option('--to <name>', 'Destination subaccount name')
    .action(
      async (
        amountStr: string,
        opts: { from?: string; to?: string },
        cmd: Command,
      ) => {
        await runConfirmed(cmd, async (ctx, config) => {
          const amount = parseFloat(amountStr);
          const from = opts.from ?? config.subaccountName;
          let to = opts.to;

          if (!to) {
            const owner = requireOwner(config);
            const subaccounts =
              await ctx.client.context.indexerClient.listSubaccounts({
                address: owner,
                limit: 100,
              });

            const others = subaccounts.filter(
              (s) => s.subaccountName !== from && !s.isolated,
            );

            if (others.length === 0) {
              throw new Error(
                `No other subaccounts found for this wallet. Create another subaccount first.`,
              );
            }

            if (others.length === 1) {
              to = others[0].subaccountName;
            } else {
              to = await select('Select destination subaccount:', others.map((s) => ({
                label: s.subaccountName,
                value: s.subaccountName,
              })));
            }
          }

          const summary = [
            '',
            chalk.bold(`  Transfer ${amount} USDT0`),
            `  From: ${from}`,
            `  To:   ${to}`,
            '',
          ].join('\n');

          return {
            summary,
            execute: () =>
              transferQuote(ctx, {
                amount,
                subaccountName: from,
                recipientSubaccountName: to,
              }),
          };
        });
      },
    );

  return funds;
}
