import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  loadProvidersFile,
  parseProvidersYaml,
  removeProviderFromFile,
  upsertProviderInFile,
} from '../providers-file.js';

const GOOD = `
providers:
  - id: ollama-local
    kind: ollama
    baseUrl: http://127.0.0.1:11434/
    capabilities: { tools: true, vision: false, contextLength: 32768 }
  - id: deepseek
    kind: openai-compatible
    baseUrl: https://api.deepseek.com/v1
    keyEnv: DEEPSEEK_API_KEY
    capabilities: { tools: true }
`;

describe('parseProvidersYaml', () => {
  it('parses local and API endpoints, normalising the URL and flagging loopback hosts', () => {
    const { providers, issues } = parseProvidersYaml(GOOD);
    expect(issues).toEqual([]);
    expect(providers).toEqual([
      {
        id: 'ollama-local',
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        capabilities: { tools: true, vision: false, contextLength: 32768 },
        local: true,
      },
      {
        id: 'deepseek',
        kind: 'openai-compatible',
        baseUrl: 'https://api.deepseek.com/v1',
        keyEnv: 'DEEPSEEK_API_KEY',
        capabilities: { tools: true, vision: false },
        local: false,
      },
    ]);
  });

  const BAD = (lines: string): string =>
    `providers:\n  - {id: ok, kind: ollama, baseUrl: "http://localhost:11434"}\n  - id: bad\n${lines
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n')}\n`;
  const API = 'kind: openai-compatible\nbaseUrl: https://x.example';

  it.each([
    ['a key pasted into keyEnv', `${API}\nkeyEnv: sk-abcdef1234567890`, 'NAME of an environment variable'],
    ['a lowercase keyEnv', `${API}\nkeyEnv: my_key`, 'NAME of an environment variable'],
    ['an apiKey field', `${API}\napiKey: abc`, '"apiKey" is not allowed'],
    ['credentials in the URL', 'kind: ollama\nbaseUrl: http://u:p@host:1', 'must not contain credentials'],
    ['a non-http URL', 'kind: ollama\nbaseUrl: ftp://host', 'http or https'],
    ['a missing URL', 'kind: ollama', '"baseUrl" is required'],
    ['an unknown kind', 'kind: gpt\nbaseUrl: http://h:1', '"kind" must be one of'],
    ['a bad context length', `${API}\ncapabilities: { contextLength: -5 }`, 'positive integer'],
    ['a non-boolean flag', `${API}\ncapabilities: { tools: maybe }`, 'true or false'],
  ])('rejects %s without dropping the other entries', (_label, lines, fragment) => {
    const { providers, issues } = parseProvidersYaml(BAD(lines));
    expect(providers.map((p) => p.id)).toEqual(['ok']);
    expect(issues).toHaveLength(1);
    expect(issues[0].entry).toBe('bad');
    expect(issues[0].message).toContain(fragment);
  });

  it('flags duplicate ids and bad ids', () => {
    const { providers, issues } = parseProvidersYaml(
      'providers:\n  - {id: a, kind: ollama, baseUrl: "http://h:1"}\n  - {id: a, kind: ollama, baseUrl: "http://h:2"}\n  - {id: "Bad Id", kind: ollama, baseUrl: "http://h:3"}\n',
    );
    expect(providers.map((p) => p.id)).toEqual(['a']);
    expect(issues.map((i) => i.message)).toEqual([expect.stringContaining('duplicate id'), expect.stringContaining('"id" must be')]);
  });

  it('reports broken YAML and a wrong top level as file-level issues', () => {
    expect(parseProvidersYaml('providers: [unclosed').issues[0].message).toContain('invalid YAML');
    expect(parseProvidersYaml('- just\n- a list').issues[0].entry).toBe('(file)');
  });

  it('treats an empty file as an empty registry', () => {
    expect(parseProvidersYaml('')).toEqual({ providers: [], issues: [] });
  });
});

