import { describe, expect, it } from 'vitest';
import {
  ADMIN_CHANGELOG_MAX,
  ADMIN_MODE_DESCRIPTION_MAX,
  ADMIN_MODE_NAME_MAX,
  ADMIN_SIM_GAMES_MAX,
  ADMIN_SIM_GAMES_MIN,
  AdminArchiveResponseSchema,
  AdminAuditActionSchema,
  AdminAuditEntrySchema,
  AdminAuditQuerySchema,
  AdminAuditResponseSchema,
  AdminCreateModeSchema,
  AdminListModesResponseSchema,
  AdminLoginRequestSchema,
  AdminMeResponseSchema,
  AdminModeDetailResponseSchema,
  AdminModeDraftSchema,
  AdminModeVersionDetailResponseSchema,
  AdminOkResponseSchema,
  AdminPublishRequestSchema,
  AdminPublishResponseSchema,
  AdminRestoreRequestSchema,
  AdminSimulateRequestSchema,
  AdminUpdateDraftSchema,
  AdminValidationResponseSchema,
  ModeVersionParamsSchema,
  RuleEditorSchema,
  SimulationReportSchema,
} from './index.js';

function makeValidSimulationReport() {
  return {
    games: 200,
    completed: 200,
    endedByTarget: 198,
    stuck: 0,
    invariantViolations: [],
    avgRounds: 5.4,
    avgSteps: 112.8,
    bonusCounts: {
      'win-with-double': 34,
      pass: 18,
      'all-others-pass': 2,
    },
    errors: [],
  };
}

