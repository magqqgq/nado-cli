import { Address } from 'viem';
import type { NadoContext } from '../context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { requireSigner } from '../utils/requireSigner.js';
import type { CommandResult } from './types.js';

// ---------------------------------------------------------------------------
// link_signer
// ---------------------------------------------------------------------------

export interface LinkSignerArgs {
  signer: string;
}

export async function linkSigner(
  ctx: NadoContext,
  args: LinkSignerArgs,
): Promise<CommandResult> {
  requireSigner('link_signer', ctx);

  try {
    const data = await ctx.client.subaccount.linkSigner({
      subaccountOwner: ctx.subaccountOwner!,
      subaccountName: ctx.subaccountName,
      signer: args.signer as Address,
    });
    return { data };
  } catch (err) {
    throw new ToolExecutionError(
      'link_signer',
      `Failed to link signer ${args.signer} to subaccount.`,
      err,
    );
  }
}
