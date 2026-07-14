import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig, CachedEnvelope, CacheReadResult } from "./types.js";

function cacheFilePath(config: AppConfig, key: string): string {
  const safeKey = key.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return path.join(config.cacheDir, `${safeKey}.json`);
}

function isFresh(asOf: string, ttlHours: number, now = Date.now()): boolean {
  const then = Date.parse(asOf);
  if (!Number.isFinite(then)) return false;
  return now - then <= ttlHours * 60 * 60 * 1000;
}

export async function readCache<T>(config: AppConfig, key: string): Promise<CacheReadResult<T>> {
  const filePath = cacheFilePath(config, key);
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const envelope = JSON.parse(raw) as CachedEnvelope<T>;
    const stale = !isFresh(envelope.asOf, envelope.ttlHours);
    return { hit: true, stale, path: filePath, envelope };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { hit: false, stale: true, path: filePath };
    }
    throw error;
  }
}

export async function writeCache<T>(
  config: AppConfig,
  key: string,
  payload: T,
  source: string,
  ttlHours = config.cacheTtlHours
): Promise<CachedEnvelope<T>> {
  const envelope: CachedEnvelope<T> = {
    asOf: new Date().toISOString(),
    source,
    ttlHours,
    payload
  };
  const filePath = cacheFilePath(config, key);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
  return envelope;
}

export async function getOrSetCache<T>(
  config: AppConfig,
  key: string,
  source: string,
  forceRefresh: boolean | undefined,
  producer: () => Promise<T>,
  ttlHours = config.cacheTtlHours
): Promise<CachedEnvelope<T>> {
  if (!forceRefresh) {
    const cached = await readCache<T>(config, key);
    if (cached.hit && !cached.stale && cached.envelope) {
      return cached.envelope;
    }
  }
  const payload = await producer();
  return writeCache(config, key, payload, source, ttlHours);
}

export async function clearCacheTarget(config: AppConfig, target: string): Promise<string[]> {
  const prefixes =
    target === "all"
      ? ["owned_games", "recent", "profile", "achievements", "schema", "vanity"]
      : target === "achievements"
        ? ["achievements", "schema"]
        : [target];

  const removed: string[] = [];
  await fs.mkdir(config.cacheDir, { recursive: true });
  const files = await fs.readdir(config.cacheDir);
  await Promise.all(
    files.map(async (file) => {
      if (!file.endsWith(".json")) return;
      if (!prefixes.some((prefix) => file.startsWith(prefix))) return;
      const fullPath = path.join(config.cacheDir, file);
      await fs.rm(fullPath, { force: true });
      removed.push(fullPath);
    })
  );
  return removed.sort();
}

export const cacheInternals = { cacheFilePath, isFresh };
