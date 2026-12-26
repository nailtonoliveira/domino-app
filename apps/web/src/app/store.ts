import type { GameEvent, PlayerView, RoomCode, RoomStatus, Seat, ServerMessage } from '@domino/protocol';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { getErrorMessage } from '../i18n/pt-BR';
import type { ConnectionState, RoomSnapshot } from '../net/types';

export type AppScreen = 'home' | 'modes' | 'lobby' | 'game';

export interface SessionInfo {
  roomCode: RoomCode;
  playerToken: string;
  seat: Seat;
  nickname: string;
}

export interface ChatItem {
  id: string;
  seat: Seat;
  nickname: string;
  text: string;
  ts: number;
}

export interface ChatState {
  messages: ChatItem[];
  unreadCount: number;
  isOpen: boolean;
}

export interface PresenceState {
  connected: boolean;
  graceEndsAt?: number;
}

export interface AppStateData {
  screen: AppScreen;
  selectedModeId: string | null;
  connection: ConnectionState;
  session: SessionInfo | null;
  room: RoomSnapshot | null;
  game: PlayerView | null;
  lastSeq: number;
  lastEventSeq: number;
  lastEvents: GameEvent[];
  roundScoredTotals: Record<number, number>;
  chat: ChatState;
  presence: Partial<Record<Seat, PresenceState>>;
  errorBanner: string | null;
}

export interface AppActions {
  setScreen: (screen: AppScreen) => void;
  setSelectedModeId: (modeId: string | null) => void;
  setConnection: (connection: ConnectionState) => void;
  setSession: (session: SessionInfo | null) => void;
  setRoom: (room: RoomSnapshot | null) => void;
  setGame: (game: PlayerView | null) => void;
  setEvents: (seq: number, events: GameEvent[]) => void;
  addChatMessage: (message: ChatItem) => void;
  setChatOpen: (isOpen: boolean) => void;
  setPresence: (seat: Seat, presence: PresenceState) => void;
  setErrorBanner: (errorBanner: string | null) => void;
  applyServerMessage: (msg: ServerMessage) => void;
  resetSession: () => void;
}

export type AppState = AppStateData & AppActions;

