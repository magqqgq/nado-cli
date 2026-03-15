import { describe, expect, it } from 'vitest';

import {
  formatError,
  ToolExecutionError,
} from '../../utils/errors.js';

describe('ToolExecutionError', () => {
  it('includes the tool name in the message', () => {
    const err = new ToolExecutionError('my_tool', 'something went wrong');
    expect(err.message).toBe('[my_tool] something went wrong');
    expect(err.name).toBe('ToolExecutionError');
    expect(err.toolName).toBe('my_tool');
  });

  it('appends cause message', () => {
    const cause = new Error('root cause');
    const err = new ToolExecutionError('my_tool', 'wrapper', cause);
    expect(err.message).toBe('[my_tool] wrapper: root cause');
    expect(err.cause).toBe(cause);
  });

  it('redacts 64-hex-char strings in cause message', () => {
    const key =
      '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
    const cause = new Error(`failed with key ${key}`);
    const err = new ToolExecutionError('test', 'op failed', cause);
    expect(err.message).toContain('0x[REDACTED]');
    expect(err.message).not.toContain(key);
  });

  it('does not redact shorter hex strings in cause', () => {
    const short = '0x1234abcd';
    const cause = new Error(`hash is ${short}`);
    const err = new ToolExecutionError('test', 'info', cause);
    expect(err.message).toContain(short);
  });
});

describe('formatError', () => {
  it('returns the message for ToolExecutionError', () => {
    const err = new ToolExecutionError('tool', 'failed');
    expect(formatError(err)).toBe('[tool] failed');
  });

  it('redacts secrets in generic Error messages', () => {
    const key =
      '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
    const err = new Error(`key was ${key}`);
    const result = formatError(err);
    expect(result).toContain('0x[REDACTED]');
    expect(result).not.toContain(key);
  });

  it('stringifies non-Error values', () => {
    expect(formatError(42)).toBe('42');
    expect(formatError('plain string')).toBe('plain string');
  });
});
