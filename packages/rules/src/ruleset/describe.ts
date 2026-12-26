import type {
  FirstRoundOpeningRule,
  RoomOptionDef,
  RoundingMode,
  RuleSet,
  TeamMode,
} from '../types.js';

const TEAM_MODE_LABELS: Record<TeamMode, string> = {
  individual: 'individual',
  pairs: 'duplas (2×2)',
};

const IF_NO_HOLDER_LABELS: Record<'redeal' | 'highest-double-then-highest-piece', string> = {
  redeal: 'se ninguém tiver, as pedras são reembaralhadas',
  'highest-double-then-highest-piece':
    'se ninguém tiver, abre quem tiver o maior carro ou, na falta de carros, a maior pedra',
};

const NEXT_AFTER_DOMINO_TEXT: Record<RuleSet['opening']['nextRoundsAfterDomino'], string> = {
  'round-winner-any-double':
    'Após batida, quem bateu abre escolhendo qualquer carro da mão (ou qualquer pedra, se não tiver carros).',
  'winner-lowest-hand':
    'Após batida, o vencedor da rodada (critério de menor mão em desempate) abre com qualquer pedra.',
  'last-winner': 'Após batida, o último vencedor abre a próxima rodada com qualquer pedra.',
  'next-after-previous-opener':
    'Após batida, abre o jogador seguinte a quem abriu a rodada anterior, com qualquer pedra.',
};

const NEXT_AFTER_BLOCKED_TEXT: Record<RuleSet['opening']['nextRoundsAfterBlocked'], string> = {
  'reset-to-first-round': 'Após jogo fechado, a abertura volta à regra da 1ª rodada.',
  'winner-lowest-hand':
    'Após jogo fechado, abre quem terminou com a menor mão (ou o abridor anterior em caso de empate).',
  'next-after-previous-opener':
    'Após jogo fechado, abre o jogador seguinte a quem abriu a rodada anterior.',
  'same-opener': 'Após jogo fechado, abre o mesmo jogador que abriu a rodada anterior.',
};

const SPINNER_TRIGGER_LABELS: Record<RuleSet['spinner']['trigger'], string> = {
  'first-round-opening': 'apenas no carro de abertura da 1ª rodada',
  'any-opening-double': 'em qualquer carro de abertura',
  'first-double-played': 'no primeiro carro jogado da rodada',
};

const SPINNER_ARMS_LABELS: Record<RuleSet['spinner']['arms'], string> = {
  2: '2 braços (apenas pontas principais)',
  4: '4 braços (pontas principais e laterais)',
};

const SIDE_ARMS_UNLOCK_LABELS: Record<RuleSet['spinner']['sideArmsUnlock'], string> = {
  immediately: 'braços laterais liberam imediatamente',
  'after-both-main-arms-played': 'braços laterais liberam após jogar nas duas pontas principais',
};

const BLOCKED_DETECTION_TEXT: Record<RuleSet['roundEnd']['blocked']['detection'], string> = {
  'no-player-can-play': 'Jogo fechado (trava) ocorre quando nenhum jogador consegue jogar nem comprar.',
  'first-stuck-player':
    'Jogo fechado (trava) ocorre imediatamente no primeiro jogador que não puder jogar nem comprar.',
};

const BLOCKED_FORMULA_LABELS: Record<RuleSet['roundEnd']['blocked']['formula'], string> = {
  'others-total': 'a soma das mãos dos demais lados',
  'others-minus-own': 'a soma das mãos dos demais lados menos a própria mão',
};

const ALL_OTHERS_STACKING_LABELS: Record<RuleSet['bonuses']['allOthersPass']['stacking'], string> = {
  'replace-pass-bonus': 'substitui o bônus de passe',
  add: 'soma ao bônus de passe',
};

function formatPoints(points: number): string {
  return `${points} ${points === 1 ? 'ponto' : 'pontos'}`;
}

function describePlayers(players: RuleSet['players']): string {
  const playerRange =
    players.min === players.max
      ? `para ${players.min} jogadores`
      : `de ${players.min} a ${players.max} jogadores`;
  const formats = players.teamModes.map((mode) => TEAM_MODE_LABELS[mode]).join(' e ');
  return `Partida ${playerRange}, no formato ${formats}.`;
}

function describeDeal(deal: RuleSet['deal']): string {
  const status = deal.drawEnabled ? 'ativada' : 'desativada';
  return (
    `Compra de pedras ${status}: mão inicial de ${deal.handSize.drawOff} pedras sem compra ` +
    `e ${deal.handSize.drawOn} pedras com compra.`
  );
}

