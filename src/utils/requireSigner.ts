import type { NadoContext, NadoContextWithSigner } from '../context.js';
import { ToolExecutionError } from './errors.js';

/**
 * Asserts that the client has a configured signer (PRIVATE_KEY) and a resolved
 * subaccount owner. Throws a user-friendly error if either is missing.
 */
export function requireSigner(
  toolName: string,
  ctx: NadoContext,
): asserts ctx is NadoContextWithSigner {
  if (!ctx.hasSigner) {
    throw new ToolExecutionError(
      toolName,
      'PRIVATE_KEY is required for write operations. Set it via `nado auth set`, the PRIVATE_KEY env var, or in ~/.config/nado/config.toml.',
    );
  }
  if (!ctx.subaccountOwner) {
    throw new ToolExecutionError(
      toolName,
      'Could not determine subaccount owner. Set --owner, SUBACCOUNT_OWNER env var, or ensure PRIVATE_KEY is correct.',
    );
  }
}
