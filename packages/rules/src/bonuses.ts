import { isDouble } from './pieces.js';
import type { BonusEvent, BonusKind, PieceId, RuleSet, Seat, TeamMode } from './types.js';

/** Pure, immutable pass-chain state tracked within a round. */
export type PassChainState = {
  lastPlaySeat: Seat | null;
  consecutivePasses: number;
  creditedSoFar: number;
};

/** Bonus award credited to a seat (and team, in pairs mode). */
export type BonusAward = {
  seat: Seat;
  team: number | null;
  kind: BonusKind;
  points: number;
};

/** Result of advancing the bonus/pass-chain state machine on a play or pass. */
export type BonusStepResult = {
  chain: PassChainState;
  events: BonusEvent[];
  awards: BonusAward[];
};

/** Returns a fresh pass-chain state for the start of a round or after a block. */
export function initialPassChainState(): PassChainState {
  return {
    lastPlaySeat: null,
    consecutivePasses: 0,
    creditedSoFar: 0,
  };
}

/** Returns the scoring side index: `seat % 2` in pairs mode, `seat` in individual mode. */
export function getSideIndex(seat: Seat, teamMode: TeamMode): number {
  return teamMode === 'pairs' ? seat % 2 : seat;
}

/** Returns the team index (`0` or `1`) in pairs mode, or `null` in individual mode. */
export function getTeamIndex(seat: Seat, teamMode: TeamMode): number | null {
  return teamMode === 'pairs' ? seat % 2 : null;
}

function createBonusEntry(
  seat: Seat,
  teamMode: TeamMode,
  kind: BonusKind,
  points: number,
): { event: BonusEvent; award: BonusAward } {
  const team = getTeamIndex(seat, teamMode);
  return {
    event: { type: 'bonus', seat, team, kind, points },
    award: { seat, team, kind, points },
  };
}

function resolvePassChainDelta(
  seat: Seat,
  creditedSoFar: number,
  teamMode: TeamMode,
  bonuses: RuleSet['bonuses'],
  allOthersQualified: boolean,
): { creditedSoFar: number; events: BonusEvent[]; awards: BonusAward[] } {
  const events: BonusEvent[] = [];
  const awards: BonusAward[] = [];
  let credited = creditedSoFar;

  const pushAward = (kind: BonusKind, targetTotal: number) => {
    const delta = targetTotal - credited;
    if (delta > 0) {
      const entry = createBonusEntry(seat, teamMode, kind, delta);
      events.push(entry.event);
      awards.push(entry.award);
      credited += delta;
    }
  };

  const hasAllOthers =
    allOthersQualified && bonuses.allOthersPass.enabled && bonuses.allOthersPass.points > 0;
  const hasPassChain = bonuses.passChain.enabled && bonuses.passChain.points > 0;

  if (hasAllOthers) {
    if (bonuses.allOthersPass.stacking === 'add') {
      const passPoints = hasPassChain ? bonuses.passChain.points : 0;
      if (passPoints > 0) {
        pushAward('pass', passPoints);
      }
      pushAward('all-others-pass', passPoints + bonuses.allOthersPass.points);
    } else {
      pushAward('all-others-pass', bonuses.allOthersPass.points);
    }
  } else if (hasPassChain) {
    pushAward('pass', bonuses.passChain.points);
  }

  return { creditedSoFar: credited, events, awards };
}

/**
 * Advances pass-chain state when a player passes.
 *
 * When `blockedDetection === 'first-stuck-player'`, passes never occur and no bonus
 * is awarded. With `cancelOnBlock === true`, bonuses remain pending until the next
 * play; with `cancelOnBlock === false`, incremental deltas are credited immediately.
 */
