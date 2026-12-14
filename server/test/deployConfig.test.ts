import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Regression tests for the deployment files. These broke silently before
 * (audit C1, C2) because nothing exercised them outside a real deploy.
 */
const ROOT = join(import.meta.dirname, '..', '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

// ── render.yaml ──────────────────────────────────────────────────────────────

/** The few render.yaml fields these tests need (the file is flat and simple). */
function renderService() {
  const yaml = read('render.yaml');
  const field = (key: string) => yaml.match(new RegExp(`^\\s+${key}:\\s*(.+)$`, 'm'))?.[1]?.trim() ?? null;
  const env = new Map<string, string>();
  for (const m of yaml.matchAll(/- key: (\w+)\n\s+value: "?([^"\n]+)"?/g)) env.set(m[1]!, m[2]!);
  return { yaml, buildCommand: field('buildCommand'), env };
}

describe('render.yaml', () => {
  it('installs devDependencies during the build even though NODE_ENV=production (C1)', () => {
    const { buildCommand, env } = renderService();
    expect(env.get('NODE_ENV')).toBe('production');
    // npm omits devDependencies when NODE_ENV=production unless told otherwise; tsup is one.
    expect(buildCommand).toMatch(/npm ci --include=dev\b/);
    const serverPkg = JSON.parse(read('server/package.json')) as { scripts: { build: string }; devDependencies: Record<string, string> };
    expect(serverPkg.scripts.build).toBe('tsup');
    expect(serverPkg.devDependencies).toHaveProperty('tsup');
  });
});

describe('render.yaml deploy mode (C4)', () => {
  it('runs exactly one instance with a disk attached, so Render deploys stop the old instance before starting the new one', () => {
    const { yaml } = renderService();
    expect(yaml).toMatch(/^\s+numInstances: 1$/m);
    expect(yaml).not.toMatch(/^\s+scaling:/m);
    expect(yaml).toMatch(/^\s+disk:\n\s+name: \S+\n\s+mountPath: \/\S+\n\s+sizeGB: \d+$/m);
  });

  it('gives the server more time after SIGTERM than its own shutdown budget', () => {
    const { yaml } = renderService();
    const delay = Number(yaml.match(/maxShutdownDelaySeconds: (\d+)/)?.[1]);
    const budget = Number(read('server/src/index.ts').match(/SHUTDOWN_TIMEOUT_MS = ([\d_]+)/)?.[1]?.replace(/_/g, ''));
    expect(budget).toBeGreaterThan(0);
    expect(delay * 1000).toBeGreaterThan(budget);
  });
});

// ── Dockerfile + .dockerignore ───────────────────────────────────────────────

/**
 * Docker's .dockerignore rules: patterns are matched in order and the last
 * match wins; `!` re-includes; a matching directory excludes everything in it.
 */
function dockerIgnore(patterns: string[]) {
  const rules = patterns
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const negate = line.startsWith('!');
      const body = (negate ? line.slice(1) : line).replace(/^\/+|\/+$/g, '');
      const source = body
        .split('/')
        .map((part) => (part === '**' ? '.*' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')))
        .join('/')
        .replace(/\.\*\//g, '(?:.*/)?');
      return { negate, re: new RegExp(`^${source}$`) };
    });
  return (path: string): boolean => {
    const parts = path.split('/');
    const prefixes = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    let excluded = false;
    for (const rule of rules) {
      if (rule.negate ? rule.re.test(path) : prefixes.some((p) => rule.re.test(p))) excluded = !rule.negate;
    }
    return excluded;
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === '.git') return [];
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [relative(ROOT, full)];
  });
}

describe('Docker build context', () => {
  const isIgnored = dockerIgnore(read('.dockerignore').split('\n'));
  const context = walk(ROOT).filter((file) => !isIgnored(file));
  const copies = read('Dockerfile')
    .split('\n')
    .filter((line) => /^COPY /.test(line) && !line.includes('--from='))
    .flatMap((line) => line.trim().split(/\s+/).slice(1, -1));

  it('the matcher follows Docker semantics', () => {
    const m = dockerIgnore(['client/*', '!client/package.json', '**/node_modules', '**/.env']);
    expect(m('client/package.json')).toBe(false);
    expect(m('client/src/main.tsx')).toBe(true);
    expect(m('server/node_modules/x/index.js')).toBe(true);
    expect(m('server/.env')).toBe(true);
    expect(m('server/src/index.ts')).toBe(false);
  });

  it('contains every file the Dockerfile COPYs (C2)', () => {
    expect(copies).toContain('client/package.json');
    for (const source of copies) {
      expect(existsSync(join(ROOT, source)), `${source} exists in the repo`).toBe(true);
      const present = context.some((file) => file === source || file.startsWith(`${source}/`));
      expect(present, `${source} is in the Docker build context`).toBe(true);
    }
  });

  it('keeps the client source, dependencies, build output and secrets out', () => {
    expect(context.filter((f) => f.startsWith('client/'))).toEqual(['client/package.json']);
    expect(context.some((f) => /(^|\/)(node_modules|dist)\//.test(f))).toBe(false);
    expect(context.some((f) => /(^|\/)\.env(\.|$)/.test(f))).toBe(false);
    expect(context).toContain('server/src/index.ts');
    expect(context).toContain('shared/src/index.ts');
  });
});
