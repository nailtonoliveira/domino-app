import { RULES_VERSION } from '@domino/rules';

export const PROTOCOL_VERSION = 1 as const;
export const SUPPORTED_RULES_VERSION = RULES_VERSION;

export * from './errors.js';
export * from './http.js';
export * from './ws.js';
