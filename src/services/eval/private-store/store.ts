/**
 * Private eval store: a local, versioned folder that holds eval data the public repo must not.
 *
 * Contents: `initStore` / `commitStore` / `tagStore` (a local-only git repo with an immutable history),
 * `writeDatasetVersion` (a dataset version plus a hashed MANIFEST), `snapshotConfig` (a content-addressed
 * copy of the configuration a run used) and `verifyStore` (re-hashes everything against the manifests).
 *
 * Notes: Plan 35 D7 (owner decision 2026-12-09): private eval data lives in a local folder, not in this
 * public repo and not in CI. The folder must be outside the repository working tree, and the store never
 * adds a git remote, so nothing is pushed anywhere. A dataset version is immutable: writing the same
 * name and version twice fails. Held-out test splits, labels, raw logs and corpus snapshots belong here.
 * It never touches a database or an LLM.
 *
 * Used by: `scripts/eval-store.ts`, `src/services/eval/private-store/call-budget.ts` (ledger location).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export const STORE_SCHEMA_VERSION = 1;
const SUBDIRS = ['datasets', 'configs', 'runs', 'budget'] as const;

export class EvalStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvalStoreError';
  }
}

export interface ManifestFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface DatasetManifest {
  readonly schemaVersion: number;
  readonly name: string;
  readonly version: string;
  readonly createdAt: string;
  /** Free-form provenance: generator and judge model IDs, prompt hashes, seed, split, source notes. */
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly files: readonly ManifestFile[];
  /** Hash over the sorted `path:sha256` lines, a single identifier for the whole version. */
  readonly datasetHash: string;
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** JSON with sorted object keys, so equal values always hash equally. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, val]) => [k, sort(val)]),
      );
    return v;
  };
  return JSON.stringify(sort(value), null, 2) + '\n';
}

function git(dir: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=recsy-eval-store', '-c', 'user.email=eval-store@localhost', ...args],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

function safeSegment(value: string, label: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) || value.includes('..'))
    throw new EvalStoreError(`${label} must be letters, digits, dot, dash or underscore: ${value}`);
  return value;
}

function safeRelative(rel: string): string {
  const normalized = path.posix.normalize(rel.replaceAll('\\', '/'));
  if (normalized.startsWith('/') || normalized.startsWith('..') || normalized === '.')
    throw new EvalStoreError(`File path escapes the dataset folder: ${rel}`);
  return normalized;
}

/** Real path of the nearest existing ancestor plus the remainder, so a not-yet-created dir resolves. */
function resolveReal(p: string): string {
  const abs = path.resolve(p);
  let current = abs;
  const rest: string[] = [];
  while (!existsSync(current)) {
    rest.unshift(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.join(realpathSync(current), ...rest);
}

/**
 * Resolve the store folder and refuse one inside the repository working tree: anything under the
 * repo could be committed to the public repository by mistake.
 */
export function resolveStoreDir(dir: string, repoRoot: string): string {
  if (!dir) throw new EvalStoreError('Set EVAL_PRIVATE_DIR to a folder outside the repository.');
  const store = resolveReal(dir);
  const root = resolveReal(repoRoot);
  const rel = path.relative(root, store);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)))
    throw new EvalStoreError(
      `Private eval store must be outside the repository (${store} is inside ${root}).`,
    );
  return store;
}

/** Create the folder layout and a local git repo. Safe to run again. */
export function initStore(dir: string, repoRoot: string, now: Date = new Date()): string {
  const store = resolveStoreDir(dir, repoRoot);
  mkdirSync(store, { recursive: true });
  const marker = path.join(store, 'STORE.json');
  if (!existsSync(path.join(store, '.git'))) git(store, ['init', '-q', '-b', 'main']);
  if (!existsSync(marker)) {
    for (const d of SUBDIRS) {
      mkdirSync(path.join(store, d), { recursive: true });
      writeFileSync(path.join(store, d, '.gitkeep'), '');
    }
    writeFileSync(
      marker,
      canonicalJson({ schemaVersion: STORE_SCHEMA_VERSION, createdAt: now.toISOString() }),
    );
    writeFileSync(
      path.join(store, 'README.md'),
      'Private RECSY eval data. Local only: never add a git remote or copy this into the public repo.\n',
    );
    // Hash stability: keep line endings exactly as written on every platform.
    writeFileSync(path.join(store, '.gitattributes'), '* -text\n');
    commitStore(store, 'chore: initialise private eval store');
  }
  return store;
}

