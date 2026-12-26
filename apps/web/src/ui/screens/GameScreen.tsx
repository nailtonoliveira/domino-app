import '../../styles/game.css';
import {
  PROTOCOL_VERSION,
  type Arm,
  type GameEvent,
  type PieceId,
  type PlayerView,
  type Seat,
} from '@domino/protocol';
import type { JSX } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { type AppState, appStore, useAppStore } from '../../app/store';
import { PT_BR } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';
import type { RoomSnapshot } from '../../net/types';
import type { QualityLevel, QualityMode } from '../../scene/quality';
import { useWakeLock } from '../hooks/useWakeLock';
import { type BonusToastItem, GameHud } from '../hud/GameHud';
import { formatBonusToastText } from '../hud/gameHelpers';
import { HandTray } from '../hud/HandTray';
import { GameEndModal } from './GameEndModal';
import { RoundEndModal } from './RoundEndModal';

const BONUS_TOAST_DURATION_MS = 2800;
const MAX_VISIBLE_BONUS_TOASTS = 6;

interface GameSceneHandle {
  updateView(view: PlayerView, selectedPiece: PieceId | null): void;
  handleEvents(events: readonly GameEvent[]): void;
  setQualityMode(mode: QualityMode): void;
  getQualityMode(): QualityMode;
  getQualityLevel(): QualityLevel;
  recenterCamera(): void;
  zoomBy(delta: number): void;
  dispose(): void;
}

export interface GameScreenProps {
  client: GameClient;
  store?: StoreApi<AppState>;
  showFps?: boolean;
}

function triggerVibrate(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore vibration errors in restricted browsers.
    }
  }
}

/**
 * C10 + C12 + C13 — Full-viewport 3D match screen integrating lazy WebGL `GameScene`,
 * HUD with server-gated aids, interactive hand tray, RoundEnd/GameEnd overlays,
 * Wake Lock, and haptic turn/error feedback.
 */
