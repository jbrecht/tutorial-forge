import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, access, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertSafeCacheDir, cacheReport, cleanCommand, resolveCacheTarget } from '../src/clean.js';

const exists = (p: string) => access(p).then(() => true, () => false);

function configSource(ttsCacheDir?: string): string {
  return `export default {
  adapter: { baseURL: 'http://localhost:1', setup: async () => {} },
  tts: { cacheKey: 'test', synthesize: async () => {} },
  ${ttsCacheDir === undefined ? '' : `ttsCacheDir: ${JSON.stringify(ttsCacheDir)},`}
};
`;
}

let root: string;
let project: string;
let xdg: string;
const savedXdg = process.env.XDG_CACHE_HOME;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'forge-clean-')));
  project = join(root, 'project');
  xdg = join(root, 'xdg');
  await mkdir(project);
  process.env.XDG_CACHE_HOME = xdg;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = savedXdg;
  await rm(root, { recursive: true, force: true });
});

const defaultDir = () => join(xdg, 'tutorial-forge', 'tts');

describe('resolveCacheTarget (#99)', () => {
  it("uses the config's ttsCacheDir, resolved against the working directory", async () => {
    await writeFile(join(project, 'forge.config.mjs'), configSource('.cache/tts'));
    expect(await resolveCacheTarget(project)).toEqual({
      kind: 'configured',
      dir: join(project, '.cache/tts'),
      configFile: join(project, 'forge.config.mjs'),
      setting: '.cache/tts',
    });
  });

  it('uses the default when the config sets no ttsCacheDir', async () => {
    await writeFile(join(project, 'forge.config.mjs'), configSource());
    expect(await resolveCacheTarget(project)).toEqual({
      kind: 'default',
      dir: defaultDir(),
      configFile: join(project, 'forge.config.mjs'),
    });
  });

  it('falls back to the default when there is no config', async () => {
    expect(await resolveCacheTarget(project)).toEqual({
      kind: 'default',
      dir: defaultDir(),
      configFile: null,
    });
  });

  it('reads the config named by --config', async () => {
    await mkdir(join(project, 'conf'));
    await writeFile(join(project, 'conf', 'forge.config.mjs'), configSource('/abs/tts'));
    const target = await resolveCacheTarget(project, 'conf/forge.config.mjs');
    expect(target.dir).toBe('/abs/tts');
  });

  it("treats an empty ttsCacheDir as the working directory, where render looks for it, so the guard refuses it", async () => {
    await writeFile(join(project, 'forge.config.mjs'), configSource(''));
    const target = await resolveCacheTarget(project);
    expect(target).toMatchObject({ kind: 'configured', dir: project });
    if (target.kind !== 'configured') throw new Error('unreachable');
    await expect(assertSafeCacheDir(target, project)).rejects.toThrow(/which is the working directory/);
  });

  it('names a --config path that does not exist', async () => {
    await expect(resolveCacheTarget(project, 'nope.config.mjs')).rejects.toThrow(
      'No config at nope.config.mjs (from --config).',
    );
  });

  it('throws when a config exists but is invalid', async () => {
    await writeFile(join(project, 'forge.config.mjs'), 'export default { ttsCacheDir: 1 };\n');
    await expect(resolveCacheTarget(project)).rejects.toThrow(/^Couldn't load forge\.config\.mjs: /);
  });
});

describe('assertSafeCacheDir (#99)', () => {
  const home = () => join(root, 'home');
  const guard = (dir: string, cwd: string, homeDir: string) =>
    assertSafeCacheDir(
      { kind: 'configured', dir, setting: dir, configFile: join(cwd, 'forge.config.mjs') },
      cwd,
      homeDir,
    );

  it.each([
    ['the working directory', () => project],
    ['a parent of the working directory', () => root],
    ['the filesystem root', () => '/'],
    ['the home folder', () => home()],
  ])('refuses %s', async (_label, dir) => {
    await mkdir(home(), { recursive: true });
    await expect(guard(dir(), project, home())).rejects.toThrow(/Refusing to remove/);
  });

  it('refuses a folder that holds the project under a name starting with ".."', async () => {
    const cwd = join(root, '..proj', 'app');
    await mkdir(cwd, { recursive: true });
    await expect(guard(root, cwd, '/nonexistent-home')).rejects.toThrow(/Refusing to remove/);
  });

  it('says whether the directory is the working directory or contains it', async () => {
    await expect(guard(project, project, home())).rejects.toThrow(/which is the working directory/);
    await expect(guard(root, project, home())).rejects.toThrow(/which contains the working directory/);
  });

  it.each([
    ['a folder inside the project', () => join(project, '.cache', 'tts')],
    ['a sibling of the project', () => join(root, 'tts-cache')],
    ['a folder inside the home folder', () => join(root, 'home', '.cache', 'tts')],
  ])('allows %s', async (_label, dir) => {
    await expect(guard(dir(), project, join(root, 'home'))).resolves.toBeUndefined();
  });
});

describe('clean --cache (#99)', () => {
  async function seed(dir: string) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'line.wav'), 'x');
  }

  beforeEach(() => {
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('removes the configured ttsCacheDir, keeps the default cache, and names what it removed', async () => {
    await writeFile(join(project, 'forge.config.mjs'), configSource('.cache/tts'));
    const configured = join(project, '.cache', 'tts');
    await seed(configured);
    await seed(defaultDir());
    await seed(join(project, '.forge', 'demo'));

    await cleanCommand({ cache: true });

    expect(await exists(configured)).toBe(false);
    expect(await exists(defaultDir())).toBe(true);
    expect(await exists(join(project, '.forge'))).toBe(false);
    expect(console.log).toHaveBeenCalledWith(
      `removed the TTS cache ${configured} (ttsCacheDir in forge.config.mjs)`,
    );
  });

  it('removes the default cache and says why when there is no config', async () => {
    await seed(defaultDir());
    await cleanCommand({ cache: true });
    expect(await exists(defaultDir())).toBe(false);
    expect(console.log).toHaveBeenCalledWith(`removed the default TTS cache ${defaultDir()}`);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/every project shares it; no forge\.config here/));
  });

  it('says nothing was there rather than claiming a removal', async () => {
    await writeFile(join(project, 'forge.config.mjs'), configSource('.cache/tts'));
    await cleanCommand({ cache: true });
    expect(console.log).toHaveBeenCalledWith(`nothing to remove at ${join(project, '.forge')}`);
    expect(console.log).toHaveBeenCalledWith(
      `nothing to remove at ${join(project, '.cache', 'tts')} (TTS cache; ttsCacheDir in forge.config.mjs)`,
    );
  });

  it('removes nothing when the config fails to load', async () => {
    await writeFile(join(project, 'forge.config.mjs'), 'export default { ttsCacheDir: 1 };\n');
    await seed(join(project, '.forge', 'demo'));
    await seed(defaultDir());
    await expect(cleanCommand({ cache: true })).rejects.toThrow(/Nothing was removed\.$/);
    expect(await exists(join(project, '.forge', 'demo'))).toBe(true);
    expect(await exists(defaultDir())).toBe(true);
  });

  it('removes nothing when ttsCacheDir would take the project with it', async () => {
    await writeFile(join(project, 'forge.config.mjs'), configSource('..'));
    await seed(join(project, '.forge', 'demo'));
    await expect(cleanCommand({ cache: true })).rejects.toThrow(
      /^Refusing to remove the TTS cache: ttsCacheDir '\.\.' in forge\.config\.mjs resolves to .*, which contains the working directory\..*\nNothing was removed\.$/s,
    );
    expect(await exists(join(project, '.forge', 'demo'))).toBe(true);
    expect(await exists(join(project, 'forge.config.mjs'))).toBe(true);
  });

  it('without --cache, reads no config and leaves every cache alone', async () => {
    await writeFile(join(project, 'forge.config.mjs'), 'throw new Error("must not load");\n');
    await seed(defaultDir());
    await cleanCommand({});
    expect(await exists(defaultDir())).toBe(true);
  });
});

describe('cacheReport (#99)', () => {
  const cwd = '/p';
  it('names the config by its path from the working directory', () => {
    const t = { kind: 'configured', dir: '/c', configFile: '/p/conf/forge.config.ts', setting: '/c' } as const;
    expect(cacheReport(t, cwd, true)).toEqual(['removed the TTS cache /c (ttsCacheDir in conf/forge.config.ts)']);
  });

  it('calls the default cache the default, and says which config left it in use', () => {
    const t = { kind: 'default', dir: '/d', configFile: '/p/forge.config.ts' } as const;
    expect(cacheReport(t, cwd, true)).toEqual([
      'removed the default TTS cache /d',
      '  (every project shares it; forge.config.ts sets no ttsCacheDir)',
    ]);
    expect(cacheReport(t, cwd, false)[0]).toBe('nothing to remove at /d (the default TTS cache)');
  });
});
