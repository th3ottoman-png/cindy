/**
 * Text edits for one entry of `providers.yaml`. The owner writes this file by hand, so an edit
 * touches only the lines of the entry it is about: comments, unknown fields and entries that do
 * not validate yet all stay. Layouts it cannot edit line by line (an inline `providers: [...]`)
 * return null; the caller re-parses every result before writing it.
 */

import type { ProviderFileEntry } from '@cindy/model-providers/providers-file';

export function yamlScalar(value: string): string {
  return /^[A-Za-z0-9._/:~-]+$/.test(value) ? value : JSON.stringify(value);
}

/** One list item, with `- ` at `indent`. */
export function renderProviderEntry(entry: ProviderFileEntry, indent = '  '): string[] {
  const { tools, vision, contextLength } = entry.capabilities;
  return [
    `- id: ${yamlScalar(entry.id)}`,
    `  kind: ${yamlScalar(entry.kind)}`,
    `  baseUrl: ${yamlScalar(entry.baseUrl)}`,
    ...(entry.keyEnv ? [`  keyEnv: ${yamlScalar(entry.keyEnv)}`] : []),
    '  capabilities:',
    `    tools: ${tools}`,
    `    vision: ${vision}`,
    ...(contextLength !== undefined ? [`    contextLength: ${contextLength}`] : []),
  ].map((line) => indent + line);
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
const isBlankOrComment = (line: string): boolean => /^\s*(#|$)/.test(line);
const isItem = (line: string): boolean => /^\s*-(\s|$)/.test(line);

interface ProviderList {
  /** Index of the `providers:` line, or -1 when the file has none. */
  header: number;
  /** Line ranges [start, end) of the items; comments below an item are not part of it. */
  items: Array<{ start: number; end: number }>;
  indent: string;
}

/** Null when the list is written inline. */
function findList(lines: readonly string[]): ProviderList | null {
  const header = lines.findIndex((line) => /^providers\s*:/.test(line));
  if (header === -1) return { header, items: [], indent: '  ' };
  if (!/^providers\s*:\s*(\[\s*\]\s*)?(#.*)?$/.test(lines[header]!)) return null;

  const items: ProviderList['items'] = [];
  let indent: number | null = null;
  for (let i = header + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isBlankOrComment(line)) continue;
    if (indentOf(line) === 0 && !isItem(line)) break; // next top-level key or end marker
    indent ??= indentOf(line);
    if (isItem(line) && indentOf(line) === indent) items.push({ start: i, end: i + 1 });
    else if (items.length === 0) return null;
    else items[items.length - 1]!.end = i + 1;
  }
  return { header, items, indent: ' '.repeat(indent ?? 2) };
}

/** Text after the value: ` # comment`, or nothing. */
const trailingComment = (line: string): string => /\s+#.*$/.exec(line)?.[0] ?? '';

/** Set, add or (value undefined) delete `key:` among the lines at column `column`. */
function setField(
  lines: string[],
  column: number,
  key: string,
  value: string | undefined,
  insertAt = lines.length,
): void {
  // The first key of an item shares its line with the `- `.
  const at = lines.findIndex((line, i) => {
    const text = i === 0 ? line.replace(/^(\s*)-/, '$1 ') : line;
    return indentOf(text) === column && new RegExp(`^${key}\\s*:`).test(text.trimStart());
  });
  if (at === -1) {
    if (value !== undefined) lines.splice(insertAt, 0, `${' '.repeat(column)}${key}: ${value}`);
    return;
  }
  if (value === undefined) lines.splice(at, 1);
  else lines[at] = `${lines[at]!.slice(0, column)}${key}: ${value}${trailingComment(lines[at]!)}`;
}

function editItem(item: readonly string[], prev: ProviderFileEntry | null, next: ProviderFileEntry): string[] {
  const lines = [...item];
  const column = /^\s*-\s*/.exec(lines[0]!)![0].length;
  if (prev?.kind !== next.kind) setField(lines, column, 'kind', yamlScalar(next.kind));
  if (prev?.baseUrl !== next.baseUrl) setField(lines, column, 'baseUrl', yamlScalar(next.baseUrl));
  if (prev?.keyEnv !== next.keyEnv) {
    setField(lines, column, 'keyEnv', next.keyEnv && yamlScalar(next.keyEnv));
  }

  const { tools, vision, contextLength } = next.capabilities;
  const before = prev?.capabilities;
  if (before?.tools === tools && before.vision === vision && before.contextLength === contextLength) {
    return lines;
  }
  const at = lines.findIndex((line) => indentOf(line) === column && /^\s*capabilities\s*:\s*(#.*)?$/.test(line));
  if (at === -1) {
    const length = contextLength !== undefined ? `, contextLength: ${contextLength}` : '';
    setField(lines, column, 'capabilities', `{ tools: ${tools}, vision: ${vision}${length} }`);
    return lines;
  }
  let end = at + 1;
  while (end < lines.length && (isBlankOrComment(lines[end]!) || indentOf(lines[end]!) > column)) end += 1;
  const caps = lines.slice(at + 1, end);
  const first = caps.find((line) => !isBlankOrComment(line));
  const capsColumn = first ? indentOf(first) : column + 2;
  if (before?.tools !== tools) setField(caps, capsColumn, 'tools', String(tools));
  if (before?.vision !== vision) setField(caps, capsColumn, 'vision', String(vision));
  if (before?.contextLength !== contextLength) {
    setField(caps, capsColumn, 'contextLength', contextLength === undefined ? undefined : String(contextLength));
  }
  lines.splice(at + 1, end - at - 1, ...caps);
  return lines;
}

/**
 * Edit entry number `index` of `count` (or append when `index` is -1). `next` null removes it;
 * `prev` is the entry as it validates today, null when it does not.
 */
export function editProvidersYaml(
  text: string,
  target: { index: number; count: number; prev: ProviderFileEntry | null; next: ProviderFileEntry | null },
): string | null {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const list = findList(lines);
  if (!list || list.items.length !== target.count) return null;
  const { index, prev, next } = target;

  if (index >= 0) {
    const { start, end } = list.items[index]!;
    lines.splice(start, end - start, ...(next ? editItem(lines.slice(start, end), prev, next) : []));
    // A bare `providers:` would read as null, not as an empty list.
    if (!next && target.count === 1) lines[list.header] = `providers: []${trailingComment(lines[list.header]!)}`;
  } else if (next) {
    if (list.header === -1) {
      while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
      lines.push('providers:', ...renderProviderEntry(next), '');
    } else {
      const comment = trailingComment(lines[list.header]!);
      if (target.count === 0) lines[list.header] = `providers:${comment}`;
      const at = list.items.at(-1)?.end ?? list.header + 1;
      lines.splice(at, 0, ...renderProviderEntry(next, list.indent));
    }
  }
  return lines.join(newline);
}