/** Commit everything pending. Returns the commit SHA, or null when there was nothing to commit. */
export function commitStore(store: string, message: string): string | null {
  git(store, ['add', '-A']);
  if (git(store, ['status', '--porcelain']) === '') return null;
  git(store, ['commit', '-q', '-m', message]);
  return git(store, ['rev-parse', 'HEAD']);
}

export function tagStore(store: string, tag: string): void {
  git(store, ['tag', safeSegment(tag, 'tag')]);
}

export interface DatasetFile {
  readonly path: string;
  readonly content: string | Buffer;
}

/** Write an immutable dataset version with a hashed MANIFEST. */
export function writeDatasetVersion(
  store: string,
  input: {
    name: string;
    version: string;
    files: readonly DatasetFile[];
    metadata?: Record<string, unknown>;
    now?: Date;
  },
): DatasetManifest {
  const name = safeSegment(input.name, 'dataset name');
  const version = safeSegment(input.version, 'dataset version');
  const folder = path.join(store, 'datasets', name, version);
  if (existsSync(folder))
    throw new EvalStoreError(`Dataset ${name}@${version} already exists. Versions are immutable.`);
  if (input.files.length === 0)
    throw new EvalStoreError('A dataset version needs at least one file.');
  const seen = new Set<string>();
  const files: ManifestFile[] = [];
  mkdirSync(folder, { recursive: true });
  for (const f of input.files) {
    const rel = safeRelative(f.path);
    if (rel === 'MANIFEST.json' || seen.has(rel))
      throw new EvalStoreError(`Reserved or duplicate file path: ${rel}`);
    seen.add(rel);
    const abs = path.join(folder, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, f.content);
    const buf = typeof f.content === 'string' ? Buffer.from(f.content) : f.content;
    files.push({ path: rel, sha256: sha256(buf), bytes: buf.length });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const manifest: DatasetManifest = {
    schemaVersion: STORE_SCHEMA_VERSION,
    name,
    version,
    createdAt: (input.now ?? new Date()).toISOString(),
    metadata: input.metadata ?? {},
    files,
    datasetHash: sha256(files.map((f) => `${f.path}:${f.sha256}`).join('\n')),
  };
  writeFileSync(path.join(folder, 'MANIFEST.json'), canonicalJson(manifest));
  return manifest;
}

/** Save the exact configuration a run used. The file name carries its hash, so it never changes. */
export function snapshotConfig(
  store: string,
  name: string,
  config: Record<string, unknown>,
): { file: string; hash: string } {
  const text = canonicalJson(config);
  const hash = sha256(text);
  const file = path.join(
    'configs',
    `${safeSegment(name, 'config name')}-${hash.slice(0, 12)}.json`,
  );
  const abs = path.join(store, file);
  if (!existsSync(abs)) writeFileSync(abs, text);
  return { file, hash };
}

export interface VerifyProblem {
  readonly dataset: string;
  readonly path: string;
  readonly problem: 'missing' | 'hash-mismatch' | 'unlisted-file' | 'bad-dataset-hash';
}

/** Re-hash every dataset version against its manifest. */
export function verifyStore(store: string): VerifyProblem[] {
  const problems: VerifyProblem[] = [];
  const root = path.join(store, 'datasets');
  if (!existsSync(root)) return problems;
  for (const name of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const ver of readdirSync(path.join(root, name.name), { withFileTypes: true })) {
      if (!ver.isDirectory()) continue;
      const id = `${name.name}@${ver.name}`;
      const folder = path.join(root, name.name, ver.name);
      const manifestPath = path.join(folder, 'MANIFEST.json');
      if (!existsSync(manifestPath)) {
        problems.push({ dataset: id, path: 'MANIFEST.json', problem: 'missing' });
        continue;
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as DatasetManifest;
      const listed = new Set(manifest.files.map((f) => f.path));
      for (const f of manifest.files) {
        const abs = path.join(folder, f.path);
        if (!existsSync(abs)) problems.push({ dataset: id, path: f.path, problem: 'missing' });
        else if (sha256(readFileSync(abs)) !== f.sha256)
          problems.push({ dataset: id, path: f.path, problem: 'hash-mismatch' });
      }
      const expectedHash = sha256(manifest.files.map((f) => `${f.path}:${f.sha256}`).join('\n'));
      if (expectedHash !== manifest.datasetHash)
        problems.push({ dataset: id, path: 'MANIFEST.json', problem: 'bad-dataset-hash' });
      for (const rel of listFiles(folder, folder))
        if (rel !== 'MANIFEST.json' && !listed.has(rel))
          problems.push({ dataset: id, path: rel, problem: 'unlisted-file' });
    }
  }
  return problems;
}

function listFiles(base: string, dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? listFiles(base, path.join(dir, e.name))
      : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')],
  );
}
