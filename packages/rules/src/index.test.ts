import { describe, expect, it } from 'vitest';
import { RULES_VERSION } from './index.js';

describe('@domino/rules', () => {
  it('exposes RULES_VERSION', () => {
    expect(RULES_VERSION).toBe(1);
  });
});
