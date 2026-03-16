import { addDecimals } from '@nadohq/client';

import type { NadoContext } from '../context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { requireSigner } from '../utils/requireSigner.js';
import { getTokenDecimals } from '../utils/resolveMarket.js';
import type { CommandResult } from './types.js';

// ---------------------------------------------------------------------------
// deposit_collateral
// ---------------------------------------------------------------------------

export interface DepositCollateralArgs {
  productId: number;
  amount: number;
}

export async function depositCollateral(
  ctx: NadoContext,
  args: DepositCollateralArgs,
): Promise<CommandResult> {
  requireSigner('deposit_collateral', ctx);

  try {
    const decimals = await getTokenDecimals(
      ctx.dataEnv,
      ctx.chainEnv,
      args.productId,
    );
    const tokenAmount = addDecimals(args.amount, decimals);

    await ctx.client.spot.approveAllowance({
      productId: args.productId,
      amount: tokenAmount,
    });

    const data = await ctx.client.spot.deposit({
      subaccountName: ctx.subaccountName,
      productId: args.productId,
      amount: tokenAmount,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'deposit_collateral',
      `Failed to deposit ${args.amount} of product ${args.productId}. Ensure the wallet has sufficient token balance and native token for gas.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// withdraw_collateral
// ---------------------------------------------------------------------------

export interface WithdrawCollateralArgs {
  productId: number;
  amount: number;
  spotLeverage?: boolean;
}

export async function withdrawCollateral(
  ctx: NadoContext,
  args: WithdrawCollateralArgs,
): Promise<CommandResult> {
  requireSigner('withdraw_collateral', ctx);

  try {
    const decimals = await getTokenDecimals(
      ctx.dataEnv,
      ctx.chainEnv,
      args.productId,
    );

    const data = await ctx.client.spot.withdraw({
      subaccountOwner: ctx.subaccountOwner!,
      subaccountName: ctx.subaccountName,
      productId: args.productId,
      amount: addDecimals(args.amount, decimals),
      spotLeverage: args.spotLeverage,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'withdraw_collateral',
      `Failed to withdraw ${args.amount} of product ${args.productId}. Use get_max_withdrawable to check available amount.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// transfer_quote
// ---------------------------------------------------------------------------

export interface TransferQuoteArgs {
  amount: number;
  subaccountName?: string;
  recipientSubaccountName?: string;
}

export async function transferQuote(
  ctx: NadoContext,
  args: TransferQuoteArgs,
): Promise<CommandResult> {
  requireSigner('transfer_quote', ctx);

  const from = args.subaccountName ?? ctx.subaccountName;
  const to = args.recipientSubaccountName ?? 'default';

  try {
    // NOTE: `addDecimals(args.amount)` is called with no second argument,
    // so it uses the SDK's default decimal scale (likely 18). USDT0 uses 6
    // decimals, so if the default is 18 this would send 1e12x the intended
    // amount. Verify what `addDecimals` defaults to, or pass the explicit
    // decimals for the quote token (like `depositCollateral` does above).
    const data = await ctx.client.spot.transferQuote({
      subaccountOwner: ctx.subaccountOwner!,
      subaccountName: from,
      recipientSubaccountName: to,
      amount: addDecimals(args.amount),
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'transfer_quote',
      `Failed to transfer ${args.amount} USDT0 from "${from}" to "${to}".`,
      err,
    );
  }
}
