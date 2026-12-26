import { describe, expect, it } from 'vitest';
import { HealthResponseSchema, PROTOCOL_VERSION, SUPPORTED_RULES_VERSION } from './index.js';

describe('@domino/protocol', () => {
  it('exposes protocol version and health schema', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(SUPPORTED_RULES_VERSION).toBe(1);
    expect(HealthResponseSchema.parse({ ok: true })).toEqual({ ok: true });
  });
});