export function resolvePassChainOnPass(
  chain: PassChainState,
  playerCount: number,
  teamMode: TeamMode,
  bonuses: RuleSet['bonuses'],
  blockedDetection: RuleSet['roundEnd']['blocked']['detection'],
): BonusStepResult {
  if (blockedDetection === 'first-stuck-player') {
    return {
      chain: { ...chain },
      events: [],
      awards: [],
    };
  }

  const k = chain.consecutivePasses + 1;

  if (chain.lastPlaySeat === null) {
    return {
      chain: {
        lastPlaySeat: null,
        consecutivePasses: k,
        creditedSoFar: chain.creditedSoFar,
      },
      events: [],
      awards: [],
    };
  }

  if (k > playerCount - 1) {
    return {
      chain: {
        lastPlaySeat: chain.lastPlaySeat,
        consecutivePasses: k,
        creditedSoFar: chain.creditedSoFar,
      },
      events: [],
      awards: [],
    };
  }

  const isAllOthers = k === playerCount - 1;
  const useAllOthers =
    isAllOthers && bonuses.allOthersPass.enabled && bonuses.allOthersPass.points > 0;
  const cancelOnBlock = useAllOthers
    ? bonuses.allOthersPass.cancelOnBlock
    : bonuses.passChain.cancelOnBlock;

  if (cancelOnBlock) {
    return {
      chain: {
        lastPlaySeat: chain.lastPlaySeat,
        consecutivePasses: k,
        creditedSoFar: chain.creditedSoFar,
      },
      events: [],
      awards: [],
    };
  }

  const { creditedSoFar, events, awards } = resolvePassChainDelta(
    chain.lastPlaySeat,
    chain.creditedSoFar,
    teamMode,
    bonuses,
    useAllOthers,
  );

  return {
    chain: {
      lastPlaySeat: chain.lastPlaySeat,
      consecutivePasses: k,
      creditedSoFar,
    },
    events,
    awards,
  };
}

/**
 * Resolves any pending pass-chain bonus for the previous player and any `winWithDouble`
 * bonus for the current play, then resets the chain with `playingSeat` as the new
 * `lastPlaySeat`.
 */
export function resolveBonusesOnPlay(
  chain: PassChainState,
  playingSeat: Seat,
  pieceId: PieceId,
  isDominoWin: boolean,
  playerCount: number,
  teamMode: TeamMode,
  bonuses: RuleSet['bonuses'],
  blockedDetection: RuleSet['roundEnd']['blocked']['detection'],
): BonusStepResult {
  const events: BonusEvent[] = [];
  const awards: BonusAward[] = [];

  // Step A: settle any pending pass-chain bonus for the previous active player.
  if (
    blockedDetection !== 'first-stuck-player' &&
    chain.lastPlaySeat !== null &&
    chain.consecutivePasses > 0
  ) {
    const k = chain.consecutivePasses;
    const allOthersQualified = k >= playerCount - 1 && playingSeat === chain.lastPlaySeat;
    const pending = resolvePassChainDelta(
      chain.lastPlaySeat,
      chain.creditedSoFar,
      teamMode,
      bonuses,
      allOthersQualified,
    );
    events.push(...pending.events);
    awards.push(...pending.awards);
  }

  // Step B: win-with-double bonus if this play empties the player's hand with a double.
  if (
    isDominoWin &&
    isDouble(pieceId) &&
    bonuses.winWithDouble.enabled &&
    bonuses.winWithDouble.points > 0
  ) {
    const entry = createBonusEntry(
      playingSeat,
      teamMode,
      'win-with-double',
      bonuses.winWithDouble.points,
    );
    events.push(entry.event);
    awards.push(entry.award);
  }

  return {
    chain: {
      lastPlaySeat: playingSeat,
      consecutivePasses: 0,
      creditedSoFar: 0,
    },
    events,
    awards,
  };
}

/**
 * Discards any pending pass-chain bonus when the round ends in a block and returns
 * a fresh pass-chain state.
 */
export function resolvePassChainOnBlock(_chain: PassChainState): PassChainState {
  return initialPassChainState();
}

/**
 * Immutably accumulates bonus awards into a per-side totals map (`seat` in individual
 * mode, `seat % 2` in pairs mode).
 */
export function accumulateBonusTotals(
  totals: Record<number, number>,
  awards: BonusAward[],
  teamMode: TeamMode,
): Record<number, number> {
  const next: Record<number, number> = { ...totals };
  for (const award of awards) {
    const side = getSideIndex(award.seat, teamMode);
    next[side] = (next[side] ?? 0) + award.points;
  }
  return next;
}
