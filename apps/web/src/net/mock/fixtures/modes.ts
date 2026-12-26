import type {
  AidsConfig,
  ModeDetail,
  RoomCode,
  RoomConfigSnapshot,
  RoomOptionPublic,
  RoomPlayer,
  SetRoomConfigPayload,
} from '@domino/protocol';
import type { RoomSnapshot } from '../../types';

export const MOCK_ROOM_CODE: RoomCode = 'MOCK42';
export const MOCK_HOST_TOKEN = 'mock-token-seat-0';

export const DEFAULT_AIDS_CONFIG: AidsConfig = {
  highlightPlayable: true,
  turnAlert: true,
  showEnds: true,
  showBoneyardCount: true,
  showHandCounts: true,
  scoringHint: false,
  remainingCount: false,
  suggestBestMove: false,
};

export const MOCK_PLAYERS: RoomPlayer[] = [
  { seat: 0, nickname: 'Você', connected: true, team: null },
  { seat: 1, nickname: 'Ana', connected: true, team: null },
  { seat: 2, nickname: 'Bruno', connected: true, team: null },
  { seat: 3, nickname: 'Carla', connected: true, team: null },
];

const FAMILIA_OPTIONS_SCHEMA: RoomOptionPublic[] = [
  {
    key: 'targetPoints',
    label: 'Meta de pontos',
    help: 'Pontuação alvo para vencer a partida.',
    type: 'number',
    default: 100,
    min: 50,
    max: 200,
    step: 50,
  },
  {
    key: 'drawEnabled',
    label: 'Compra de pedras',
    help: 'Permite comprar do monte quando não há jogada.',
    type: 'boolean',
    default: false,
  },
  {
    key: 'bucho',
    label: 'Bucho (4 braços no primeiro carro)',
    help: 'Abre até 4 braços no primeiro carro jogado.',
    type: 'boolean',
    default: true,
  },
  {
    key: 'bonusPass',
    label: 'Bônus de passe e carro',
    help: 'Concede +20 no passe, +50 quando todos passam e +20 ao bater com carro.',
    type: 'boolean',
    default: true,
  },
];

const MVP_OPTIONS_SCHEMA: RoomOptionPublic[] = [
  {
    key: 'targetPoints',
    label: 'Meta de pontos',
    help: 'Pontuação alvo para vencer a partida.',
    type: 'number',
    default: 100,
    min: 50,
    max: 200,
    step: 50,
  },
  {
    key: 'drawEnabled',
    label: 'Compra de pedras',
    help: 'Permite comprar do monte quando não há jogada.',
    type: 'boolean',
    default: false,
  },
];

export const MOCK_MODES: readonly ModeDetail[] = [
  {
    id: 'cinco-pontos-familia',
    name: 'Cinco Pontos da Família',
    description: 'Modo tradicional com bucho (4 braços) e bônus de passe e batida.',
    version: 1,
    players: {
      min: 2,
      max: 4,
      teamModes: ['individual', 'pairs'],
    },
    highlights: [
      'Bucho com 4 braços',
      'Passe +20 pts',
      'Todos passam +50 pts',
      'Bater com carro +20 pts',
    ],
    options: FAMILIA_OPTIONS_SCHEMA,
    rulesSummary: [
      'A primeira rodada abre com o maior carro da mesa.',
      'Soma das pontas múltipla de 5 marca pontos imediatamente.',
      'O primeiro carro (bucho) permite jogar nos 4 braços.',
      'Passe vale +20 pts; todos passarem vale +50 pts; bater com carro vale +20 pts.',
    ],
  },
  {
    id: 'cinco-pontos-mvp',
    name: 'Cinco Pontos (Clássico)',
    description: 'Regras clássicas com 2 pontas abertas e pontuação em múltiplos de 5.',
    version: 1,
    players: {
      min: 2,
      max: 4,
      teamModes: ['individual', 'pairs'],
    },
    highlights: [
      '2 braços clássicos',
      'Múltiplos de 5',
      'Compra opcional',
    ],
    options: MVP_OPTIONS_SCHEMA,
    rulesSummary: [
      'A primeira rodada abre com o maior carro da mesa.',
      'Apenas 2 braços (esquerda e direita) ficam abertos.',
      'Soma das pontas múltipla de 5 marca pontos imediatamente.',
    ],
  },
];