function describeFirstRoundOpening(firstRound: FirstRoundOpeningRule): string {
  if (firstRound.kind === 'forced-piece') {
    return (
      `Na 1ª rodada, abre obrigatoriamente quem tiver a pedra ${firstRound.piece} ` +
      `(${IF_NO_HOLDER_LABELS[firstRound.ifNoHolder]}).`
    );
  }

  const requirement = firstRound.mustPlayOpeningPiece
    ? 'sendo obrigatório abrir com essa pedra'
    : 'podendo jogar qualquer pedra da mão na abertura';
  return (
    'Na 1ª rodada, abre quem tiver o maior carro ou, na falta de carros, ' +
    `a maior pedra, ${requirement}.`
  );
}

function describeOpening(opening: RuleSet['opening']): string[] {
  return [
    describeFirstRoundOpening(opening.firstRound),
    NEXT_AFTER_DOMINO_TEXT[opening.nextRoundsAfterDomino],
    NEXT_AFTER_BLOCKED_TEXT[opening.nextRoundsAfterBlocked],
  ];
}

function describeSpinner(spinner: RuleSet['spinner']): string {
  const armsText = SPINNER_ARMS_LABELS[spinner.arms];
  const triggerText = SPINNER_TRIGGER_LABELS[spinner.trigger];
  const unlockText = SIDE_ARMS_UNLOCK_LABELS[spinner.sideArmsUnlock];
  const emptySideText = spinner.emptySideArmsCount
    ? 'braços laterais vazios contam na soma'
    : 'braços laterais vazios não contam na soma';

  if (spinner.enabled) {
    return (
      `Bucho ativado com ${armsText}: gatilho ${triggerText}; ` +
      `${unlockText}; ${emptySideText}.`
    );
  }

  return (
    `Bucho desativado (tabuleiro linear; configuração de bucho: ${armsText}, ` +
    `gatilho ${triggerText}, ${unlockText}, ${emptySideText}).`
  );
}

function describePlayScoring(playScoring: RuleSet['playScoring']): string {
  const doubleTipText = playScoring.doubleTipCountsBoth
    ? 'carros na ponta contam os dois lados'
    : 'carros na ponta contam apenas um lado';
  const pointsText =
    playScoring.pointsMode === 'sum'
      ? 'vale o valor exato da soma'
      : `vale a soma dividida por ${playScoring.sumMultipleOf}`;

  if (playScoring.enabled) {
    return (
      `Pontuação na jogada ativada: quando a soma das pontas é múltipla de ` +
      `${playScoring.sumMultipleOf}, ${pointsText} (${doubleTipText}).`
    );
  }

  return (
    `Pontuação na jogada desativada (parâmetros configurados: múltiplo de ` +
    `${playScoring.sumMultipleOf}, ${pointsText}, ${doubleTipText}).`
  );
}

function describeRounding(rounding: RuleSet['roundEnd']['rounding']): string {
  const templates: Record<RoundingMode, string> = {
    none: `Sem arredondamento ao final da rodada (múltiplo base configurado: ${rounding.multiple}).`,
    down: `Pontuação de fim de rodada arredondada para baixo para o múltiplo de ${rounding.multiple}.`,
    nearest:
      `Pontuação de fim de rodada arredondada para o múltiplo de ${rounding.multiple} ` +
      'mais próximo (empate sobe).',
    up: `Pontuação de fim de rodada arredondada para cima para o múltiplo de ${rounding.multiple}.`,
  };
  return templates[rounding.mode];
}

function describeRoundEnd(roundEnd: RuleSet['roundEnd']): string[] {
  const dominoText =
    roundEnd.domino.gets === 'opponents-hands'
      ? 'Na batida, o vencedor recebe a soma das pedras restantes nas mãos dos adversários.'
      : '';
  const blockedDetectionText = BLOCKED_DETECTION_TEXT[roundEnd.blocked.detection];

  const formulaText = BLOCKED_FORMULA_LABELS[roundEnd.blocked.formula];
  const minPointsText =
    roundEnd.blocked.minPoints > 0
      ? `mínimo de ${formatPoints(roundEnd.blocked.minPoints)} para pontuar`
      : 'sem pontuação mínima';
  const tieText = roundEnd.blocked.tieNobodyScores
    ? 'empates não pontuam'
    : 'empates dividem os pontos';

  const blockedResolutionText =
    roundEnd.blocked.winner === 'lowest-hand-total'
      ? `Na trava, vence quem tiver a menor soma nas mãos e ganha ${formulaText} (${minPointsText}; ${tieText}).`
      : `Na trava, ninguém vence nem pontua na rodada (parâmetros configurados: ${formulaText}, ${minPointsText}; ${tieText}).`;

  return [
    describeRounding(roundEnd.rounding),
    dominoText,
    blockedDetectionText,
    blockedResolutionText,
  ];
}