describe('loadProvidersFile', () => {
  it('returns an empty registry for a missing file and reads an existing one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-'));
    try {
      const file = path.join(dir, 'providers.yaml');
      expect(loadProvidersFile(file)).toEqual({ providers: [], issues: [] });
      fs.writeFileSync(file, GOOD);
      expect(loadProvidersFile(file).providers.map((p) => p.id)).toEqual(['ollama-local', 'deepseek']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('upsertProviderInFile & removeProviderFromFile', () => {
  it('adds, updates, and removes providers atomically without leaving tmp files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-rw-'));
    try {
      const file = path.join(dir, 'nested', 'providers.yaml');
      const added = upsertProviderInFile(file, {
        id: 'tokenhub',
        kind: 'openai-compatible',
        baseUrl: 'https://tokenhub.example/v1/',
        keyEnv: 'TOKENHUB_API_KEY',
        capabilities: { tools: true, vision: false, contextLength: 131072 },
      });
      expect(added.issues).toEqual([]);
      expect(added.providers).toEqual([
        {
          id: 'tokenhub',
          kind: 'openai-compatible',
          baseUrl: 'https://tokenhub.example/v1',
          keyEnv: 'TOKENHUB_API_KEY',
          capabilities: { tools: true, vision: false, contextLength: 131072 },
          local: false,
        },
      ]);

      const updated = upsertProviderInFile(file, {
        id: 'tokenhub',
        kind: 'openai-compatible',
        baseUrl: 'https://tokenhub-2.example/v1',
        keyEnv: 'TOKENHUB_API_KEY',
        capabilities: { tools: true, vision: true },
      });
      expect(updated.issues).toEqual([]);
      expect(updated.providers).toHaveLength(1);
      expect(updated.providers[0]!.baseUrl).toBe('https://tokenhub-2.example/v1');
      expect(updated.providers[0]!.capabilities.vision).toBe(true);

      const removed = removeProviderFromFile(file, 'tokenhub');
      expect(removed.issues).toEqual([]);
      expect(removed.providers).toEqual([]);

      const leftover = fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'));
      expect(leftover).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid entries (e.g. raw apiKey) without modifying the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-bad-'));
    try {
      const file = path.join(dir, 'providers.yaml');
      fs.writeFileSync(file, GOOD);
      const before = fs.readFileSync(file, 'utf8');
      const res = upsertProviderInFile(file, {
        id: 'bad-one',
        kind: 'openai-compatible',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-secret',
      });
      expect(res.issues.length).toBeGreaterThan(0);
      expect(res.providers.map((p) => p.id)).toEqual(['ollama-local', 'deepseek']);
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('saving one provider leaves the rest of the file alone', () => {
  const HAND_WRITTEN = `# my own note at the top
version: 1
providers:
  # the good one
  - id: good
    kind: openai-compatible
    baseUrl: https://good.example/v1 # EU region
    # paid plan, renews in March
    keyEnv: GOOD_API_KEY
    label: Work account
    capabilities: { tools: true, vision: false }

  # still fixing this one
  - id: typo-entry
    kind: openai-compatable
    baseUrl: https://typo.example/v1
  - id: last
    kind: ollama
    baseUrl: http://127.0.0.1:11434
    capabilities:
      tools: true # needed for agents
      vision: false
# the end
`;
  const NEW_ENTRY = {
    id: 'new',
    kind: 'openai-compatible',
    baseUrl: 'https://new.example/v1',
    keyEnv: 'NEW_API_KEY',
    capabilities: { tools: true, vision: false, contextLength: 1000 },
  };

  function withFile(text: string, run: (file: string, read: () => string) => void): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-keep-'));
    try {
      const file = path.join(dir, 'providers.yaml');
      fs.writeFileSync(file, text);
      run(file, () => fs.readFileSync(file, 'utf8'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const linesOf = (text: string) => text.split('\n');

  it('adds a provider after the last one and keeps every existing line', () => {
    withFile(HAND_WRITTEN, (file, read) => {
      const res = upsertProviderInFile(file, NEW_ENTRY);
      expect(res.issues).toEqual([]);
      expect(res.providers.map((p) => p.id)).toEqual(['good', 'last', 'new']);
      const added = linesOf(read()).filter((line) => !linesOf(HAND_WRITTEN).includes(line));
      expect(added).toEqual([
        '  - id: new',
        '    baseUrl: https://new.example/v1',
        '    keyEnv: NEW_API_KEY',
        '      tools: true',
        '      contextLength: 1000',
      ]);
      let at = -1;
      for (const line of linesOf(HAND_WRITTEN)) {
        at = linesOf(read()).indexOf(line, line === '' ? 0 : at + 1);
        expect(at).toBeGreaterThanOrEqual(0);
      }
      // The file's own problem is still there to be shown, not silently deleted.
      expect(loadProvidersFile(file).issues.map((i) => i.entry)).toEqual(['typo-entry']);
    });
  });

  it('changes only the edited fields of a provider', () => {
    withFile(HAND_WRITTEN, (file, read) => {
      const res = upsertProviderInFile(file, {
        id: 'good',
        kind: 'openai-compatible',
        baseUrl: 'https://good-2.example/v1',
        keyEnv: 'GOOD_API_KEY',
        capabilities: { tools: true, vision: false },
      });
      expect(res.issues).toEqual([]);
      expect(read()).toBe(HAND_WRITTEN.replace('https://good.example/v1 #', 'https://good-2.example/v1 #'));
    });
  });

  it('edits capabilities in both layouts, and adds or drops the key name', () => {
    withFile(HAND_WRITTEN, (file, read) => {
      upsertProviderInFile(file, {
        id: 'good',
        kind: 'openai-compatible',
        baseUrl: 'https://good.example/v1',
        capabilities: { tools: true, vision: true },
      });
      upsertProviderInFile(file, {
        id: 'last',
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        keyEnv: 'LAST_KEY',
        capabilities: { tools: false, vision: false, contextLength: 4096 },
      });
      const { providers } = loadProvidersFile(file);
      expect(providers.find((p) => p.id === 'good')).toMatchObject({
        capabilities: { tools: true, vision: true },
      });
      expect(providers.find((p) => p.id === 'good')).not.toHaveProperty('keyEnv');
      expect(providers.find((p) => p.id === 'last')).toMatchObject({
        keyEnv: 'LAST_KEY',
        capabilities: { tools: false, vision: false, contextLength: 4096 },
      });
      for (const kept of ['# paid plan, renews in March', 'label: Work account', 'tools: false # needed for agents', 'id: typo-entry']) {
        expect(read()).toContain(kept);
      }
    });
  });

  it('removes one provider and keeps the rest, comments included', () => {
    withFile(HAND_WRITTEN, (file, read) => {
      const res = removeProviderFromFile(file, 'last');
      expect(res.issues).toEqual([]);
      expect(read()).toBe(
        HAND_WRITTEN.replace(/ {2}- id: last\n[\s\S]*vision: false\n(?=# the end)/, ''),
      );
    });
  });

  it('empties the list and fills it again', () => {
    withFile('# mine\nproviders:\n- id: only\n  kind: ollama\n  baseUrl: http://127.0.0.1:11434\n', (file, read) => {
      expect(removeProviderFromFile(file, 'only').issues).toEqual([]);
      expect(loadProvidersFile(file)).toEqual({ providers: [], issues: [] });
      expect(upsertProviderInFile(file, NEW_ENTRY).providers.map((p) => p.id)).toEqual(['new']);
      expect(read()).toContain('# mine');
    });
  });

  it('keeps Windows line endings and the file mode', () => {
    withFile(HAND_WRITTEN.replace(/\n/g, '\r\n'), (file, read) => {
      fs.chmodSync(file, 0o600);
      expect(upsertProviderInFile(file, NEW_ENTRY).issues).toEqual([]);
      expect(read().replace(/\r\n/g, '')).not.toContain('\n');
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    });
  });

  it('refuses, and writes nothing, when it cannot edit the layout safely', () => {
    const inline = 'providers: [{ id: good, kind: ollama, baseUrl: "http://127.0.0.1:11434" }] # mine\n';
    withFile(inline, (file, read) => {
      const saved = upsertProviderInFile(file, NEW_ENTRY);
      expect(saved.issues[0]?.message).toContain('by hand');
      expect(saved.providers.map((p) => p.id)).toEqual(['good']);
      expect(removeProviderFromFile(file, 'good').issues).toHaveLength(1);
      expect(read()).toBe(inline);
    });
  });
});
