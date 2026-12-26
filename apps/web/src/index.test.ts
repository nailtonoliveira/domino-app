import { PROTOCOL_VERSION } from '@domino/protocol';
import { RULES_VERSION } from '@domino/rules';
import { describe, expect, it } from 'vitest';

describe('@domino/web', () => {
  it('runs in jsdom and resolves workspace aliases', () => {
    const el = document.createElement('div');
    el.textContent = `Dominó r${RULES_VERSION} p${PROTOCOL_VERSION}`;
    expect(el.textContent).toBe('Dominó r1 p1');
  });
});
