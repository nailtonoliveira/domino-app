import { isDouble, parsePiece } from './pieces.js';
import type {
  Arm,
  BoardOpenEnd,
  BoardView,
  PieceId,
  Placed,
  RuleErrorV2,
  RuleSet,
} from './types.js';

/** Multi-arm board state supporting a round-opening spinner with up to 4 arms. */
export type BoardStateV2 = {
  center: Placed | null;
  spinner: boolean;
  arms: Record<Arm, Placed[]>;
};

/** Result of attempting to place a piece onto a v2 multi-arm board. */
export type PlaceOnBoardV2Result = { board: BoardStateV2 } | { error: RuleErrorV2 };

/** Legal play option for a piece across available arms on a v2 board. */
export type LegalPlayV2 = {
  pieceId: PieceId;
  arms: Arm[];
};

const MAIN_ARMS: readonly Arm[] = ['left', 'right'];
const LATERAL_ARMS: readonly Arm[] = ['up', 'down'];
const ALL_ARMS: readonly Arm[] = ['left', 'right', 'up', 'down'];

function isLateralArm(arm: Arm): boolean {
  return arm === 'up' || arm === 'down';
}

function canUseLateralArms(board: BoardStateV2, spinnerConfig: RuleSet['spinner']): boolean {
  return board.spinner && spinnerConfig.enabled && spinnerConfig.arms >= 4;
}

function armOuterPip(placed: Placed): number {
  const [a, b] = parsePiece(placed.pieceId);
  return placed.flipped ? a : b;
}

function centerExposedPip(center: Placed, arm: Arm): number | null {
  const [a, b] = parsePiece(center.pieceId);
  if (a === b) {
    return a;
  }
  if (arm === 'left') {
    return center.flipped ? b : a;
  }
  if (arm === 'right') {
    return center.flipped ? a : b;
  }
  return null;
}

function shouldTriggerSpinner(
  pieceId: PieceId,
  spinnerConfig: RuleSet['spinner'],
  isFirstRound: boolean,
): boolean {
  if (!spinnerConfig.enabled || !isDouble(pieceId)) {
    return false;
  }
  return (
    spinnerConfig.trigger === 'any-opening-double' ||
    spinnerConfig.trigger === 'first-double-played' ||
    (spinnerConfig.trigger === 'first-round-opening' && isFirstRound)
  );
}

/** Returns a fresh empty multi-arm v2 board state. */
export function emptyBoardV2(): BoardStateV2 {
  return {
    center: null,
    spinner: false,
    arms: {
      left: [],
      right: [],
      up: [],
      down: [],
    },
  };
}

/** Returns the lateral arms currently locked from play on the board. */
export function getLockedArms(board: BoardStateV2, spinnerConfig: RuleSet['spinner']): Arm[] {
  if (
    canUseLateralArms(board, spinnerConfig) &&
    spinnerConfig.sideArmsUnlock === 'after-both-main-arms-played' &&
    (board.arms.left.length === 0 || board.arms.right.length === 0)
  ) {
    return ['up', 'down'];
  }
  return [];
}

/** Returns the currently exposed pip value at the tip of `arm`, or `null` if unavailable. */
export function getArmExposedPip(board: BoardStateV2, arm: Arm): number | null {
  if (!board.center) {
    return null;
  }

  const armPieces = board.arms[arm];
  const last = armPieces[armPieces.length - 1];
  if (last) {
    return armOuterPip(last);
  }

  if (isLateralArm(arm) && !board.spinner) {
    return null;
  }

  return centerExposedPip(board.center, arm);
}

/**
 * Purely places `pieceId` onto `arm` of a v2 multi-arm board, validating arm
 * availability, lock state, and pip match, and returning a new `BoardStateV2`.
 */
export function placeOnBoardV2(
  board: BoardStateV2,
  pieceId: PieceId,
  arm: Arm,
  spinnerConfig: RuleSet['spinner'],
  context?: { isFirstRound?: boolean },
): PlaceOnBoardV2Result {
  if (!board.center) {
    if (isLateralArm(arm)) {
      return {
        error: {
          code: 'ILLEGAL_ARM',
          message: `Cannot place opening piece on lateral arm '${arm}'.`,
        },
      };
    }

    const spinner = shouldTriggerSpinner(pieceId, spinnerConfig, context?.isFirstRound ?? true);
    return {
      board: {
        center: { pieceId, flipped: false },
        spinner,
        arms: {
          left: [],
          right: [],
          up: [],
          down: [],
        },
      },
    };
  }

  if (isLateralArm(arm)) {
    if (!canUseLateralArms(board, spinnerConfig)) {
      return {
        error: {
          code: 'ILLEGAL_ARM',
          message: `Lateral arm '${arm}' is not available on this board.`,
        },
      };
    }
    if (getLockedArms(board, spinnerConfig).includes(arm)) {
      return {
        error: {
          code: 'ARM_LOCKED',
          message: `Lateral arm '${arm}' is locked until both main arms are played.`,
        },
      };
    }
  }

  const exposedPip = getArmExposedPip(board, arm);
  if (exposedPip === null) {
    return {
      error: {
        code: 'ILLEGAL_ARM',
        message: `Arm '${arm}' has no exposed pip.`,
      },
    };
  }

  const [a, b] = parsePiece(pieceId);
  if (a !== exposedPip && b !== exposedPip) {
    return {
      error: {
        code: 'ILLEGAL_MOVE',
        message: `Piece ${pieceId} does not match exposed pip ${exposedPip} on arm '${arm}'.`,
      },
    };
  }

  const placed: Placed = {
    pieceId,
    flipped: a !== exposedPip,
  };

  return {
    board: {
      center: { ...board.center },
      spinner: board.spinner,
      arms: {
        left: arm === 'left' ? [...board.arms.left, placed] : [...board.arms.left],
        right: arm === 'right' ? [...board.arms.right, placed] : [...board.arms.right],
        up: arm === 'up' ? [...board.arms.up, placed] : [...board.arms.up],
        down: arm === 'down' ? [...board.arms.down, placed] : [...board.arms.down],
      },
    },
  };
}

