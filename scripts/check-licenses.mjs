import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_LICENSES = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Python-2.0',
  'CC-BY-4.0',
  'Unlicense',
]);

function tokenizeSpdx(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
      continue;
    }
    let end = i;
    while (
      end < expr.length &&
      expr[end] !== ' ' &&
      expr[end] !== '\t' &&
      expr[end] !== '\n' &&
      expr[end] !== '\r' &&
      expr[end] !== '(' &&
      expr[end] !== ')'
    ) {
      end += 1;
    }
    tokens.push(expr.slice(i, end));
    i = end;
  }
  return tokens;
}

/**
 * Evaluates an SPDX license expression against ALLOWED_LICENSES.
 * Supports parentheses, OR (passes if any branch is allowlisted), and AND (passes if all branches are allowlisted).
 */
export function isLicenseExpressionAllowed(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }
  const tokens = tokenizeSpdx(trimmed);
  if (tokens.length === 0) {
    return false;
  }

  let pos = 0;

  function parseOr() {
    let result = parseAnd();
    while (pos < tokens.length && tokens[pos] === 'OR') {
      pos += 1;
      const rhs = parseAnd();
      result = result || rhs;
    }
    return result;
  }

  function parseAnd() {
    let result = parsePrimary();
    while (pos < tokens.length && tokens[pos] === 'AND') {
      pos += 1;
      const rhs = parsePrimary();
      result = result && rhs;
    }
    return result;
  }

  function parsePrimary() {
    if (pos >= tokens.length) {
      throw new Error('Unexpected end of SPDX expression');
    }
    const token = tokens[pos];
    if (token === '(') {
      pos += 1;
      const inner = parseOr();
      if (tokens[pos] !== ')') {
        throw new Error('Unmatched parenthesis in SPDX expression');
      }
      pos += 1;
      return inner;
    }
    if (token === ')' || token === 'AND' || token === 'OR') {
      throw new Error(`Unexpected token "${token}" in SPDX expression`);
    }
    pos += 1;
    return ALLOWED_LICENSES.has(token);
  }

  try {
    const allowed = parseOr();
    return pos === tokens.length && allowed;
  } catch {
    return false;
  }
}

function extractLicenseInfo(pkg) {
  if (typeof pkg.license === 'string') {
    const value = pkg.license.trim();
    return value ? { raw: value, allowed: isLicenseExpressionAllowed(value) } : null;
  }
  if (pkg.license && typeof pkg.license === 'object' && typeof pkg.license.type === 'string') {
    const value = pkg.license.type.trim();
    return value ? { raw: value, allowed: isLicenseExpressionAllowed(value) } : null;
  }
  if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    const labels = [];
    let anyAllowed = false;
    for (const item of pkg.licenses) {
      const value =
        typeof item === 'string'
          ? item.trim()
          : item && typeof item === 'object' && typeof item.type === 'string'
            ? item.type.trim()
            : '';
      if (value) {
        labels.push(value);
        if (isLicenseExpressionAllowed(value)) {
          anyAllowed = true;
        }
      }
    }
    if (labels.length > 0) {
      return { raw: labels.join(' OR '), allowed: anyAllowed };
    }
  }
  return null;
}

function resolveWorkspaceDirs(rootDir, workspaces) {
  const dirs = [];
  if (!Array.isArray(workspaces)) {
    return dirs;
  }
  for (const pattern of workspaces) {
    if (typeof pattern !== 'string') continue;
    const normalized = pattern.replace(/\/+$/, '');
    if (normalized.endsWith('/*')) {
      const parent = path.resolve(rootDir, normalized.slice(0, -2));
      if (!fs.existsSync(parent)) continue;
      for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const candidate = path.join(parent, entry.name);
          if (fs.existsSync(path.join(candidate, 'package.json'))) {
            dirs.push(candidate);
          }
        }
      }
    } else {
      const candidate = path.resolve(rootDir, normalized);
      if (fs.existsSync(path.join(candidate, 'package.json'))) {
        dirs.push(candidate);
      }
    }
  }
  return dirs;
}

