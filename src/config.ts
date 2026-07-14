import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppConfig } from "./types.js";

function optionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseBoolean(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") return defaultValue;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function parsePositiveNumber(value: string | undefined, defaultValue: number): number {
  if (value === undefined || value.trim() === "") return defaultValue;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

export function loadDotEnvFile(env: NodeJS.ProcessEnv = process.env, filePath = path.join(process.cwd(), ".env")): void {
  if (!fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    if (!key) continue;
    let value = match[2]?.trim() ?? "";
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}

export function defaultCacheDir(platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const home = os.homedir();
  if (platform === "win32") {
    return path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "steam-library-mcp");
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Caches", "steam-library-mcp");
  }
  return path.join(env.XDG_CACHE_HOME ?? path.join(home, ".cache"), "steam-library-mcp");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) loadDotEnvFile(env);
  const steamApiKey = optionalString(env.STEAM_API_KEY);
  const steamId64 = optionalString(env.STEAM_ID_64);

  if (!steamApiKey) {
    throw new Error("STEAM_API_KEY is required. Put it in the MCP environment, not source code.");
  }
  if (!steamId64) {
    throw new Error("STEAM_ID_64 is required. Use steam_resolve_vanity_url if you need help finding it.");
  }
  if (!/^\d{17}$/.test(steamId64)) {
    throw new Error("STEAM_ID_64 must be a 17-digit SteamID64 value.");
  }

  const cacheDir = optionalString(env.STEAM_CACHE_DIR) ?? defaultCacheDir(process.platform, env);

  return {
    steamApiKey,
    steamId64,
    steamVanityName: optionalString(env.STEAM_VANITY_NAME),
    includePlayedFreeGames: parseBoolean(env.STEAM_INCLUDE_PLAYED_FREE_GAMES, true),
    cacheTtlHours: parsePositiveNumber(env.STEAM_CACHE_TTL_HOURS, 24),
    cacheDir,
    localLibraryPath: optionalString(env.STEAM_LOCAL_LIBRARY_PATH),
    requestTimeoutMs: parsePositiveNumber(env.STEAM_REQUEST_TIMEOUT_MS, 15_000),
    enableActions: parseBoolean(env.STEAM_ENABLE_ACTIONS, false),
    requireConfirmation: parseBoolean(env.STEAM_REQUIRE_CONFIRMATION, true),
    allowBrowserOpen: parseBoolean(env.STEAM_ALLOW_BROWSER_OPEN, true),
    allowSteamProtocol: parseBoolean(env.STEAM_ALLOW_STEAM_PROTOCOL, true),
    allowUninstall: parseBoolean(env.STEAM_ALLOW_UNINSTALL, false),
    allowLaunchArgs: parseBoolean(env.STEAM_ALLOW_LAUNCH_ARGS, false),
    allowLocalNotes: parseBoolean(env.STEAM_ALLOW_LOCAL_NOTES, true),
    actionLogPath: optionalString(env.STEAM_ACTION_LOG_PATH) ?? path.join(cacheDir, "action-history.jsonl"),
    actionLogMaxBytes: Math.floor(parsePositiveNumber(env.STEAM_ACTION_LOG_MAX_BYTES, 2_000_000)),
    actionLogMaxBackups: Math.floor(parsePositiveNumber(env.STEAM_ACTION_LOG_MAX_BACKUPS, 3)),
    localDbPath: optionalString(env.STEAM_LOCAL_DB_PATH) ?? path.join(cacheDir, "local-db.json"),
    localDbMaxBytes: Math.floor(parsePositiveNumber(env.STEAM_LOCAL_DB_MAX_BYTES, 5_000_000)),
    localNotesPerGame: Math.floor(parsePositiveNumber(env.STEAM_LOCAL_NOTES_PER_GAME, 200)),
    localNoteMaxChars: Math.floor(parsePositiveNumber(env.STEAM_LOCAL_NOTE_MAX_CHARS, 10_000)),
    wishlistStatePath: optionalString(env.STEAM_WISHLIST_STATE_PATH) ?? path.join(cacheDir, "wishlist-state.json"),
    wishlistMetadataMaxApps: Math.floor(parsePositiveNumber(env.STEAM_WISHLIST_METADATA_MAX_APPS, 100)),
    storeCountry: optionalString(env.STEAM_STORE_COUNTRY) ?? "US",
    storeLanguage: optionalString(env.STEAM_STORE_LANGUAGE) ?? "english",
    weeklyDiscoveryEnabled: parseBoolean(env.STEAM_WEEKLY_DISCOVERY, true),
    tasteSampleSize: Math.floor(parsePositiveNumber(env.STEAM_TASTE_SAMPLE_SIZE, 30)),
    discoveryMaxCandidates: Math.floor(parsePositiveNumber(env.STEAM_DISCOVERY_MAX_CANDIDATES, 24)),
    weeklyReportPath: optionalString(env.STEAM_WEEKLY_REPORT_PATH) ?? path.join(cacheDir, "weekly-brief.md")
  };
}

export function redactSecrets(input: unknown, apiKey = process.env.STEAM_API_KEY): string {
  const text = input instanceof Error ? input.message : String(input);
  let redacted = text;
  if (apiKey) {
    redacted = redacted.split(apiKey).join("[REDACTED_STEAM_API_KEY]");
  }
  redacted = redacted.replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED_STEAM_API_KEY]");
  redacted = redacted.replace(/(%22key%22%3A%22)[^%]+(%22)/gi, "$1[REDACTED_STEAM_API_KEY]$2");
  redacted = redacted.replace(/("key"\s*:\s*")[^"]+(")/gi, "$1[REDACTED_STEAM_API_KEY]$2");
  return redacted;
}

export function logError(message: string, error?: unknown, apiKey = process.env.STEAM_API_KEY): void {
  const suffix = error === undefined ? "" : ` ${redactSecrets(error, apiKey)}`;
  process.stderr.write(`${message}${suffix}\n`);
}
