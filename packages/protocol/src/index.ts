import { RULES_VERSION } from '@domino/rules';
import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;
export const SUPPORTED_RULES_VERSION = RULES_VERSION;

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
