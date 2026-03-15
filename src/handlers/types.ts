/**
 * Unified result type returned by all command handlers.
 * Carries both structured data (for JSON output) and
 * table-ready rows (for CLI table output).
 */
export interface CommandResult<T = unknown> {
  /** Raw structured data for JSON serialization. */
  data: T;
  /** Column headers for table rendering. */
  headers?: string[];
  /** Row data for table rendering. Each row is an array of cell strings. */
  rows?: string[][];
}
