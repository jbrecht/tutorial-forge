import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { access, realpath, rm } from 'node:fs/promises';
import { defaultCacheDir } from 'tutorial-forge';
import { findConfigPath, loadConfig } from './load.js';

export interface CleanCmdOptions {
  cache?: boolean;
  config?: string;
}

/**
 * The TTS cache to clear. `configured`: the config's `ttsCacheDir` (`setting` as
 * written) named it. `default`: the shared default, because the config sets no
 * `ttsCacheDir` or (`configFile` null) no config was found.
 */
export type CacheTarget =
  | { kind: 'configured'; dir: string; configFile: string; setting: string }
  | { kind: 'default'; dir: string; configFile: string | null };

/**
 * The TTS cache a render in `cwd` uses: the config's `ttsCacheDir`, resolved
 * against `cwd` as render resolves it, else the default. With no config file the
 * default is used; a config that exists but fails to load, or an explicit
 * path that doesn't exist, throws.
 */
export async function resolveCacheTarget(cwd: string, explicitConfig?: string): Promise<CacheTarget> {
  const configFile = await findConfigPath(cwd, explicitConfig);
  if (!configFile) return { kind: 'default', dir: defaultCacheDir(), configFile: null };
  let setting: string | undefined;
  try {
    setting = (await loadConfig(cwd, configFile)).ttsCacheDir;
  } catch (err) {
    throw new Error(`Couldn't load ${relative(cwd, configFile)}: ${errorMessage(err)}`);
  }
  if (setting === undefined) return { kind: 'default', dir: defaultCacheDir(), configFile };
  return { kind: 'configured', dir: resolve(cwd, setting), configFile, setting };
}

function isSameOrAncestor(dir: string, of: string): boolean {
  const rel = relative(dir, of);
  const outside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  return !outside;
}

/**
 * Throws when removing a configured cache would take the working directory or
 * the home folder with it: it is one of them, or contains one (the filesystem root does).
 */
export async function assertSafeCacheDir(
  target: Extract<CacheTarget, { kind: 'configured' }>,
  cwd: string,
  home = homedir(),
): Promise<void> {
  const real = (p: string) => realpath(p).catch(() => resolve(p));
  const [dir, realCwd, realHome] = await Promise.all([real(target.dir), real(cwd), real(home)]);
  for (const [name, path] of [
    ['the working directory', realCwd],
    ['the home folder', realHome],
  ] as const) {
    if (isSameOrAncestor(dir, path)) {
      const relation = dir === path ? 'is' : 'contains';
      throw new Error(
        `Refusing to remove the TTS cache: ttsCacheDir '${target.setting}' in ` +
          `${relative(cwd, target.configFile)} resolves to ${target.dir}, which ${relation} ${name}. ` +
          'Point ttsCacheDir at a directory used only for the TTS cache.',
      );
    }
  }
}

/** What `clean --cache` prints for the cache: whether it removed `target.dir`, and which setting chose it. */
export function cacheReport(target: CacheTarget, cwd: string, existed: boolean): string[] {
  if (target.kind === 'configured') {
    const setBy = `ttsCacheDir in ${relative(cwd, target.configFile)}`;
    return [
      existed
        ? `removed the TTS cache ${target.dir} (${setBy})`
        : `nothing to remove at ${target.dir} (TTS cache; ${setBy})`,
    ];
  }
  const what = existed
    ? `removed the default TTS cache ${target.dir}`
    : `nothing to remove at ${target.dir} (the default TTS cache)`;
  const why = target.configFile
    ? `${relative(cwd, target.configFile)} sets no ttsCacheDir`
    : 'no forge.config here: run from your project, or pass --config, to clear its ttsCacheDir';
  return [what, `  (every project shares it; ${why})`];
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const exists = (p: string) => access(p).then(() => true, () => false);

async function remove(dir: string): Promise<boolean> {
  const existed = await exists(dir);
  await rm(dir, { recursive: true, force: true });
  return existed;
}

export async function cleanCommand(opts: CleanCmdOptions): Promise<void> {
  const cwd = process.cwd();
  // Resolve and check the cache before removing anything, so a bad config removes nothing.
  let cache: CacheTarget | null = null;
  if (opts.cache) {
    try {
      cache = await resolveCacheTarget(cwd, opts.config);
      if (cache.kind === 'configured') await assertSafeCacheDir(cache, cwd);
    } catch (err) {
      throw new Error(`${errorMessage(err)}\nNothing was removed.`);
    }
  }

  const workRoot = join(cwd, '.forge');
  console.log((await remove(workRoot)) ? `removed ${workRoot}` : `nothing to remove at ${workRoot}`);
  if (!cache) return;
  for (const line of cacheReport(cache, cwd, await remove(cache.dir))) console.log(line);
}
