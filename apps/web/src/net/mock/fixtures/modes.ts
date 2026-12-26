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

export function buildMockRulesSummary(
  mode: ModeDetail,
  options: Record<string, unknown>,
): string[] {
  const summary: string[] = ['A primeira rodada abre com o maior carro da mesa.'];

  if (mode.id === 'cinco-pontos-familia') {
    summary.push('Soma das pontas múltipla de 5 marca pontos imediatamente.');
    summary.push(
      options.bucho === false
        ? 'Bucho desligado: apenas 2 braços (esquerda e direita) ficam abertos.'
        : 'Bucho ligado: o primeiro carro abre até 4 braços.',
    );
    summary.push(
      options.bonusPass === false
        ? 'Sem bônus de passe ou batida com carro.'
        : 'Passe vale +20 pts; todos passarem vale +50 pts; bater com carro vale +20 pts.',
    );
  } else if (mode.id === 'cinco-pontos-mvp') {
    summary.push('Apenas 2 braços (esquerda e direita) ficam abertos.');
    summary.push('Soma das pontas múltipla de 5 marca pontos imediatamente.');
  } else {
    summary.splice(0, summary.length, ...mode.rulesSummary);
  }

  if (typeof options.drawEnabled === 'boolean') {
    summary.push(
      options.drawEnabled
        ? 'Compra de pedras ligada (5 pedras iniciais na mão).'
        : 'Compra de pedras desligada (7 pedras iniciais na mão).',
    );
  }

  if (typeof options.targetPoints === 'number' && Number.isFinite(options.targetPoints)) {
    summary.push(`Meta da partida: ${options.targetPoints} pontos.`);
  }

  return summary;
}

function validateMockOptionValue(option: RoomOptionPublic, value: unknown): boolean {
  if (option.type === 'boolean') {
    return typeof value === 'boolean';
  }
  if (option.type === 'enum') {
    return typeof value === 'string' && option.choices.some((choice) => choice.value === value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return false;
  }
  if (option.min !== undefined && value < option.min) {
    return false;
  }
  if (option.max !== undefined && value > option.max) {
    return false;
  }
  return true;
}

export function createMockConfig(overrides?: MockConfigOverrides): RoomConfigSnapshot {
  const mode = resolveMockMode(overrides?.modeId);
  const teamMode =
    overrides?.teamMode && mode.players.teamModes.includes(overrides.teamMode)
      ? overrides.teamMode
      : mode.players.teamModes[0] ?? 'individual';
  return {
    modeId: mode.id,
    modeName: overrides?.modeName ?? mode.name,
    modeVersion: overrides?.modeVersion ?? mode.version,
    options: {
      ...getDefaultOptionsForMode(mode),
      ...overrides?.options,
    },
    teamMode,
    aids: {
      ...DEFAULT_AIDS_CONFIG,
      ...overrides?.aids,
    },
  };
}

export function applyMockSetConfig(
  current: RoomSnapshot,
  patch: SetRoomConfigPayload,
): {
  snapshot: RoomSnapshot;
  error?: { code: 'MODE_NOT_FOUND' | 'INVALID_OPTIONS'; message: string };
} {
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

  if (patch.options) {
    const schemaByKey = new Map(mode.options.map((opt) => [opt.key, opt]));
    for (const [key, value] of Object.entries(patch.options)) {
      const schema = schemaByKey.get(key);
      if (!schema || !validateMockOptionValue(schema, value)) {
        return {
          snapshot: current,
          error: { code: 'INVALID_OPTIONS', message: `Invalid option "${key}"` },
        };
      }
    }
  }

  const nextOptions = {
    ...baseOptions,
    ...patch.options,
  };

  const requestedTeamMode = patch.teamMode ?? current.config.teamMode;
  if (patch.teamMode && !mode.players.teamModes.includes(patch.teamMode)) {
    return {
      snapshot: current,
      error: {
        code: 'INVALID_OPTIONS',
        message: `Team mode "${patch.teamMode}" is not supported by mode "${mode.id}"`,
      },
    };
  }
  const nextTeamMode = mode.players.teamModes.includes(requestedTeamMode)
    ? requestedTeamMode
    : mode.players.teamModes[0] ?? 'individual';

  const nextConfig: RoomConfigSnapshot = {
    modeId: mode.id,
    modeName: mode.name,
    modeVersion: mode.version,
    options: nextOptions,
    teamMode: nextTeamMode,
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
      rulesSummary: buildMockRulesSummary(mode, nextConfig.options),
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
    rulesSummary: overrides?.rulesSummary ?? buildMockRulesSummary(mode, config.options),
    players,
    maxPlayers: 4,
  };
}