/** Returns the scoring-relevant open ends of a v2 board. */
export function getOpenEnds(
  board: BoardStateV2,
  spinnerConfig: RuleSet['spinner'],
): BoardOpenEnd[] {
  if (!board.center) {
    return [];
  }

  const allArmsEmpty = ALL_ARMS.every((arm) => board.arms[arm].length === 0);
  if (allArmsEmpty) {
    if (isDouble(board.center.pieceId)) {
      const value = getArmExposedPip(board, 'left');
      return value === null ? [] : [{ arm: 'left', value, double: true }];
    }
    const leftVal = getArmExposedPip(board, 'left');
    const rightVal = getArmExposedPip(board, 'right');
    if (leftVal === null || rightVal === null) {
      return [];
    }
    return [
      { arm: 'left', value: leftVal, double: false },
      { arm: 'right', value: rightVal, double: false },
    ];
  }

  const centerDouble = isDouble(board.center.pieceId);
  const ends: BoardOpenEnd[] = [];

  for (const arm of MAIN_ARMS) {
    const armPieces = board.arms[arm];
    const last = armPieces[armPieces.length - 1];
    const value = getArmExposedPip(board, arm);
    if (value === null) {
      continue;
    }
    ends.push({
      arm,
      value,
      double: last ? isDouble(last.pieceId) : centerDouble,
    });
  }

  for (const arm of LATERAL_ARMS) {
    const armPieces = board.arms[arm];
    const last = armPieces[armPieces.length - 1];
    if (!last && !spinnerConfig.emptySideArmsCount) {
      continue;
    }
    const value = getArmExposedPip(board, arm);
    if (value === null) {
      continue;
    }
    ends.push({
      arm,
      value,
      double: last ? isDouble(last.pieceId) : centerDouble,
    });
  }

  return ends;
}

/** Sums the open ends (counting doubles twice when `doubleTipCountsBoth` is true), or `null` if empty. */
export function getEndsSum(
  openEnds: readonly BoardOpenEnd[],
  doubleTipCountsBoth = true,
): number | null {
  if (openEnds.length === 0) {
    return null;
  }
  let sum = 0;
  for (const end of openEnds) {
    sum += end.double && doubleTipCountsBoth ? end.value * 2 : end.value;
  }
  return sum;
}

/** Lists all legal `(pieceId, arms[])` plays for `hand` against `board` (only pieces with >= 1 legal arm). */
export function legalPlaysV2(
  board: BoardStateV2,
  hand: readonly PieceId[],
  spinnerConfig: RuleSet['spinner'],
  _context?: { isFirstRound?: boolean },
): LegalPlayV2[] {
  if (!board.center) {
    return hand.map((pieceId) => ({ pieceId, arms: ['left'] }));
  }

  const locked = new Set(getLockedArms(board, spinnerConfig));
  const lateralAllowed = canUseLateralArms(board, spinnerConfig);
  const candidateArms = ALL_ARMS.filter(
    (arm) => (!isLateralArm(arm) || lateralAllowed) && !locked.has(arm),
  );

  const armPips = candidateArms
    .map((arm) => ({ arm, pip: getArmExposedPip(board, arm) }))
    .filter((entry): entry is { arm: Arm; pip: number } => entry.pip !== null);

  const plays: LegalPlayV2[] = [];
  for (const pieceId of hand) {
    const [a, b] = parsePiece(pieceId);
    const arms: Arm[] = [];
    for (const { arm, pip } of armPips) {
      if (a === pip || b === pip) {
        arms.push(arm);
      }
    }
    if (arms.length > 0) {
      plays.push({ pieceId, arms });
    }
  }

  return plays;
}

/** Projects a `BoardStateV2` into the client-facing `BoardView`. */
export function toBoardView(
  board: BoardStateV2,
  spinnerConfig: RuleSet['spinner'],
  doubleTipCountsBoth = true,
): BoardView {
  const openEnds = getOpenEnds(board, spinnerConfig);
  return {
    center: board.center ? { ...board.center } : null,
    spinner: board.spinner,
    arms: {
      left: board.arms.left.map((p) => ({ ...p })),
      right: board.arms.right.map((p) => ({ ...p })),
      up: board.arms.up.map((p) => ({ ...p })),
      down: board.arms.down.map((p) => ({ ...p })),
    },
    openEnds,
    endsSum: getEndsSum(openEnds, doubleTipCountsBoth),
    lockedArms: getLockedArms(board, spinnerConfig),
  };
}