export function GameScreen({
  client,
  store = appStore,
  showFps = false,
}: GameScreenProps): JSX.Element {
  const game = useAppStore((s) => s.game, store);
  const room = useAppStore((s) => s.room, store);
  const session = useAppStore((s) => s.session, store);
  const lastEvents = useAppStore((s) => s.lastEvents, store);
  const lastEventSeq = useAppStore((s) => s.lastEventSeq, store);
  const roundScoredTotals = useAppStore((s) => s.roundScoredTotals, store);
  const presence = useAppStore((s) => s.presence, store);
  const connection = useAppStore((s) => s.connection, store);
  const errorBanner = useAppStore((s) => s.errorBanner, store);

  const [selectedPiece, setSelectedPiece] = useState<PieceId | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [qualityMode, setQualityMode] = useState<QualityMode>('auto');
  const [qualityLevel, setQualityLevel] = useState<QualityLevel>('medium');
  const [bonusToasts, setBonusToasts] = useState<BonusToastItem[]>([]);

  const hasGame = game !== null;

  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<GameSceneHandle | null>(null);
  const selectedPieceRef = useRef<PieceId | null>(null);
  const clientRef = useRef(client);
  const roomRef = useRef<RoomSnapshot | null>(room);
  const prevTurnSeatRef = useRef<Seat | null | undefined>(undefined);
  const prevErrorRef = useRef<string | null>(null);
  const nextToastIdRef = useRef(0);
  const bonusTimersRef = useRef<Map<number, number>>(new Map());
  const processedEventsRef = useRef<readonly GameEvent[] | null>(null);

  selectedPieceRef.current = selectedPiece;
  clientRef.current = client;
  roomRef.current = room;

  useWakeLock(true);

  const handlePlayPiece = useCallback((pieceId: PieceId, arm: Arm): void => {
    clientRef.current.send({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId,
      arm,
    });
    setSelectedPiece(null);
  }, []);

  const handleDraw = useCallback((): void => {
    clientRef.current.send({
      v: PROTOCOL_VERSION,
      t: 'draw',
    });
  }, []);

  const handlePass = useCallback((): void => {
    clientRef.current.send({
      v: PROTOCOL_VERSION,
      t: 'pass',
    });
  }, []);

  const handleNextRound = useCallback((): void => {
    clientRef.current.send({
      v: PROTOCOL_VERSION,
      t: 'nextRound',
    });
  }, []);

  const handleRematch = useCallback((): void => {
    clientRef.current.send({
      v: PROTOCOL_VERSION,
      t: 'rematch',
    });
  }, []);

  const handleLeaveRoom = useCallback((): void => {
    clientRef.current.send({
      v: PROTOCOL_VERSION,
      t: 'leave',
    });
    clientRef.current.disconnect(false);
    store.getState().resetSession();
  }, [store]);

  const handleQualityChange = useCallback((mode: QualityMode): void => {
    setQualityMode(mode);
    sceneRef.current?.setQualityMode(mode);
    if (sceneRef.current) {
      setQualityLevel(sceneRef.current.getQualityLevel());
    }
  }, []);

  const handleRecenterCamera = useCallback((): void => {
    sceneRef.current?.recenterCamera();
  }, []);

  const handleZoomIn = useCallback((): void => {
    sceneRef.current?.zoomBy(-2.5);
  }, []);

  const handleZoomOut = useCallback((): void => {
    sceneRef.current?.zoomBy(2.5);
  }, []);

  // Lazy-load 3D GameScene once the canvas container is mounted (i.e. when `hasGame` becomes true).
  useEffect(() => {
    if (!hasGame) return;
    let disposed = false;
    const container = canvasContainerRef.current;
    if (!container) return;

    void (async () => {
      try {
        const mod = await import('../../scene/GameScene.js');
        if (disposed || !canvasContainerRef.current) return;
        const instance = new mod.GameScene(canvasContainerRef.current, {
          onSelectPiece: (pieceId) => setSelectedPiece(pieceId),
          onPlayPiece: (pieceId, arm) => {
            handlePlayPiece(pieceId, arm);
          },
          onFps: (nextFps) => setFps(nextFps),
          onContextLost: (lost) => setContextLost(lost),
          onQualityChange: (level) => setQualityLevel(level),
        });
        sceneRef.current = instance;
        setQualityMode(instance.getQualityMode());
        setQualityLevel(instance.getQualityLevel());
        const currentView = store.getState().game;
        if (currentView) {
          instance.updateView(currentView, selectedPieceRef.current);
        }
      } catch {
        // WebGL unavailable (e.g. jsdom tests): render 2D HUD, tray, and modals without 3D.
      }
    })();

    return () => {
      disposed = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [hasGame, handlePlayPiece, store]);

  // Clear stale piece selection when turn/hand/phase changes.
  useEffect(() => {
    if (!game || game.phase !== 'playing' || game.turnSeat !== game.mySeat) {
      setSelectedPiece(null);
      return;
    }
    if (selectedPiece && !game.myHand.includes(selectedPiece)) {
      setSelectedPiece(null);
    }
  }, [game, selectedPiece]);

  // Push snapshot & selection updates to 3D scene.
  useEffect(() => {
    if (game && sceneRef.current) {
      sceneRef.current.updateView(game, selectedPiece);
    }
  }, [game, selectedPiece]);

  // Push domain events to 3D scene animations.
  useEffect(() => {
    if (lastEvents.length > 0 && sceneRef.current) {
      sceneRef.current.handleEvents(lastEvents);
    }
  }, [lastEventSeq, lastEvents]);

  // Queue stacked floating bonus toasts without overwriting multiple events in the same play.
  useEffect(() => {
    if (lastEvents.length === 0 || processedEventsRef.current === lastEvents) {
      return;
    }
    processedEventsRef.current = lastEvents;

    const bonusEvents = lastEvents.filter(
      (ev): ev is Extract<GameEvent, { type: 'bonus' }> =>
        ev.type === 'bonus' && ev.points > 0,
    );
    if (bonusEvents.length === 0) {
      return;
    }

    const newToasts: BonusToastItem[] = bonusEvents.map((ev) => ({
      id: ++nextToastIdRef.current,
      kind: ev.kind,
      text: formatBonusToastText(ev, roomRef.current),
    }));

    setBonusToasts((prev) => [...prev, ...newToasts].slice(-MAX_VISIBLE_BONUS_TOASTS));

    for (const toast of newToasts) {
      const timerId = window.setTimeout(() => {
        bonusTimersRef.current.delete(toast.id);
        setBonusToasts((prev) => prev.filter((item) => item.id !== toast.id));
      }, BONUS_TOAST_DURATION_MS);
      bonusTimersRef.current.set(toast.id, timerId);
    }
  }, [lastEventSeq, lastEvents]);

  useEffect(() => {
    const timers = bonusTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  // Haptic alert when turn transitions to mySeat and turnAlert is enabled.
  useEffect(() => {
    if (!game || game.phase !== 'playing') {
      prevTurnSeatRef.current = game?.turnSeat;
      return;
    }
    const prevTurn = prevTurnSeatRef.current;
    prevTurnSeatRef.current = game.turnSeat;

    if (
      prevTurn !== game.turnSeat &&
      game.turnSeat === game.mySeat &&
      room?.config.aids.turnAlert
    ) {
      triggerVibrate(80);
    }
  }, [game, room?.config.aids.turnAlert]);

  // Double-buzz feedback on illegal move / server error banner.
  useEffect(() => {
    const prev = prevErrorRef.current;
    prevErrorRef.current = errorBanner;
    if (errorBanner && errorBanner !== prev) {
      triggerVibrate([40, 40, 40]);
    }
  }, [errorBanner]);

  if (!game) {
    return (
      <section
        class="game-screen game-screen--loading"
        aria-label={PT_BR.game.screenTitle}
      >
        <div class="app-card" style={{ textAlign: 'center' }}>
          <p>{PT_BR.common.loading}</p>
          <button
            type="button"
            class="app-btn touch-target"
            onClick={handleLeaveRoom}
          >
            {PT_BR.common.leave}
          </button>
        </div>
      </section>
    );
  }

  const mySeat = session?.seat ?? game.mySeat;
  const isHost = room !== null && room.hostSeat === mySeat;

  return (
    <div class="game-screen" aria-label={PT_BR.game.screenTitle}>
      <div
        ref={canvasContainerRef}
        class="game-canvas-layer touch-none"
        aria-hidden="true"
      />

      <GameHud
        game={game}
        room={room}
        presence={presence}
        connection={connection}
        showFps={showFps}
        fps={fps}
        contextLost={contextLost}
        qualityMode={qualityMode}
        qualityLevel={qualityLevel}
        onQualityChange={handleQualityChange}
        onRecenterCamera={handleRecenterCamera}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onLeaveRoom={handleLeaveRoom}
        bonusToasts={bonusToasts}
        client={client}
        store={store}
      />

      <HandTray
        game={game}
        lastEvents={lastEvents}
        selectedPiece={selectedPiece}
        onSelectPiece={setSelectedPiece}
        onPlayPiece={handlePlayPiece}
        onDraw={handleDraw}
        onPass={handlePass}
      />

      <RoundEndModal
        game={game}
        room={room}
        roundScoredTotals={roundScoredTotals}
        onNextRound={handleNextRound}
      />

      <GameEndModal
        game={game}
        room={room}
        lastEvents={lastEvents}
        isHost={isHost}
        onRematch={handleRematch}
        onLeaveRoom={handleLeaveRoom}
      />
    </div>
  );
}
