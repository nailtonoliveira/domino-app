/** Anti-abuse validation limits for RuleSet v2 schemas. */
export const MAX_RULESET_BYTES = 16384 as const;
export const BONUS_POINTS_MIN = 0 as const;
export const BONUS_POINTS_MAX = 200 as const;
export const TARGET_POINTS_MIN = 20 as const;
export const TARGET_POINTS_MAX = 1000 as const;
export const HAND_SIZE_MIN = 3 as const;
export const HAND_SIZE_MAX = 7 as const;
export const SUM_MULTIPLES = [1, 5, 10] as const;
export const ROUNDING_MULTIPLES = [1, 5, 10] as const;
export const DISPLAY_MAX_CHARS = 400 as const;
export const MAX_ROOM_OPTIONS = 12 as const;
export const PLAYERS_MIN = 2 as const;
export const PLAYERS_MAX = 4 as const;
export const BLOCKED_MIN_POINTS_MIN = 0 as const;
export const BLOCKED_MIN_POINTS_MAX = 200 as const;
export const ROOM_OPTION_KEY_REGEX = /^[a-z][a-zA-Z0-9]{1,23}$/;
