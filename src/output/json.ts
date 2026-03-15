import { toPrintableObject } from '@nadohq/client';

import type { CommandResult } from '../handlers/types.js';

export function renderJson(result: CommandResult): string {
  return JSON.stringify(toPrintableObject(result.data), null, 2);
}