function describeCancelOnBlock(cancelOnBlock: boolean): string {
  return cancelOnBlock ? 'cancelado se a rodada fechar' : 'mantido mesmo se a rodada fechar';
}

function describeBonuses(bonuses: RuleSet['bonuses']): string[] {
  const winWithDoubleText = bonuses.winWithDouble.enabled
    ? `Bônus ao bater com carro: ativado (+${formatPoints(bonuses.winWithDouble.points)}).`
    : `Bônus ao bater com carro: desativado (valor configurado: ${formatPoints(bonuses.winWithDouble.points)}).`;

  const passCancelText = describeCancelOnBlock(bonuses.passChain.cancelOnBlock);
  const passChainText = bonuses.passChain.enabled
    ? `Bônus de passe em sequência: ativado (+${formatPoints(bonuses.passChain.points)} uma vez por cadeia; ${passCancelText}).`
    : `Bônus de passe em sequência: desativado (valor configurado: ${formatPoints(bonuses.passChain.points)}; ${passCancelText}).`;

  const allPassStacking = ALL_OTHERS_STACKING_LABELS[bonuses.allOthersPass.stacking];
  const allPassCancel = describeCancelOnBlock(bonuses.allOthersPass.cancelOnBlock);
  const allOthersPassText = bonuses.allOthersPass.enabled
    ? `Bônus quando todos os outros passam: ativado (+${formatPoints(bonuses.allOthersPass.points)}, ${allPassStacking}; ${allPassCancel}).`
    : `Bônus quando todos os outros passam: desativado (valor configurado: ${formatPoints(bonuses.allOthersPass.points)}, ${allPassStacking}; ${allPassCancel}).`;

  return [winWithDoubleText, passChainText, allOthersPassText];
}

function describeMatch(match: RuleSet['match']): string {
  const endingText = match.endsAtOnce
    ? 'a partida termina imediatamente no instante em que um lado atingir a meta'
    : 'a partida encerra somente ao final da rodada (com rodada extra em caso de empate no topo)';
  return `Meta da partida: ${formatPoints(match.targetPoints)}; ${endingText}.`;
}

function describeRoomOption(option: RoomOptionDef): string {
  if (option.type === 'boolean') {
    return `${option.label} (padrão: ${option.default ? 'ativado' : 'desativado'})`;
  }

  if (option.type === 'enum') {
    const choiceLabels = option.choices.map((c) => c.label).join(', ');
    const defaultLabel =
      option.choices.find((c) => c.value === option.default)?.label ?? option.default;
    return `${option.label} (${choiceLabels}; padrão: ${defaultLabel})`;
  }

  const parts: string[] = [];
  if (option.min !== undefined) {
    parts.push(`mínimo ${option.min}`);
  }
  if (option.max !== undefined) {
    parts.push(`máximo ${option.max}`);
  }
  if (option.step !== undefined) {
    parts.push(`passo ${option.step}`);
  }
  parts.push(`padrão: ${option.default}`);
  return `${option.label} (${parts.join(', ')})`;
}

/**
 * Generates a deterministic, ordered list of clear pt-BR sentences
 * describing every configurable rule of a `RuleSet` v2 without leaking
 * internal JSON keys or bind paths.
 */
export function describeRuleSet(ruleSet: RuleSet): string[] {
  const sentences: string[] = [
    describePlayers(ruleSet.players),
    describeDeal(ruleSet.deal),
    ...describeOpening(ruleSet.opening),
    describeSpinner(ruleSet.spinner),
    describePlayScoring(ruleSet.playScoring),
    ...describeRoundEnd(ruleSet.roundEnd),
    ...describeBonuses(ruleSet.bonuses),
    describeMatch(ruleSet.match),
  ];

  if (ruleSet.roomOptions.length > 0) {
    const optionsList = ruleSet.roomOptions.map(describeRoomOption).join('; ');
    sentences.push(`Opções configuráveis na sala: ${optionsList}.`);
  }

  return sentences;
}
