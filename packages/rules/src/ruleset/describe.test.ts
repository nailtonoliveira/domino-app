import { describe, expect, it } from 'vitest';
import {
  PRESET_CINCO_PONTOS_FAMILIA,
  PRESET_CINCO_PONTOS_MVP,
  describeRuleSet,
  getPresetRuleSet,
  validateRuleSet,
  type RuleSet,
} from '../index.js';

describe('describeRuleSet (GR6)', () => {
  it('returns the exact deterministic pt-BR summary for PRESET_CINCO_PONTOS_FAMILIA', () => {
    expect(describeRuleSet(PRESET_CINCO_PONTOS_FAMILIA)).toEqual([
      'Partida de 2 a 4 jogadores, no formato individual e duplas (2×2).',
      'Compra de pedras desativada: mão inicial de 7 pedras sem compra e 5 pedras com compra.',
      'Na 1ª rodada, abre obrigatoriamente quem tiver a pedra 6-6 (se ninguém tiver, as pedras são reembaralhadas).',
      'Após batida, quem bateu abre escolhendo qualquer carro da mão (ou qualquer pedra, se não tiver carros).',
      'Após jogo fechado, a abertura volta à regra da 1ª rodada.',
      'Bucho ativado com 4 braços (pontas principais e laterais): gatilho em qualquer carro de abertura; braços laterais liberam após jogar nas duas pontas principais; braços laterais vazios não contam na soma.',
      'Pontuação na jogada ativada: quando a soma das pontas é múltipla de 5, vale o valor exato da soma (carros na ponta contam os dois lados).',
      'Pontuação de fim de rodada arredondada para baixo para o múltiplo de 5.',
      'Na batida, o vencedor recebe a soma das pedras restantes nas mãos dos adversários.',
      'Jogo fechado (trava) ocorre quando nenhum jogador consegue jogar nem comprar.',
      'Na trava, vence quem tiver a menor soma nas mãos e ganha a soma das mãos dos demais lados (sem pontuação mínima; empates não pontuam).',
      'Bônus ao bater com carro: ativado (+20 pontos).',
      'Bônus de passe em sequência: ativado (+20 pontos uma vez por cadeia; cancelado se a rodada fechar).',
      'Bônus quando todos os outros passam: ativado (+50 pontos, substitui o bônus de passe; cancelado se a rodada fechar).',
      'Meta da partida: 100 pontos; a partida encerra somente ao final da rodada (com rodada extra em caso de empate no topo).',
      'Opções configuráveis na sala: Bucho (4 pontas) (padrão: ativado); Compra de pedras (padrão: desativado); Meta de pontos (50 pontos, 100 pontos, 150 pontos, 200 pontos; padrão: 100 pontos).',
    ]);
  });

  it('returns the exact deterministic pt-BR summary for PRESET_CINCO_PONTOS_MVP', () => {
    expect(describeRuleSet(PRESET_CINCO_PONTOS_MVP)).toEqual([
      'Partida de 2 a 4 jogadores, no formato individual e duplas (2×2).',
      'Compra de pedras desativada: mão inicial de 7 pedras sem compra e 5 pedras com compra.',
      'Na 1ª rodada, abre quem tiver o maior carro ou, na falta de carros, a maior pedra, podendo jogar qualquer pedra da mão na abertura.',
      'Após batida, o vencedor da rodada (critério de menor mão em desempate) abre com qualquer pedra.',
      'Após jogo fechado, abre o jogador seguinte a quem abriu a rodada anterior.',
      'Bucho desativado (tabuleiro linear; configuração de bucho: 4 braços (pontas principais e laterais), gatilho apenas no carro de abertura da 1ª rodada, braços laterais liberam após jogar nas duas pontas principais, braços laterais vazios não contam na soma).',
      'Pontuação na jogada ativada: quando a soma das pontas é múltipla de 5, vale o valor exato da soma (carros na ponta contam os dois lados).',
      'Pontuação de fim de rodada arredondada para baixo para o múltiplo de 5.',
      'Na batida, o vencedor recebe a soma das pedras restantes nas mãos dos adversários.',
      'Jogo fechado (trava) ocorre imediatamente no primeiro jogador que não puder jogar nem comprar.',
      'Na trava, vence quem tiver a menor soma nas mãos e ganha a soma das mãos dos demais lados menos a própria mão (mínimo de 5 pontos para pontuar; empates não pontuam).',
      'Bônus ao bater com carro: desativado (valor configurado: 0 pontos).',
      'Bônus de passe em sequência: desativado (valor configurado: 0 pontos; cancelado se a rodada fechar).',
      'Bônus quando todos os outros passam: desativado (valor configurado: 0 pontos, substitui o bônus de passe; cancelado se a rodada fechar).',
      'Meta da partida: 100 pontos; a partida termina imediatamente no instante em que um lado atingir a meta.',
      'Opções configuráveis na sala: Compra de pedras (padrão: desativado); Meta de pontos (50 pontos, 100 pontos, 150 pontos, 200 pontos; padrão: 100 pontos).',
    ]);
  });

  it('never leaks raw JSON keys, enum identifiers, or JSON Pointer bind paths', () => {
    const forbiddenTokens = [
      'schemaVersion',
      'teamModes',
      'drawEnabled',
      'handSize',
      'drawOff',
      'drawOn',
      'firstRound',
      'forced-piece',
      'ifNoHolder',
      'redeal',
      'highest-double-then-highest-piece',
      'mustPlayOpeningPiece',
      'nextRoundsAfterDomino',
      'round-winner-any-double',
      'winner-lowest-hand',
      'last-winner',
      'next-after-previous-opener',
      'nextRoundsAfterBlocked',
      'reset-to-first-round',
      'same-opener',
      'spinner',
      'first-round-opening',
      'any-opening-double',
      'first-double-played',
      'sideArmsUnlock',
      'after-both-main-arms-played',
      'emptySideArmsCount',
      'playScoring',
      'sumMultipleOf',
      'pointsMode',
      'sum-divided',
      'doubleTipCountsBoth',
      'roundEnd',
      'opponents-hands',
      'no-player-can-play',
      'first-stuck-player',
      'lowest-hand-total',
      'others-total',
      'others-minus-own',
      'tieNobodyScores',
      'minPoints',
      'winWithDouble',
      'passChain',
      'allOthersPass',
      'replace-pass-bonus',
      'cancelOnBlock',
      'targetPoints',
      'endsAtOnce',
      'roomOptions',
      '/spinner/enabled',
      '/deal/drawEnabled',
      '/match/targetPoints',
    ];

    for (const preset of [PRESET_CINCO_PONTOS_FAMILIA, PRESET_CINCO_PONTOS_MVP]) {
      const joined = describeRuleSet(preset).join('\n');
      for (const token of forbiddenTokens) {
        expect(joined, `token "${token}" leaked`).not.toContain(token);
      }
    }
  });

  it('changes output for EVERY single configurable field mutation', () => {
    const runMutationsForBase = (basePreset: 'cinco-pontos-familia' | 'cinco-pontos-mvp'): void => {
      const base = getPresetRuleSet(basePreset);
      const baseDesc = describeRuleSet(base);

      const mutations: Array<{ name: string; mutate: (rs: RuleSet) => void }> = [
        {
          name: 'players.min',
          mutate: (rs) => {
            rs.players.min = 3;
          },
        },
        {
          name: 'players.max',
          mutate: (rs) => {
            rs.players.max = 3;
            rs.players.teamModes = ['individual'];
          },
        },
        {
          name: 'players.max (4 -> 2, validated)',
          mutate: (rs) => {
            rs.players.max = 2;
            rs.players.teamModes = ['individual'];
          },
        },
        {
          name: 'players.teamModes (individual only)',
          mutate: (rs) => {
            rs.players.teamModes = ['individual'];
          },
        },
        {
          name: 'players.teamModes (pairs only)',
          mutate: (rs) => {
            rs.players.teamModes = ['pairs'];
          },
        },
        {
          name: 'deal.drawEnabled',
          mutate: (rs) => {
            rs.deal.drawEnabled = !rs.deal.drawEnabled;
          },
        },
        {
          name: 'deal.handSize.drawOff',
          mutate: (rs) => {
            rs.deal.handSize.drawOff = 6;
          },
        },
        {
          name: 'deal.handSize.drawOn',
          mutate: (rs) => {
            rs.deal.handSize.drawOn = 4;
          },
        },
        {
          name: 'opening.firstRound (variant 1)',
          mutate: (rs) => {
            rs.opening.firstRound =
              rs.opening.firstRound.kind === 'forced-piece' && rs.opening.firstRound.piece === '5-5'
                ? { kind: 'forced-piece', piece: '4-4', ifNoHolder: 'redeal' }
                : { kind: 'forced-piece', piece: '5-5', ifNoHolder: 'redeal' };
          },
        },
        {
          name: 'opening.firstRound (variant 2)',
          mutate: (rs) => {
            rs.opening.firstRound =
              rs.opening.firstRound.kind === 'forced-piece' &&
              rs.opening.firstRound.ifNoHolder === 'highest-double-then-highest-piece'
                ? { kind: 'forced-piece', piece: '6-6', ifNoHolder: 'redeal' }
                : {
                    kind: 'forced-piece',
                    piece: '6-6',
                    ifNoHolder: 'highest-double-then-highest-piece',
                  };
          },
        },
        {
          name: 'opening.firstRound (variant 3)',
          mutate: (rs) => {
            rs.opening.firstRound =
              rs.opening.firstRound.kind === 'highest-double-then-highest-piece'
                ? {
                    kind: 'highest-double-then-highest-piece',
                    mustPlayOpeningPiece: !rs.opening.firstRound.mustPlayOpeningPiece,
                  }
                : {
                    kind: 'highest-double-then-highest-piece',
                    mustPlayOpeningPiece: true,
                  };
          },
        },
        {
          name: 'opening.firstRound (variant 4)',
          mutate: (rs) => {
            rs.opening.firstRound =
              rs.opening.firstRound.kind === 'forced-piece'
                ? {
                    kind: 'highest-double-then-highest-piece',
                    mustPlayOpeningPiece: false,
                  }
                : {
                    kind: 'forced-piece',
                    piece: '6-6',
                    ifNoHolder: 'redeal',
                  };
          },
        },
        {
          name: 'opening.nextRoundsAfterDomino (last-winner)',
          mutate: (rs) => {
            rs.opening.nextRoundsAfterDomino = 'last-winner';
          },
        },
        {
          name: 'opening.nextRoundsAfterDomino (next-after-previous-opener)',
          mutate: (rs) => {
            rs.opening.nextRoundsAfterDomino = 'next-after-previous-opener';
          },
        },
        {
          name: 'opening.nextRoundsAfterDomino (round-winner-any-double vs winner-lowest-hand)',
          mutate: (rs) => {
            rs.opening.nextRoundsAfterDomino =
              rs.opening.nextRoundsAfterDomino === 'round-winner-any-double'
                ? 'winner-lowest-hand'
                : 'round-winner-any-double';
          },
        },
        {
          name: 'opening.nextRoundsAfterBlocked (same-opener)',
          mutate: (rs) => {
            rs.opening.nextRoundsAfterBlocked = 'same-opener';
          },
        },
        {
          name: 'opening.nextRoundsAfterBlocked (winner-lowest-hand)',
          mutate: (rs) => {
            rs.opening.nextRoundsAfterBlocked = 'winner-lowest-hand';
          },
        },
        {
          name: 'opening.nextRoundsAfterBlocked (reset vs next-after-previous-opener)',
          mutate: (rs) => {
            rs.opening.nextRoundsAfterBlocked =
              rs.opening.nextRoundsAfterBlocked === 'reset-to-first-round'
                ? 'next-after-previous-opener'
                : 'reset-to-first-round';
          },
        },
        {
          name: 'spinner.enabled',
          mutate: (rs) => {
            rs.spinner.enabled = !rs.spinner.enabled;
          },
        },
        {
          name: 'spinner.trigger (first-double-played)',
          mutate: (rs) => {
            rs.spinner.trigger = 'first-double-played';
          },
        },
        {
          name: 'spinner.trigger (first-round-opening vs any-opening-double)',
          mutate: (rs) => {
            rs.spinner.trigger =
              rs.spinner.trigger === 'any-opening-double'
                ? 'first-round-opening'
                : 'any-opening-double';
          },
        },
        {
          name: 'spinner.arms',
          mutate: (rs) => {
            rs.spinner.arms = 2;
          },
        },
        {
          name: 'spinner.sideArmsUnlock',
          mutate: (rs) => {
            rs.spinner.sideArmsUnlock = 'immediately';
          },
        },
        {
          name: 'playScoring.enabled',
          mutate: (rs) => {
            rs.playScoring.enabled = !rs.playScoring.enabled;
          },
        },
        {
          name: 'playScoring.sumMultipleOf',
          mutate: (rs) => {
            rs.playScoring.sumMultipleOf = 10;
          },
        },
        {
          name: 'playScoring.pointsMode',
          mutate: (rs) => {
            rs.playScoring.pointsMode = 'sum-divided';
          },
        },
        {
          name: 'roundEnd.rounding.mode (none)',
          mutate: (rs) => {
            rs.roundEnd.rounding.mode = 'none';
          },
        },
        {
          name: 'roundEnd.rounding.mode (nearest)',
          mutate: (rs) => {
            rs.roundEnd.rounding.mode = 'nearest';
          },
        },
        {
          name: 'roundEnd.rounding.mode (up)',
          mutate: (rs) => {
            rs.roundEnd.rounding.mode = 'up';
          },
        },
        {
          name: 'roundEnd.rounding.multiple',
          mutate: (rs) => {
            rs.roundEnd.rounding.multiple = 10;
          },
        },
        {
          name: 'roundEnd.blocked.detection',
          mutate: (rs) => {
            rs.roundEnd.blocked.detection =
              rs.roundEnd.blocked.detection === 'no-player-can-play'
                ? 'first-stuck-player'
                : 'no-player-can-play';
          },
        },
        {
          name: 'roundEnd.blocked.winner',
          mutate: (rs) => {
            rs.roundEnd.blocked.winner = 'none';
          },
        },
        {
          name: 'roundEnd.blocked.formula',
          mutate: (rs) => {
            rs.roundEnd.blocked.formula =
              rs.roundEnd.blocked.formula === 'others-total'
                ? 'others-minus-own'
                : 'others-total';
          },
        },
        {
          name: 'roundEnd.blocked.minPoints',
          mutate: (rs) => {
            rs.roundEnd.blocked.minPoints = rs.roundEnd.blocked.minPoints === 10 ? 15 : 10;
          },
        },
        {
          name: 'bonuses.winWithDouble.enabled',
          mutate: (rs) => {
            rs.bonuses.winWithDouble.enabled = !rs.bonuses.winWithDouble.enabled;
          },
        },
        {
          name: 'bonuses.winWithDouble.points',
          mutate: (rs) => {
            rs.bonuses.winWithDouble.points = 30;
          },
        },
        {
          name: 'bonuses.passChain.enabled',
          mutate: (rs) => {
            rs.bonuses.passChain.enabled = !rs.bonuses.passChain.enabled;
          },
        },
        {
          name: 'bonuses.passChain.points',
          mutate: (rs) => {
            rs.bonuses.passChain.points = 25;
          },
        },
        {
          name: 'bonuses.passChain.cancelOnBlock',
          mutate: (rs) => {
            rs.bonuses.passChain.cancelOnBlock = !rs.bonuses.passChain.cancelOnBlock;
          },
        },
        {
          name: 'bonuses.allOthersPass.enabled',
          mutate: (rs) => {
            rs.bonuses.allOthersPass.enabled = !rs.bonuses.allOthersPass.enabled;
          },
        },
        {
          name: 'bonuses.allOthersPass.points',
          mutate: (rs) => {
            rs.bonuses.allOthersPass.points = 60;
          },
        },
        {
          name: 'bonuses.allOthersPass.stacking',
          mutate: (rs) => {
            rs.bonuses.allOthersPass.stacking = 'add';
          },
        },
        {
          name: 'bonuses.allOthersPass.cancelOnBlock',
          mutate: (rs) => {
            rs.bonuses.allOthersPass.cancelOnBlock = !rs.bonuses.allOthersPass.cancelOnBlock;
          },
        },
        {
          name: 'match.targetPoints',
          mutate: (rs) => {
            rs.match.targetPoints = 150;
          },
        },
        {
          name: 'match.endsAtOnce',
          mutate: (rs) => {
            rs.match.endsAtOnce = !rs.match.endsAtOnce;
          },
        },
        {
          name: 'roomOptions (empty)',
          mutate: (rs) => {
            rs.roomOptions = [];
          },
        },
        {
          name: 'roomOptions (option label changed)',
          mutate: (rs) => {
            rs.roomOptions[0] = {
              ...rs.roomOptions[0]!,
              label: 'Opção personalizada',
            };
          },
        },
        {
          name: 'roomOptions (number option added)',
          mutate: (rs) => {
            rs.roomOptions.push({
              key: 'metaCustom',
              label: 'Meta customizada',
              type: 'number',
              default: 100,
              min: 50,
              max: 200,
              step: 25,
              binds: { type: 'number', paths: ['/match/targetPoints'] },
            });
          },
        },
      ];

      for (const { name, mutate } of mutations) {
        const mutated = getPresetRuleSet(basePreset);
        mutate(mutated);
        const validation = validateRuleSet(mutated);
        expect(validation.ok, `mutation "${name}" on ${basePreset} must stay valid`).toBe(true);
        const mutatedDesc = describeRuleSet(mutated);
        expect(
          mutatedDesc,
          `mutation "${name}" on ${basePreset} must change describeRuleSet output`,
        ).not.toEqual(baseDesc);
      }
    };

    runMutationsForBase('cinco-pontos-familia');
    runMutationsForBase('cinco-pontos-mvp');
  });

  it('produces distinct descriptions across all 4 nextRoundsAfterDomino and 4 nextRoundsAfterBlocked variants', () => {
    const afterDominoOutputs = new Set(
      (
        [
          'round-winner-any-double',
          'winner-lowest-hand',
          'last-winner',
          'next-after-previous-opener',
        ] as const
      ).map((variant) => {
        const rs = getPresetRuleSet('cinco-pontos-familia');
        rs.opening.nextRoundsAfterDomino = variant;
        return JSON.stringify(describeRuleSet(rs));
      }),
    );
    expect(afterDominoOutputs.size).toBe(4);

    const afterBlockedOutputs = new Set(
      (
        [
          'reset-to-first-round',
          'winner-lowest-hand',
          'next-after-previous-opener',
          'same-opener',
        ] as const
      ).map((variant) => {
        const rs = getPresetRuleSet('cinco-pontos-familia');
        rs.opening.nextRoundsAfterBlocked = variant;
        return JSON.stringify(describeRuleSet(rs));
      }),
    );
    expect(afterBlockedOutputs.size).toBe(4);
  });

  it('handles singular points, single player count, and disabled sub-options cleanly', () => {
    const rs = getPresetRuleSet('cinco-pontos-familia');
    rs.players = { min: 2, max: 2, teamModes: ['individual'] };
    rs.playScoring.enabled = false;
    rs.roundEnd.rounding.mode = 'none';
    rs.roundEnd.blocked.winner = 'none';
    rs.bonuses.winWithDouble.points = 1;
    rs.roomOptions = [];

    const validation = validateRuleSet(rs);
    expect(validation.ok).toBe(true);

    const desc = describeRuleSet(rs);
    expect(desc[0]).toBe('Partida para 2 jogadores, no formato individual.');
    expect(desc.some((s) => s.includes('Pontuação na jogada desativada'))).toBe(true);
    expect(desc.some((s) => s.includes('Sem arredondamento ao final da rodada'))).toBe(true);
    expect(desc.some((s) => s.includes('Na trava, ninguém vence nem pontua na rodada'))).toBe(true);
    expect(desc.some((s) => s.includes('+1 ponto'))).toBe(true);
    expect(desc.some((s) => s.includes('Opções configuráveis'))).toBe(false);
  });
});
