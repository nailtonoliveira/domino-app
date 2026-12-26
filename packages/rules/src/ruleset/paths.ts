const FORBIDDEN_POINTER_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Allowlist of JSON Pointer paths that `RoomOptionDef` binds are permitted to mutate.
 * Matches contract `regras-dinamicas-v2.md` §5.
 */
export const ALLOWED_OPTION_PATHS: ReadonlySet<string> = new Set<string>([
  // spinner/*
  '/spinner/enabled',
  '/spinner/trigger',
  '/spinner/arms',
  '/spinner/sideArmsUnlock',
  '/spinner/emptySideArmsCount',
  // deal
  '/deal/drawEnabled',
  // match
  '/match/targetPoints',
  // bonuses/*/enabled|points
  '/bonuses/winWithDouble/enabled',
  '/bonuses/winWithDouble/points',
  '/bonuses/passChain/enabled',
  '/bonuses/passChain/points',
  '/bonuses/allOthersPass/enabled',
  '/bonuses/allOthersPass/points',
  // playScoring/*
  '/playScoring/enabled',
  '/playScoring/sumMultipleOf',
  '/playScoring/pointsMode',
  '/playScoring/doubleTipCountsBoth',
  // roundEnd/rounding/*
  '/roundEnd/rounding/mode',
  '/roundEnd/rounding/multiple',
  // opening/*
  '/opening/firstRound',
  '/opening/nextRoundsAfterDomino',
  '/opening/nextRoundsAfterBlocked',
]);

/** Returns true if `path` is an allowlisted JSON Pointer path for room option binds. */
export function isAllowedOptionPath(path: string): boolean {
  return ALLOWED_OPTION_PATHS.has(path);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodePointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Safely assigns `value` at a JSON Pointer `path` on `target`, blocking prototype
 * pollution segments (`__proto__`, `constructor`, `prototype`) and non-own walks.
 */
export function setByJsonPointer(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  if (!isPlainRecord(target)) {
    throw new Error('Target must be a plain object.');
  }
  if (!path.startsWith('/') || path.length <= 1) {
    throw new Error(`Invalid JSON Pointer path "${path}".`);
  }

  const rawSegments = path.slice(1).split('/');
  const segments: string[] = [];
  for (const rawSeg of rawSegments) {
    if (rawSeg.length === 0) {
      throw new Error(`Invalid empty segment in JSON Pointer path "${path}".`);
    }
    const seg = decodePointerSegment(rawSeg);
    if (FORBIDDEN_POINTER_SEGMENTS.has(seg)) {
      throw new Error(`Forbidden segment "${seg}" in JSON Pointer path "${path}".`);
    }
    segments.push(seg);
  }

  let current: Record<string, unknown> = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      throw new Error(`Missing intermediate segment "${seg}" in path "${path}".`);
    }
    const next = current[seg];
    if (!isPlainRecord(next)) {
      throw new Error(`Intermediate segment "${seg}" in path "${path}" is not an object.`);
    }
    current = next;
  }

  const lastSegment = segments[segments.length - 1]!;
  Object.defineProperty(current, lastSegment, {
    value: structuredClone(value),
    writable: true,
    enumerable: true,
    configurable: true,
  });
}