export const SESSION_STORAGE_KEY = 'domino.session.v1';
const MAX_CHAT_MESSAGES = 200;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isValidSeat(value: unknown): value is Seat {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export function loadSessionFromStorage(storage: StorageLike | null): SessionInfo | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.roomCode === 'string' &&
      record.roomCode.length > 0 &&
      typeof record.playerToken === 'string' &&
      record.playerToken.length > 0 &&
      isValidSeat(record.seat) &&
      typeof record.nickname === 'string' &&
      record.nickname.length > 0
    ) {
      return {
        roomCode: record.roomCode,
        playerToken: record.playerToken,
        seat: record.seat,
        nickname: record.nickname,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveSessionToStorage(storage: StorageLike | null, session: SessionInfo | null): void {
  if (!storage) return;
  try {
    if (session) {
      storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      storage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore quota/private-mode storage failures.
  }
}

export function screenForRoomStatus(status: RoomStatus): AppScreen {
  return status === 'lobby' ? 'lobby' : 'game';
}

function createInitialData(session: SessionInfo | null): AppStateData {
  return {
    screen: 'home',
    selectedModeId: null,
    connection: 'disconnected',
    session,
    room: null,
    game: null,
    lastSeq: -1,
    lastEventSeq: -1,
    lastEvents: [],
    roundScoredTotals: {},
    chat: {
      messages: [],
      unreadCount: 0,
      isOpen: false,
    },
    presence: {},
    errorBanner: null,
  };
}

function accumulateRoundScoredTotals(
  current: Record<number, number>,
  events: readonly GameEvent[],
): Record<number, number> {
  const startsNewRound = events.some((ev) => ev.type === 'round-started');
  const next: Record<number, number> = startsNewRound ? {} : { ...current };
  for (const ev of events) {
    if (ev.type === 'scored' && ev.points > 0) {
      const sideKey = ev.team !== null ? ev.team : ev.seat;
      next[sideKey] = (next[sideKey] ?? 0) + ev.points;
    }
  }
  return next;
}

/**
 * Creates a standalone Zustand vanilla store instance.
 * Exported as a factory so tests can run isolated without leaking `localStorage` or state.
 */
export function createAppStore(storage: StorageLike | null = getDefaultStorage()): StoreApi<AppState> {
  const initialSession = loadSessionFromStorage(storage);

  return createStore<AppState>((set, get) => ({
    ...createInitialData(initialSession),

    setScreen: (screen) => set({ screen }),

    setSelectedModeId: (selectedModeId) => set({ selectedModeId }),

    setConnection: (connection) => set({ connection }),

    setSession: (session) => {
      saveSessionToStorage(storage, session);
      set({ session });
    },

    setRoom: (room) => {
      if (!room) {
        set({ room: null });
        return;
      }
      set((state) => {
        const nextPresence: Partial<Record<Seat, PresenceState>> = {};
        for (const player of room.players) {
          const prev = state.presence[player.seat];
          nextPresence[player.seat] = {
            connected: player.connected,
            ...(!player.connected && prev?.graceEndsAt !== undefined
              ? { graceEndsAt: prev.graceEndsAt }
              : {}),
          };
        }
        return {
          room,
          presence: nextPresence,
        };
      });
    },

    setGame: (game) => {
      if (game === null) {
        set({
          game: null,
          lastSeq: -1,
          lastEventSeq: -1,
          lastEvents: [],
          roundScoredTotals: {},
        });
        return;
      }
      const prev = get();
      if (game.seq <= prev.lastSeq) {
        return;
      }
      const roundChanged = prev.game !== null && prev.game.round !== game.round;
      set({
        game,
        lastSeq: game.seq,
        ...(roundChanged ? { roundScoredTotals: {} } : {}),
      });
    },

    setEvents: (seq, events) => {
      const prev = get();
      if (seq <= prev.lastEventSeq) {
        return;
      }
      set({
        lastEventSeq: seq,
        lastEvents: events,
        roundScoredTotals: accumulateRoundScoredTotals(prev.roundScoredTotals, events),
      });
    },

    addChatMessage: (message) =>
      set((state) => {
        const combined = [...state.chat.messages, message];
        const messages =
          combined.length > MAX_CHAT_MESSAGES
            ? combined.slice(combined.length - MAX_CHAT_MESSAGES)
            : combined;
        return {
          chat: {
            ...state.chat,
            messages,
            unreadCount: state.chat.isOpen ? 0 : state.chat.unreadCount + 1,
          },
        };
      }),

    setChatOpen: (isOpen) =>
      set((state) => ({
        chat: {
          ...state.chat,
          isOpen,
          unreadCount: isOpen ? 0 : state.chat.unreadCount,
        },
      })),

    setPresence: (seat, presence) =>
      set((state) => ({
        presence: {
          ...state.presence,
          [seat]: presence,
        },
        room: state.room
          ? {
              ...state.room,
              players: state.room.players.map((p) =>
                p.seat === seat ? { ...p, connected: presence.connected } : p,
              ),
            }
          : null,
      })),

    setErrorBanner: (errorBanner) => set({ errorBanner }),

    applyServerMessage: (msg) => {
      const state = get();
      switch (msg.t) {
        case 'welcome': {
          if (state.session) {
            const updatedSession: SessionInfo = {
              ...state.session,
              seat: msg.you.seat,
              nickname: msg.you.nickname,
            };
            saveSessionToStorage(storage, updatedSession);
            set({ session: updatedSession, errorBanner: null });
          } else {
            set({ errorBanner: null });
          }
          break;
        }
        case 'room': {
          const snapshot: RoomSnapshot = {
            code: msg.code,
            status: msg.status,
            hostSeat: msg.hostSeat,
            config: msg.config,
            optionsSchema: msg.optionsSchema,
            rulesSummary: msg.rulesSummary,
            players: msg.players,
            maxPlayers: msg.maxPlayers,
          };
          state.setRoom(snapshot);
          const nextScreen = screenForRoomStatus(msg.status);
          if (msg.status === 'lobby') {
            set({
              screen: nextScreen,
              game: null,
              lastSeq: -1,
              lastEventSeq: -1,
              lastEvents: [],
              roundScoredTotals: {},
            });
          } else {
            set({ screen: nextScreen });
          }
          break;
        }
        case 'game': {
          if (msg.seq <= state.lastSeq) {
            return;
          }
          const view: PlayerView = {
            seq: msg.seq,
            phase: msg.phase,
            round: msg.round,
            mySeat: msg.mySeat,
            turnSeat: msg.turnSeat,
            myHand: msg.myHand,
            board: msg.board,
            handCounts: msg.handCounts,
            boneyardCount: msg.boneyardCount,
            scores: msg.scores,
            targetPoints: msg.targetPoints,
            ...(msg.lastResult !== undefined ? { lastResult: msg.lastResult } : {}),
            ...(msg.finalHands !== undefined ? { finalHands: msg.finalHands } : {}),
            aids: msg.aids,
            canDraw: msg.canDraw,
            canPass: msg.canPass,
          };
          const roundChanged = state.game !== null && state.game.round !== view.round;
          set({
            game: view,
            lastSeq: view.seq,
            screen: 'game',
            ...(roundChanged ? { roundScoredTotals: {} } : {}),
          });
          break;
        }
        case 'event': {
          state.setEvents(msg.seq, msg.events);
          break;
        }
        case 'chat': {
          state.addChatMessage({
            id: msg.id,
            seat: msg.seat,
            nickname: msg.nickname,
            text: msg.text,
            ts: msg.ts,
          });
          break;
        }
        case 'presence': {
          state.setPresence(msg.seat, {
            connected: msg.connected,
            ...(msg.graceEndsAt !== undefined ? { graceEndsAt: msg.graceEndsAt } : {}),
          });
          break;
        }
        case 'error': {
          set({ errorBanner: getErrorMessage(msg.code, msg.message) });
          break;
        }
        case 'pong': {
          break;
        }
      }
    },

    resetSession: () => {
      saveSessionToStorage(storage, null);
      set(createInitialData(null));
    },
  }));
}

/** Shared vanilla store singleton (usable directly by the 3D scene without Preact). */
export const appStore = createAppStore();

/**
 * Thin Preact hook subscribing to a slice of `appStore` (or a custom store in tests).
 */
export function useAppStore<T>(
  selector: (state: AppState) => T,
  store: StoreApi<AppState> = appStore,
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;

  const [slice, setSlice] = useState<T>(() => selector(store.getState()));

  useEffect(() => {
    setSlice((prev) => {
      const next = selectorRef.current(store.getState());
      return Object.is(prev, next) ? prev : next;
    });

    return store.subscribe((state) => {
      const next = selectorRef.current(state);
      setSlice((prev) => (Object.is(prev, next) ? prev : next));
    });
  }, [store]);

  return slice;
}
