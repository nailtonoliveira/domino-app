import type {
  Bind,
  RoomOptionDef,
  RuleSet,
  RuleValidationError,
  ValidationResult,
} from '../types.js';
import { isAllowedOptionPath, setByJsonPointer } from './paths.js';
import { isStepAligned, validateRuleSet } from './schema.js';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveOptionBinds(
  opt: RoomOptionDef,
  rawValue: unknown,
  errors: RuleValidationError[],
): Bind[] | null {
  const path = `/options/${opt.key}`;

  if (opt.type === 'boolean') {
    if (typeof rawValue !== 'boolean') {
      errors.push({
        path,
        code: 'INVALID_OPTIONS',
        message: `Option "${opt.key}" must be a boolean.`,
      });
      return null;
    }
    return rawValue ? opt.binds.true : opt.binds.false;
  }

  if (opt.type === 'enum') {
    if (typeof rawValue !== 'string') {
      errors.push({
        path,
        code: 'INVALID_OPTIONS',
        message: `Option "${opt.key}" must be a string.`,
      });
      return null;
    }
    const isChoice = opt.choices.some((choice) => choice.value === rawValue);
    const binds = isChoice ? opt.binds.byValue[rawValue] : undefined;
    if (!isChoice || !binds) {
      errors.push({
        path,
        code: 'INVALID_OPTIONS',
        message: `Option "${opt.key}" value "${rawValue}" is not a valid choice.`,
      });
      return null;
    }
    return binds;
  }

  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    errors.push({
      path,
      code: 'INVALID_OPTIONS',
      message: `Option "${opt.key}" must be a finite number.`,
    });
    return null;
  }
  if (opt.min !== undefined && rawValue < opt.min) {
    errors.push({
      path,
      code: 'INVALID_OPTIONS',
      message: `Option "${opt.key}" must be >= ${opt.min}.`,
    });
    return null;
  }
  if (opt.max !== undefined && rawValue > opt.max) {
    errors.push({
      path,
      code: 'INVALID_OPTIONS',
      message: `Option "${opt.key}" must be <= ${opt.max}.`,
    });
    return null;
  }
  if (opt.step !== undefined) {
    const stepBase = opt.min ?? opt.default;
    if (!isStepAligned(rawValue, stepBase, opt.step)) {
      errors.push({
        path,
        code: 'INVALID_OPTIONS',
        message: `Option "${opt.key}" must align with step ${opt.step}.`,
      });
      return null;
    }
  }

  return opt.binds.paths.map((bindPath) => ({ path: bindPath, value: rawValue }));
}

/**
 * Applies room option overrides onto a deep clone of `base`, validating option domains,
 * checking bind path allowlists, and re-validating the resulting RuleSet.
 */
export function applyOptions(
  base: RuleSet,
  options: Record<string, unknown> = {},
): ValidationResult {
  if (!isPlainRecord(options)) {
    return {
      ok: false,
      errors: [
        {
          path: '/options',
          code: 'INVALID_OPTIONS',
          message: 'Options must be a plain object.',
        },
      ],
    };
  }

  const errors: RuleValidationError[] = [];
  const declaredKeys = new Set(base.roomOptions.map((opt) => opt.key));

  for (const key of Object.keys(options)) {
    if (!declaredKeys.has(key)) {
      errors.push({
        path: `/options/${key}`,
        code: 'INVALID_OPTIONS',
        message: `Unknown room option "${key}".`,
      });
    }
  }

  const pendingBinds: { optionKey: string; bind: Bind }[] = [];
  for (const opt of base.roomOptions) {
    const hasValue =
      Object.prototype.hasOwnProperty.call(options, opt.key) && options[opt.key] !== undefined;
    const value = hasValue ? options[opt.key] : opt.default;
    const binds = resolveOptionBinds(opt, value, errors);
    if (!binds) {
      continue;
    }
    for (const bind of binds) {
      if (!isAllowedOptionPath(bind.path)) {
        errors.push({
          path: `/options/${opt.key}`,
          code: 'DISALLOWED_OPTION_PATH',
          message: `Option "${opt.key}" references disallowed path "${bind.path}".`,
        });
        continue;
      }
      pendingBinds.push({ optionKey: opt.key, bind });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const cloned = structuredClone(base) as unknown as Record<string, unknown>;
  for (const { optionKey, bind } of pendingBinds) {
    try {
      setByJsonPointer(cloned, bind.path, bind.value);
    } catch (err) {
      return {
        ok: false,
        errors: [
          {
            path: `/options/${optionKey}`,
            code: 'INVALID_OPTIONS',
            message: err instanceof Error ? err.message : 'Failed to apply option bind.',
          },
        ],
      };
    }
  }

  return validateRuleSet(cloned);
}
