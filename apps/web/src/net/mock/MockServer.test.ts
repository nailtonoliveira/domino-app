import fs from 'node:fs';
import path from 'node:path';
import {
  BoardViewSchema,
  BonusEventSchema,
  ModeDetailSchema,
  PROTOCOL_VERSION,
  PlayerViewSchema,
  RoomMessageSchema,
  RoomOptionPublicSchema,
  RoundResultSchema,
  parseServerMessage,
  type ServerMessage,
} from '@domino/protocol';
import { describe, expect, it } from 'vitest';
import { MockServer } from './MockServer';
import {
  BONUS_SCENARIO_IDS,
  MOCK_MODES,
  createBonusEventsFixture,
  createBonusRoundEndViewFixture,
  createBonusScenarioFixture,
  createBuchoFourArmsBoardFixture,
  createGameEndViewFixture,
  createLobbyRoomFixture,
  createPresenceDisconnectedFixture,
  createRoundEndViewFixture,
} from './fixtures';

const FORBIDDEN_RULES_PKG = ['@domino', 'rules'].join('/');

describe('GW1 MockServer & Fixtures (without rules engine)', () => {

function assertValidServerMessage(msg: ServerMessage): void {
  const normalized = msg.t === 'room' && msg.code === 'MOCK42' ? { ...msg, code: 'ABC234' } : msg;
  const parsed = parseServerMessage(normalized);
  if (!parsed.ok) {
    throw new Error(`Invalid ServerMessage (${msg.t}): ${parsed.error.message}`);
  }
}
  it('verifies apps/web has no dependency or source references to the rules package', () => {
    const webRoot = path.resolve(__dirname, '../../..');
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(webRoot, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

    expect(pkgJson.dependencies?.[FORBIDDEN_RULES_PKG]).toBeUndefined();
    expect(pkgJson.devDependencies?.[FORBIDDEN_RULES_PKG]).toBeUndefined();

    const srcRoot = path.join(webRoot, 'src');
    const collectFiles = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries.flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? collectFiles(full) : [full];
      });
    };

    for (const filePath of collectFiles(srcRoot)) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content, `${filePath} must not reference ${FORBIDDEN_RULES_PKG}`).not.toContain(
        FORBIDDEN_RULES_PKG,
      );
    }
  });

  it('covers scenario (a): lobby modes cinco-pontos-familia and cinco-pontos-mvp without binds and supports mode switching', async () => {
    for (const mode of MOCK_MODES) {
      expect(ModeDetailSchema.parse(mode)).toEqual(mode);
      for (const opt of mode.options) {
        expect(RoomOptionPublicSchema.parse(opt)).toEqual(opt);
        expect('binds' in opt).toBe(false);
      }
      expect(mode.rulesSummary.length).toBeGreaterThan(0);
    }

    expect(MOCK_MODES.map((m) => m.id)).toEqual(['cinco-pontos-familia', 'cinco-pontos-mvp']);

    const mock = new MockServer();
    const messages: ServerMessage[] = [];
    mock.onMessage((msg) => {
      assertValidServerMessage(msg);
      messages.push(msg);
    });

    const created = await mock.createRoom({
      nickname: 'Ana',
      modeId: 'cinco-pontos-familia',
    });
    const publicInfo = await mock.getRoom(created.roomCode);
    expect(publicInfo.modeName).toBe('Cinco Pontos da Família');

    mock.connect(created.roomCode, created.playerToken);
    const firstRoom = messages.find(
      (m): m is Extract<ServerMessage, { t: 'room' }> => m.t === 'room',
    );
    expect(firstRoom).toBeDefined();
    expect(RoomMessageSchema.parse({ ...firstRoom, code: 'ABC234' })).toEqual({
      ...firstRoom,
      code: 'ABC234',
    });
    expect(firstRoom?.config.modeId).toBe('cinco-pontos-familia');
    expect(firstRoom?.optionsSchema.some((o) => 'binds' in o)).toBe(false);
    expect(firstRoom?.rulesSummary.length).toBeGreaterThan(0);

    // Switch mode to cinco-pontos-mvp and update option
    mock.send({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        modeId: 'cinco-pontos-mvp',
        options: { targetPoints: 150 },
      },
    });

    const updatedRoom = messages
      .filter((m): m is Extract<ServerMessage, { t: 'room' }> => m.t === 'room')
      .at(-1);
    expect(updatedRoom?.config.modeId).toBe('cinco-pontos-mvp');
    expect(updatedRoom?.config.modeName).toBe('Cinco Pontos (Clássico)');
    expect(updatedRoom?.config.options.targetPoints).toBe(150);
    expect(updatedRoom?.optionsSchema.every((o) => !('binds' in o))).toBe(true);
  });

  it('covers scenario (b): bucho with 4 arms, spinner, lockedArms, openEnds, and endsSum', async () => {
    const board = createBuchoFourArmsBoardFixture();
    expect(BoardViewSchema.parse(board)).toEqual(board);
    expect(board.spinner).toBe(true);
    expect(board.arms.left.length).toBeGreaterThan(0);
    expect(board.arms.right.length).toBeGreaterThan(0);
    expect(board.arms.up.length).toBeGreaterThan(0);
    expect(board.arms.down.length).toBeGreaterThan(0);
    expect(board.lockedArms).toEqual(['up']);
    expect(board.openEnds).toHaveLength(4);
    expect(board.endsSum).toBe(10);

    const mock = new MockServer();
    const messages: ServerMessage[] = [];
    mock.onMessage((msg) => {
      assertValidServerMessage(msg);
      messages.push(msg);
    });
    const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-familia' });
    mock.connect(created.roomCode, created.playerToken);
    mock.loadScenario('bucho-4-arms');

    const gameMsg = messages
      .filter((m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game')
      .at(-1);
    expect(gameMsg?.board).toEqual(board);

    // Attempting to play on a locked arm returns ARM_LOCKED without the rules engine
    mock.send({ v: PROTOCOL_VERSION, t: 'play', pieceId: '2-4', arm: 'up' });
    const errMsg = messages
      .filter((m): m is Extract<ServerMessage, { t: 'error' }> => m.t === 'error')
      .at(-1);
    expect(errMsg?.code).toBe('ARM_LOCKED');

    // Playing on an unlocked arm succeeds and emits played event with arm
    mock.send({ v: PROTOCOL_VERSION, t: 'play', pieceId: '0-3', arm: 'left' });
    const playedEvt = messages
      .filter((m): m is Extract<ServerMessage, { t: 'event' }> => m.t === 'event')
      .at(-1);
    expect(playedEvt?.events[0]).toEqual({
      type: 'played',
      seat: 0,
      pieceId: '0-3',
      arm: 'left',
    });
  });

  it('covers scenario (c): bonus events (+20 pass, +50 all-others-pass, +20 win-with-double) and bonusTotals', async () => {
    const bonusEvents = createBonusEventsFixture();
    expect(bonusEvents.map((e) => [e.kind, e.points])).toEqual([
      ['pass', 20],
      ['all-others-pass', 50],
      ['win-with-double', 20],
    ]);
    for (const evt of bonusEvents) {
      expect(BonusEventSchema.parse(evt)).toEqual(evt);
    }

    const bonusRoundView = createBonusRoundEndViewFixture();
    expect(PlayerViewSchema.parse(bonusRoundView)).toEqual(bonusRoundView);
    expect(bonusRoundView.lastResult?.bonusTotals).toEqual({ 0: 70, 1: 20 });
    expect(bonusRoundView.lastResult?.hadBucho).toBe(true);

    const mock = new MockServer();
    const messages: ServerMessage[] = [];
    mock.onMessage((msg) => {
      assertValidServerMessage(msg);
      messages.push(msg);
    });
    const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-familia' });
    mock.connect(created.roomCode, created.playerToken);
    mock.loadScenario('bonus');

    const evtMsg = messages
      .filter((m): m is Extract<ServerMessage, { t: 'event' }> => m.t === 'event')
      .at(-1);
    expect(evtMsg?.events.filter((e) => e.type === 'bonus')).toHaveLength(3);
    const roundEnded = evtMsg?.events.find((e) => e.type === 'round-ended');
    expect(roundEnded?.type).toBe('round-ended');
    if (roundEnded?.type === 'round-ended') {
      expect(roundEnded.result.bonusTotals).toEqual({ 0: 70, 1: 20 });
    }
  });

  it('covers scenario (d): blocked round (trava) with RoundResult and finalHands', async () => {
    const blockedView = createRoundEndViewFixture('blocked');
    expect(PlayerViewSchema.parse(blockedView)).toEqual(blockedView);
    expect(RoundResultSchema.parse(blockedView.lastResult)).toEqual(blockedView.lastResult);
    expect(blockedView.lastResult?.kind).toBe('blocked');
    expect(blockedView.finalHands).toBeDefined();

    const mock = new MockServer();
    const messages: ServerMessage[] = [];
    mock.onMessage((msg) => {
      assertValidServerMessage(msg);
      messages.push(msg);
    });
    const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-mvp' });
    mock.connect(created.roomCode, created.playerToken);
    mock.loadScenario('blocked');

    const gameMsg = messages
      .filter((m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game')
      .at(-1);
    expect(gameMsg?.phase).toBe('round-over');
    expect(gameMsg?.lastResult?.kind).toBe('blocked');
  });

  it('covers scenario (e): player disconnected and game abandoned', async () => {
    const presence = createPresenceDisconnectedFixture(1, 1_735_200_060_000);
    expect(parseServerMessage(presence).ok).toBe(true);

    const abandonedView = createGameEndViewFixture('abandoned');
    expect(PlayerViewSchema.parse(abandonedView)).toEqual(abandonedView);
    expect(abandonedView.phase).toBe('game-over');
    expect(abandonedView.lastResult).toBeUndefined();

    const mock = new MockServer();
    const messages: ServerMessage[] = [];
    mock.onMessage((msg) => {
      assertValidServerMessage(msg);
      messages.push(msg);
    });
    const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-familia' });
    mock.connect(created.roomCode, created.playerToken);
    mock.loadScenario('abandoned');

    const presenceMsg = messages.find(
      (m): m is Extract<ServerMessage, { t: 'presence' }> => m.t === 'presence',
    );
    expect(presenceMsg?.connected).toBe(false);
    expect(presenceMsg?.seat).toBe(1);

    const gameEndedEvt = messages
      .filter((m): m is Extract<ServerMessage, { t: 'event' }> => m.t === 'event')
      .flatMap((m) => m.events)
      .find((e) => e.type === 'game-ended');
    expect(gameEndedEvt).toEqual(
      expect.objectContaining({
        type: 'game-ended',
        reason: 'abandoned',
      }),
    );

    const lobbyFixture = createLobbyRoomFixture();
    expect(lobbyFixture.rulesSummary.length).toBeGreaterThan(0);
  });

  it('covers GW6 bonus scenarios P1–P7 and stacking with valid protocol messages', async () => {
    for (const id of BONUS_SCENARIO_IDS) {
      const fixture = createBonusScenarioFixture(id);
      expect(PlayerViewSchema.parse(fixture.view)).toEqual(fixture.view);
      for (const evt of fixture.events) {
        if (evt.type === 'bonus') {
          expect(BonusEventSchema.parse(evt)).toEqual(evt);
        }
      }

      const mock = new MockServer();
      const messages: ServerMessage[] = [];
      mock.onMessage((msg) => {
        assertValidServerMessage(msg);
        messages.push(msg);
      });

      const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-familia' });
      mock.connect(created.roomCode, created.playerToken);
      mock.simulateBonusScenario(id);

      const lastRoom = messages
        .filter((m): m is Extract<ServerMessage, { t: 'room' }> => m.t === 'room')
        .at(-1);
      const lastEvent = messages
        .filter((m): m is Extract<ServerMessage, { t: 'event' }> => m.t === 'event')
        .at(-1);
      const lastGame = messages
        .filter((m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game')
        .at(-1);

      expect(lastRoom?.config.teamMode).toBe(fixture.teamMode);
      expect(lastRoom?.players).toHaveLength(fixture.playerCount);
      expect(lastEvent?.events).toEqual(fixture.events);
      expect(lastGame?.lastResult).toEqual(fixture.view.lastResult);
    }

    // Spot-check P1..P7 + stacking semantics
    expect(createBonusScenarioFixture('P1').view.lastResult?.bonusTotals).toEqual({ 0: 20 });
    expect(createBonusScenarioFixture('P2').view.lastResult?.bonusTotals).toEqual({ 0: 20 });
    expect(createBonusScenarioFixture('P3').view.lastResult?.bonusTotals).toEqual({ 0: 50 });
    expect(createBonusScenarioFixture('P3b').events.some((e) => e.type === 'bonus')).toBe(false);
    expect(createBonusScenarioFixture('P3b').view.lastResult?.bonusTotals).toEqual({});
    expect(createBonusScenarioFixture('P4').view.lastResult?.bonusTotals).toEqual({ 0: 20, 2: 20 });
    expect(createBonusScenarioFixture('P5').playerCount).toBe(2);
    expect(createBonusScenarioFixture('P5').view.lastResult?.bonusTotals).toEqual({ 0: 50 });
    expect(createBonusScenarioFixture('P6').teamMode).toBe('pairs');
    expect(createBonusScenarioFixture('P6').view.lastResult?.bonusTotals).toEqual({ 0: 20 });
    expect(
      createBonusScenarioFixture('P7').events.some(
        (e) => e.type === 'bonus' && e.kind === 'win-with-double' && e.points === 20,
      ),
    ).toBe(true);
    expect(
      createBonusScenarioFixture('stacking').events.filter((e) => e.type === 'bonus'),
    ).toHaveLength(3);
  });
});
