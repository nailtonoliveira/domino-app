import { PROTOCOL_VERSION, SUPPORTED_RULES_VERSION } from '@domino/protocol';
import { describe, expect, it } from 'vitest';

describe('@domino/web', () => {
  it('runs in jsdom and resolves workspace aliases', () => {
    const el = document.createElement('div');
    el.textContent = `Dominó r${SUPPORTED_RULES_VERSION} p${PROTOCOL_VERSION}`;
    expect(el.textContent).toBe('Dominó r2 p2');
  });
});