function parseArgs(argv) {
  let dir = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') {
      const next = argv[i + 1];
      if (!next) {
        console.error('Error: --dir requires a path argument.');
        process.exit(1);
      }
      dir = next;
      i += 1;
    } else if (arg?.startsWith('--dir=')) {
      dir = arg.slice('--dir='.length);
    } else {
      console.error(`Error: Unknown argument "${arg}".`);
      process.exit(1);
    }
  }
  return { targetDir: path.resolve(dir) };
}

function run() {
  const { targetDir } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(targetDir)) {
    console.error(`Error: Directory does not exist: ${targetDir}`);
    process.exit(1);
  }

  const visitedRealPaths = new Set();
  const privateWorkspaceRealPaths = new Set();
  const failures = [];
  let checkedCount = 0;
  let skippedPrivateWorkspaceCount = 0;

  function inspectPackageDir(pkgDir, options = {}) {
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      return null;
    }

    let realDir;
    try {
      realDir = fs.realpathSync(pkgDir);
    } catch {
      return null;
    }

    if (visitedRealPaths.has(realDir)) {
      return null;
    }
    visitedRealPaths.add(realDir);

    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    } catch (err) {
      failures.push({
        name: pkgDir,
        version: '?',
        license: `<invalid package.json: ${err instanceof Error ? err.message : String(err)}>`,
        location: pkgDir,
      });
      return null;
    }

    const name = typeof pkg.name === 'string' && pkg.name ? pkg.name : path.basename(pkgDir);
    const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
    const info = extractLicenseInfo(pkg);
    const isPrivateWorkspace =
      Boolean(pkg.private) && (Boolean(options.allowPrivateMissing) || privateWorkspaceRealPaths.has(realDir));

    if (!info) {
      if (isPrivateWorkspace) {
        skippedPrivateWorkspaceCount += 1;
      } else {
        failures.push({
          name,
          version,
          license: '<missing>',
          location: pkgDir,
        });
      }
    } else {
      checkedCount += 1;
      if (!info.allowed) {
        failures.push({
          name,
          version,
          license: info.raw,
          location: pkgDir,
        });
      }
    }

    walkNodeModules(path.join(pkgDir, 'node_modules'));
    return pkg;
  }

  function walkNodeModules(nmDir) {
    if (!fs.existsSync(nmDir)) {
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(nmDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }
      const entryPath = path.join(nmDir, entry.name);
      if (entry.name.startsWith('@')) {
        let scopedEntries;
        try {
          scopedEntries = fs.readdirSync(entryPath, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const sub of scopedEntries) {
          if (sub.name.startsWith('.')) continue;
          inspectPackageDir(path.join(entryPath, sub.name));
        }
      } else {
        inspectPackageDir(entryPath);
      }
    }
  }

  const rootPkgJson = path.join(targetDir, 'package.json');
  if (fs.existsSync(rootPkgJson)) {
    let rootWorkspaces = [];
    try {
      const rawRoot = JSON.parse(fs.readFileSync(rootPkgJson, 'utf8'));
      if (Array.isArray(rawRoot.workspaces)) {
        rootWorkspaces = rawRoot.workspaces;
      }
    } catch {
      // Malformed root package.json will be reported by inspectPackageDir below.
    }

    const workspaceDirs = resolveWorkspaceDirs(targetDir, rootWorkspaces);
    for (const wsDir of workspaceDirs) {
      try {
        privateWorkspaceRealPaths.add(fs.realpathSync(wsDir));
      } catch {
        // Ignore broken workspace paths.
      }
    }

    for (const wsDir of workspaceDirs) {
      inspectPackageDir(wsDir, { allowPrivateMissing: true });
    }
    inspectPackageDir(targetDir, { allowPrivateMissing: true });
  } else {
    const nestedNm = path.join(targetDir, 'node_modules');
    if (fs.existsSync(nestedNm)) {
      walkNodeModules(nestedNm);
    } else {
      walkNodeModules(targetDir);
    }
  }

  if (failures.length > 0) {
    console.error(`License check FAILED (${failures.length} disallowed or missing license(s)):`);
    for (const fail of failures) {
      console.error(`  - ${fail.name}@${fail.version}: ${fail.license} (${fail.location})`);
    }
    process.exit(1);
  }

  console.log(
    `License check passed: ${checkedCount} package(s) verified` +
      (skippedPrivateWorkspaceCount > 0
        ? `, ${skippedPrivateWorkspaceCount} private workspace package(s) without license skipped`
        : '') +
      '.',
  );
}

run();
