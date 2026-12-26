import { PRESET_MODE_IDS, getPresetRuleSet, type PresetModeId } from '@domino/rules';
import { extractPublicOptions, type ModeRepository } from './mode-repository.js';

interface PresetStaticMetadata {
  highlights: string[];
  rulesSummary: string[];
}

const PRESET_METADATA: Record<PresetModeId, PresetStaticMetadata> = {
  'cinco-pontos-familia': {
    highlights: [
      'Bucho opcional (4 pontas)',
      'Bônus de passe (+20 / +50)',
      'Batida com carro (+20)',
      'Meta de 100 pontos',
    ],
    rulesSummary: [
      'Pontuação durante a rodada quando a soma das pontas abertas é múltipla de 5.',
      'Bucho opcional libera braços laterais no carro de abertura após as duas pontas principais.',
      'Na 1ª rodada (com bucho), abre quem tiver o 6-6; em rodadas seguintes, o vencedor abre com qualquer carro.',
      'Passes rendem +20 pontos (ou +50 se todos os adversários passarem), cancelados se o jogo trancar.',
      'Bater com carro concede +20 pontos extras; a partida encerra ao atingir a meta no fim da rodada.',
    ],
  },
  'cinco-pontos-mvp': {
    highlights: [
      'Tabuleiro clássico (2 pontas)',
      'Sem bônus de passe',
      'Trava no 1º jogador sem jogada',
      'Vitória imediata ao atingir a meta',
    ],
    rulesSummary: [
      'Pontuação durante a rodada quando a soma das duas pontas abertas é múltipla de 5.',
      'Tabuleiro linear com 2 pontas, sem bucho nem braços laterais.',
      'A 1ª rodada abre pelo maior carro (ou maior pedra); após batida, abre o vencedor ou menor mão.',
      'Quando um jogador não pode jogar nem comprar, a rodada tranca imediatamente (mínimo de 5 pontos).',
      'Sem bônus de passe ou batida com carro; a partida termina imediatamente ao atingir a meta.',
    ],
  },
};

/**
 * Idempotently seeds the two built-in `@domino/rules` presets (`cinco-pontos-familia` and
 * `cinco-pontos-mvp`) as published v1 active modes when their IDs do not already exist.
 */
export async function seedDefaultModes(
  modeRepo: ModeRepository,
  now = Date.now(),
): Promise<void> {
  for (const modeId of PRESET_MODE_IDS) {
    const existing = await modeRepo.getMode(modeId);
    if (existing) {
      continue;
    }

    const ruleSet = getPresetRuleSet(modeId);
    const metadata = PRESET_METADATA[modeId];

    await modeRepo.createMode({
      id: modeId,
      name: ruleSet.display.name,
      description: ruleSet.display.description,
      highlights: metadata.highlights,
      ruleSet,
      optionsSchema: extractPublicOptions(ruleSet),
      rulesSummary: metadata.rulesSummary,
      initialState: 'published',
      changelog: 'Versão inicial padrão.',
      isSeed: true,
      now,
    });
  }
}
