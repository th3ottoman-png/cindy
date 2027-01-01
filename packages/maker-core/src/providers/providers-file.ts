/**
 * Read `~/.cindy-harness/providers.yaml` (ROADMAP 2.1a). YAML is parsed with the `gray-matter`
 * dependency maker-core already has (a bare YAML document is valid frontmatter), and the
 * result is validated by the pure `@cindy/model-providers/providers-file` checks.
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import matter from 'gray-matter';
import {
  parseProvidersFile,
  type ProviderFileEntry,
  type ProviderFileResult,
} from '@cindy/model-providers/providers-file';

import { editProvidersYaml } from './providers-yaml-edit.js';

export type { ProviderFileEntry, ProviderFileIssue, ProviderFileResult } from '@cindy/model-providers/providers-file';

/** Throws on a syntax error. */
function readYaml(text: string): unknown {
  const clean = text
    .replace(/^\uFEFF?---[ \t]*\r?\n/, '')
    .replace(/\r?\n(?:---|\.\.\.)[ \t]*\s*$/, '');
  return matter(`---\n${clean}\n---\n`, {}).data;
}

/** Parse YAML text. A syntax error is returned as a file-level issue, never thrown. */
export function parseProvidersYaml(text: string): ProviderFileResult {
  let doc: unknown;
  try {
    doc = readYaml(text);
  } catch (error) {
    return { providers: [], issues: [{ entry: '(file)', message: `invalid YAML: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  return parseProvidersFile(doc);
}

/** Load the registry file. A missing file is an empty registry (not an error). */
export function loadProvidersFile(file: string): ProviderFileResult {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { providers: [], issues: [] };
    return { providers: [], issues: [{ entry: '(file)', message: `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  return parseProvidersYaml(text);
}

function writeFileAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Follow a symlink (the owner may keep the file in a git checkout) and keep the file's mode.
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : undefined;
  const tmp = path.join(path.dirname(target), `.providers.yaml.${randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, content, 'utf8');
  if (mode !== undefined) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, target);
}

const HEADER = [
  '# ~/.cindy-harness/providers.yaml — endpoint registry (ROADMAP 2.1a schema).',
  '# keyEnv is the NAME of an environment variable, never the key itself.',
  '',
].join('\n');

/** The entry fields this module writes; everything else in an entry belongs to the owner. */
const MANAGED = new Set(['kind', 'baseUrl', 'keyEnv', 'capabilities']);
const unmanaged = (raw: unknown): unknown =>
  raw && typeof raw === 'object'
    ? Object.fromEntries(Object.entries(raw).filter(([key]) => !MANAGED.has(key)))
    : raw;

/**
 * Write one change (`next` null removes the entry). The new text is parsed again first and must
 * differ from the old one in exactly this entry; otherwise nothing is written.
 */
function changeProvider(file: string, id: string, next: ProviderFileEntry | null): ProviderFileResult {
  const existing = loadProvidersFile(file);
  const fileIssue = existing.issues.find((issue) => issue.entry === '(file)');
  if (fileIssue) return { providers: existing.providers, issues: [fileIssue] };

  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : HEADER;
  const doc = (readYaml(text) ?? {}) as Record<string, unknown>;
  const raw = (doc.providers ?? []) as unknown[];
  const isTarget = (item: unknown): boolean =>
    typeof (item as { id?: unknown } | null)?.id === 'string' && (item as { id: string }).id.trim() === id;
  const validAlone = (item: unknown): ProviderFileEntry | null =>
    parseProvidersFile({ providers: [item] }).providers[0] ?? null;
  // With duplicate ids the first valid one is the entry in use.
  let index = raw.findIndex((item) => isTarget(item) && validAlone(item) !== null);
  if (index === -1) index = raw.findIndex(isTarget);
  if (index === -1 && !next) return { providers: existing.providers, issues: [] };

  const edited = editProvidersYaml(text, {
    index,
    count: raw.length,
    prev: index === -1 ? null : validAlone(raw[index]),
    next,
  });
  const at = index === -1 ? raw.length : index;
  const expected = raw.map((item, i) => (i === at ? unmanaged(item) : item));
  if (!next) expected.splice(at, 1);
  else if (index === -1) expected.push({ id });

  let ok = false;
  if (edited !== null) {
    try {
      const after = (readYaml(edited) ?? {}) as Record<string, unknown>;
      const items = (after.providers ?? []) as unknown[];
      ok =
        isDeepStrictEqual({ ...after, providers: null }, { ...doc, providers: null }) &&
        isDeepStrictEqual(items.map((item, i) => (next && i === at ? unmanaged(item) : item)), expected) &&
        (!next || isDeepStrictEqual(validAlone(items[at]), next));
    } catch {
      ok = false;
    }
  }
  if (!ok || edited === null) {
    return {
      providers: existing.providers,
      issues: [{ entry: id, message: `Not saved: this layout of providers.yaml cannot be edited safely here. Change "${id}" in ${file} by hand.` }],
    };
  }
  if (edited !== text) writeFileAtomic(file, edited);
  return { providers: loadProvidersFile(file).providers, issues: [] };
}

/**
 * Add or update one provider. Only that entry's lines change; comments, unknown fields and
 * entries that do not validate are kept. The returned `issues` are about this save alone (empty
 * when it worked); `loadProvidersFile` reports the problems of the rest of the file.
 */
export function upsertProviderInFile(file: string, rawEntry: unknown): ProviderFileResult {
  const validated = parseProvidersFile({ providers: [rawEntry] });
  const next = validated.providers[0];
  if (!next) return { providers: loadProvidersFile(file).providers, issues: validated.issues };
  return changeProvider(file, next.id, next);
}

/** Remove one provider by id, with the same guarantees as `upsertProviderInFile`. */
export function removeProviderFromFile(file: string, id: string): ProviderFileResult {
  return changeProvider(file, id.trim(), null);
}