describe('@domino/protocol admin schemas', () => {
  it('validates login, me, ok, and route version params', () => {
    expect(AdminLoginRequestSchema.parse({ password: 'super-secret-password' })).toEqual({
      password: 'super-secret-password',
    });
    expect(AdminLoginRequestSchema.safeParse({ password: '' }).success).toBe(false);
    expect(
      AdminLoginRequestSchema.safeParse({ password: 'secret', extra: 1 }).success,
    ).toBe(false);

    expect(AdminMeResponseSchema.parse({ authenticated: true, csrf: 'csrf-tok' })).toEqual({
      authenticated: true,
      csrf: 'csrf-tok',
    });
    expect(AdminMeResponseSchema.parse({ authenticated: false, csrf: null })).toEqual({
      authenticated: false,
      csrf: null,
    });
    expect(AdminOkResponseSchema.parse({ ok: true })).toEqual({ ok: true });
    expect(AdminOkResponseSchema.safeParse({ ok: false }).success).toBe(false);

    expect(ModeVersionParamsSchema.parse({ id: 'cinco-pontos-familia', v: '3' })).toEqual({
      id: 'cinco-pontos-familia',
      v: 3,
    });
    expect(ModeVersionParamsSchema.safeParse({ id: 'bad', v: 0 }).success).toBe(false);
    expect(ModeVersionParamsSchema.safeParse({ id: 'ab', v: 1 }).success).toBe(false);
  });

  it('validates RuleEditorSchema descriptor', () => {
    const editor = {
      schemaVersion: 2 as const,
      sections: [
        {
          id: 'spinner',
          title: 'Bucho (Spinner)',
          description: 'Configurações do carro central',
          fields: [
            {
              path: '/spinner/enabled',
              label: 'Ativar bucho',
              help: 'Permite 4 braços no carro inicial',
              type: 'boolean' as const,
            },
            {
              path: '/spinner/sideArmsUnlock',
              label: 'Liberação dos braços laterais',
              type: 'enum' as const,
              options: [
                { value: 'immediately', label: 'Imediatamente' },
                { value: 'after-both-main-arms-played', label: 'Após ambos os principais' },
              ],
              visibleWhen: [{ path: '/spinner/enabled', equals: true }],
            },
          ],
        },
      ],
    };

    expect(RuleEditorSchema.parse(editor)).toEqual(editor);
    expect(RuleEditorSchema.safeParse({ schemaVersion: 1, sections: editor.sections }).success).toBe(
      false,
    );
    expect(RuleEditorSchema.safeParse({ schemaVersion: 2, sections: [] }).success).toBe(false);
    expect(
      RuleEditorSchema.safeParse({
        schemaVersion: 2,
        sections: [
          {
            id: 's',
            title: 'S',
            fields: [
              {
                path: '/x',
                label: 'X',
                type: 'boolean',
                visibleWhen: [{ path: '/y' }],
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('validates mode create, list, detail, version detail, and draft update', () => {
    const createReq = {
      id: 'meu-modo-1',
      name: '  Modo da Casa  ',
      description: '  Regra personalizada  ',
      cloneFrom: { modeId: 'cinco-pontos-familia', version: 1 },
    };
    expect(AdminCreateModeSchema.parse(createReq)).toEqual({
      id: 'meu-modo-1',
      name: 'Modo da Casa',
      description: 'Regra personalizada',
      cloneFrom: { modeId: 'cinco-pontos-familia', version: 1 },
    });

    expect(
      AdminCreateModeSchema.safeParse({
        id: 'INVALID_SLUG',
        name: 'X',
        description: '',
      }).success,
    ).toBe(false);
    expect(
      AdminCreateModeSchema.safeParse({
        id: 'modo-valido',
        name: 'a'.repeat(ADMIN_MODE_NAME_MAX + 1),
        description: '',
      }).success,
    ).toBe(false);
    expect(
      AdminCreateModeSchema.safeParse({
        id: 'modo-valido',
        name: 'Modo',
        description: 'a'.repeat(ADMIN_MODE_DESCRIPTION_MAX + 1),
      }).success,
    ).toBe(false);

    const summary = {
      id: 'cinco-pontos-familia',
      name: 'Cinco Pontos da Família',
      description: 'Padrão',
      status: 'active' as const,
      publishedVersion: 2,
      hasDraft: true,
      isSeed: true,
      createdAt: 1700000000000,
      updatedAt: 1700000005000,
    };
    expect(AdminListModesResponseSchema.parse({ modes: [summary] })).toEqual({ modes: [summary] });

    const simReport = makeValidSimulationReport();
    const versionSummary = {
      version: 2,
      state: 'published' as const,
      summary: ['Abre no 6-6'],
      changelog: 'Ajuste de bônus',
      simReport,
      createdAt: 1700000000000,
      publishedAt: 1700000005000,
    };

    expect(
      AdminModeDetailResponseSchema.parse({
        mode: summary,
        versions: [versionSummary],
      }),
    ).toEqual({
      mode: summary,
      versions: [versionSummary],
    });

    expect(
      AdminModeVersionDetailResponseSchema.parse({
        modeId: 'cinco-pontos-familia',
        ...versionSummary,
        ruleSet: { schemaVersion: 2 },
      }),
    ).toMatchObject({ modeId: 'cinco-pontos-familia', version: 2 });

    const draftUpdate = {
      ruleSet: { schemaVersion: 2 },
      name: 'Nome Novo',
      description: 'Descrição',
    };
    expect(AdminUpdateDraftSchema.parse(draftUpdate)).toEqual(draftUpdate);
    expect(AdminModeDraftSchema.parse(draftUpdate)).toEqual(draftUpdate);
    expect(AdminUpdateDraftSchema.safeParse({ ruleSet: {}, extra: true }).success).toBe(false);
  });

  it('validates validation response, simulation, publish, restore, and archive', () => {
    expect(
      AdminValidationResponseSchema.parse({
        ok: false,
        errors: [{ path: 'match.targetPoints', code: 'too_small', message: 'Mínimo 20' }],
        summary: [],
      }),
    ).toMatchObject({ ok: false });

    const simReport = makeValidSimulationReport();
    expect(SimulationReportSchema.parse(simReport)).toEqual(simReport);
    expect(SimulationReportSchema.safeParse({ ...simReport, stuck: -1 }).success).toBe(false);

    expect(
      AdminSimulateRequestSchema.parse({
        games: ADMIN_SIM_GAMES_MIN,
        seed: 42,
      }),
    ).toEqual({ games: ADMIN_SIM_GAMES_MIN, seed: 42 });
    expect(AdminSimulateRequestSchema.parse({})).toEqual({});
    expect(
      AdminSimulateRequestSchema.safeParse({ games: ADMIN_SIM_GAMES_MIN - 1 }).success,
    ).toBe(false);
    expect(
      AdminSimulateRequestSchema.safeParse({ games: ADMIN_SIM_GAMES_MAX + 1 }).success,
    ).toBe(false);

    expect(AdminPublishRequestSchema.parse({ changelog: '  Primeira versão  ' })).toEqual({
      changelog: 'Primeira versão',
    });
    expect(AdminPublishRequestSchema.safeParse({ changelog: '   ' }).success).toBe(false);
    expect(
      AdminPublishRequestSchema.safeParse({ changelog: 'x'.repeat(ADMIN_CHANGELOG_MAX + 1) })
        .success,
    ).toBe(false);

    expect(
      AdminPublishResponseSchema.parse({
        ok: true,
        modeId: 'cinco-pontos-familia',
        publishedVersion: 3,
        summary: ['Resumo'],
        simReport,
      }),
    ).toMatchObject({ ok: true, publishedVersion: 3 });

    expect(AdminRestoreRequestSchema.parse({ version: 1 })).toEqual({ version: 1 });
    expect(AdminRestoreRequestSchema.safeParse({ version: 0 }).success).toBe(false);

    expect(
      AdminArchiveResponseSchema.parse({
        ok: true,
        modeId: 'cinco-pontos-familia',
        status: 'archived',
      }),
    ).toEqual({
      ok: true,
      modeId: 'cinco-pontos-familia',
      status: 'archived',
    });
  });

  it('validates admin audit actions, query params, and entries', () => {
    for (const action of [
      'login-ok',
      'login-fail',
      'logout',
      'create',
      'save-draft',
      'publish',
      'archive',
      'unarchive',
      'clone',
      'restore',
    ] as const) {
      expect(AdminAuditActionSchema.parse(action)).toBe(action);
    }

    expect(AdminAuditQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(AdminAuditQuerySchema.parse({ limit: '50' })).toEqual({ limit: 50 });
    expect(AdminAuditQuerySchema.safeParse({ limit: 501 }).success).toBe(false);
    expect(AdminAuditQuerySchema.safeParse({ limit: 0 }).success).toBe(false);

    const entry = {
      id: 1,
      ts: 1700000000000,
      action: 'publish' as const,
      modeId: 'cinco-pontos-familia',
      version: 2,
      detail: 'Publicado v2',
    };
    expect(AdminAuditEntrySchema.parse(entry)).toEqual(entry);
    expect(AdminAuditResponseSchema.parse({ entries: [entry] })).toEqual({ entries: [entry] });
  });
});