export const DEFAULT_MOCK_MODE_ID = 'cinco-pontos-familia';

export const MOCK_MODE_BY_ID: Readonly<Record<string, ModeDetail>> = Object.fromEntries(
  MOCK_MODES.map((mode) => [mode.id, mode]),
);

export function getDefaultOptionsForMode(mode: ModeDetail): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const opt of mode.options) {
    defaults[opt.key] = opt.default;
  }
  return defaults;
}

export function resolveMockMode(modeId?: string): ModeDetail {
  if (modeId && MOCK_MODE_BY_ID[modeId]) {
    return MOCK_MODE_BY_ID[modeId]!;
  }
  return MOCK_MODES[0]!;
}

export interface MockConfigOverrides {
  modeId?: string;
  modeName?: string;
  modeVersion?: number;
  options?: Record<string, unknown>;
  teamMode?: RoomConfigSnapshot['teamMode'];
  aids?: Partial<AidsConfig>;
}

export function createMockConfig(overrides?: MockConfigOverrides): RoomConfigSnapshot {
  const mode = resolveMockMode(overrides?.modeId);
  return {
    modeId: mode.id,
    modeName: overrides?.modeName ?? mode.name,
    modeVersion: overrides?.modeVersion ?? mode.version,
    options: {
      ...getDefaultOptionsForMode(mode),
      ...overrides?.options,
    },
    teamMode: overrides?.teamMode ?? 'individual',
    aids: {
      ...DEFAULT_AIDS_CONFIG,
      ...overrides?.aids,
    },
  };
}

export function applyMockSetConfig(
  current: RoomSnapshot,
  patch: SetRoomConfigPayload,
): { snapshot: RoomSnapshot; error?: { code: 'MODE_NOT_FOUND'; message: string } } {
  const nextModeId = patch.modeId ?? current.config.modeId;
  const mode = MOCK_MODE_BY_ID[nextModeId];
  if (!mode) {
    return {
      snapshot: current,
      error: { code: 'MODE_NOT_FOUND', message: `Unknown mode: ${nextModeId}` },
    };
  }

  const modeChanged = patch.modeId !== undefined && patch.modeId !== current.config.modeId;
  const baseOptions = modeChanged ? getDefaultOptionsForMode(mode) : current.config.options;

  const nextConfig: RoomConfigSnapshot = {
    modeId: mode.id,
    modeName: mode.name,
    modeVersion: mode.version,
    options: {
      ...baseOptions,
      ...patch.options,
    },
    teamMode: patch.teamMode ?? current.config.teamMode,
    aids: {
      ...current.config.aids,
      ...patch.aids,
    },
  };

  const players = current.players.map((player) => ({
    ...player,
    team: nextConfig.teamMode === 'pairs' ? player.seat % 2 : null,
  }));

  return {
    snapshot: {
      ...current,
      config: nextConfig,
      optionsSchema: mode.options.map((opt) => ({ ...opt })),
      rulesSummary: [...mode.rulesSummary],
      players,
    },
  };
}

export function createLobbyRoomFixture(
  overrides?: Omit<Partial<RoomSnapshot>, 'config'> & { config?: MockConfigOverrides },
): RoomSnapshot {
  const mode = resolveMockMode(overrides?.config?.modeId);
  const config = createMockConfig(overrides?.config);
  const players =
    overrides?.players ??
    MOCK_PLAYERS.map((p) => ({
      ...p,
      team: config.teamMode === 'pairs' ? p.seat % 2 : null,
    }));

  return {
    code: overrides?.code ?? MOCK_ROOM_CODE,
    status: overrides?.status ?? 'lobby',
    hostSeat: overrides?.hostSeat ?? 0,
    config,
    optionsSchema: overrides?.optionsSchema ?? mode.options.map((opt) => ({ ...opt })),
    rulesSummary: overrides?.rulesSummary ?? [...mode.rulesSummary],
    players,
    maxPlayers: 4,
  };
}
