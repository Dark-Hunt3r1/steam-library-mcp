import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type { ActionAuditRecord, AppConfig, BacklogStatus, LocalDb, LocalGameRecord } from "./types.js";

const EMPTY_DB: LocalDb = { version: 1, games: {} };

export function assertActionModeEnabled(config: AppConfig): void {
  if (!config.enableActions) {
    throw new Error("Action tools are disabled. Set STEAM_ENABLE_ACTIONS=true to enable confirmed local actions.");
  }
}

export function validateSteamAppId(appid: unknown): number {
  if (typeof appid !== "number" || !Number.isSafeInteger(appid) || appid <= 0) {
    throw new Error("Steam appid must be a positive numeric integer.");
  }
  return appid;
}

export function requireConfirmation(expected: string, actual: string | undefined): void {
  if (actual !== expected) {
    throw new Error(`Confirmation required. Expected exact confirmText: ${expected}`);
  }
}

function isSteamDomain(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "steampowered.com" ||
    normalized.endsWith(".steampowered.com") ||
    normalized === "steamcommunity.com" ||
    normalized.endsWith(".steamcommunity.com")
  );
}

export function validateSteamBrowserUrl(url: string): URL {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !isSteamDomain(parsed.hostname)) {
    throw new Error("Only HTTPS URLs on Steam-owned domains are allowed.");
  }
  return parsed;
}

export function validateSteamUri(uri: string): URL {
  const parsed = new URL(uri);
  if (parsed.protocol !== "steam:") {
    throw new Error("Only steam:// protocol URIs are allowed.");
  }
  const command = parsed.hostname.toLowerCase();
  const target = parsed.pathname.replace(/^\//, "");
  if (command === "run" || command === "install" || command === "uninstall") {
    validateSteamAppId(Number(target));
    return parsed;
  }
  if (command === "open" && target.toLowerCase() === "downloads") return parsed;
  if (command === "friends" && /^message\/\d{17}$/.test(target)) return parsed;
  throw new Error("Only approved Steam run/install/uninstall, Downloads, and friend-message URIs are allowed.");
}

function openerCommand(target: string): { command: string; args: string[] } {
  if (process.platform === "win32") {
    return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", target] };
  }
  if (process.platform === "darwin") {
    return { command: "open", args: [target] };
  }
  return { command: "xdg-open", args: [target] };
}

function openTarget(target: string): Promise<void> {
  const { command, args } = openerCommand(target);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  validateSteamBrowserUrl(url);
  await openTarget(url);
}

export async function openSteamUri(uri: string): Promise<void> {
  validateSteamUri(uri);
  await openTarget(uri);
}

export function makeAuditRecord(input: Omit<ActionAuditRecord, "id" | "at">): ActionAuditRecord {
  return {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...input
  };
}

export async function recordActionAuditLog(config: AppConfig, action: ActionAuditRecord): Promise<void> {
  await fs.mkdir(path.dirname(config.actionLogPath), { recursive: true });
  const line = `${JSON.stringify(action)}\n`;
  const lineBytes = Buffer.byteLength(line, "utf8");
  if (lineBytes > config.actionLogMaxBytes) {
    throw new Error(`Action audit record exceeds STEAM_ACTION_LOG_MAX_BYTES (${config.actionLogMaxBytes}).`);
  }
  let currentBytes = 0;
  try {
    currentBytes = (await fs.stat(config.actionLogPath)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (currentBytes + lineBytes > config.actionLogMaxBytes) {
    await rotateActionAuditLog(config);
  }
  await fs.appendFile(config.actionLogPath, line, "utf8");
}

export async function readActionAuditLog(config: AppConfig, limit = 20): Promise<ActionAuditRecord[]> {
  const paths = [
    ...Array.from({ length: Math.max(0, config.actionLogMaxBackups) }, (_, index) => `${config.actionLogPath}.${config.actionLogMaxBackups - index}`),
    config.actionLogPath
  ];
  const records: ActionAuditRecord[] = [];
  for (const filePath of paths) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      records.push(...raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as ActionAuditRecord));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return records.slice(-Math.max(1, Math.min(limit, 200))).reverse();
}

async function rotateActionAuditLog(config: AppConfig): Promise<void> {
  const backups = Math.max(0, Math.floor(config.actionLogMaxBackups));
  if (backups === 0) {
    await fs.rm(config.actionLogPath, { force: true });
    return;
  }
  await fs.rm(`${config.actionLogPath}.${backups}`, { force: true });
  for (let index = backups - 1; index >= 1; index -= 1) {
    try {
      await fs.rename(`${config.actionLogPath}.${index}`, `${config.actionLogPath}.${index + 1}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  try {
    await fs.rename(config.actionLogPath, `${config.actionLogPath}.1`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function readLocalDb(config: AppConfig): Promise<LocalDb> {
  try {
    const raw = await fs.readFile(config.localDbPath, "utf8");
    const parsed = JSON.parse(raw) as LocalDb;
    return parsed.version === 1 && parsed.games ? parsed : EMPTY_DB;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, games: {} };
    throw error;
  }
}

async function writeLocalDb(config: AppConfig, db: LocalDb): Promise<void> {
  await fs.mkdir(path.dirname(config.localDbPath), { recursive: true });
  const serialized = `${JSON.stringify(db, null, 2)}\n`;
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > config.localDbMaxBytes) {
    throw new Error(`Local notes database would exceed STEAM_LOCAL_DB_MAX_BYTES (${config.localDbMaxBytes}).`);
  }
  const tempPath = `${config.localDbPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempPath, serialized, "utf8");
    await fs.rename(tempPath, config.localDbPath);
  } finally {
    await fs.rm(tempPath, { force: true });
  }
}

function getOrCreateRecord(db: LocalDb, appid: number, name?: string): LocalGameRecord {
  const key = String(appid);
  const existing = db.games[key];
  if (existing) {
    if (name && !existing.name) existing.name = name;
    return existing;
  }
  const created: LocalGameRecord = {
    appid,
    name,
    notes: [],
    moodTags: [],
    updatedAt: new Date().toISOString()
  };
  db.games[key] = created;
  return created;
}

export async function addLocalGameNote(config: AppConfig, appid: number, note: string, name?: string): Promise<LocalGameRecord> {
  if (!config.allowLocalNotes) throw new Error("Local notes are disabled by STEAM_ALLOW_LOCAL_NOTES=false.");
  const trimmed = note.trim();
  if (!trimmed) throw new Error("Note cannot be empty.");
  if (trimmed.length > config.localNoteMaxChars) {
    throw new Error(`Note exceeds STEAM_LOCAL_NOTE_MAX_CHARS (${config.localNoteMaxChars}).`);
  }
  const db = await readLocalDb(config);
  const record = getOrCreateRecord(db, validateSteamAppId(appid), name);
  if (record.notes.length >= config.localNotesPerGame) {
    throw new Error(`Game already has the STEAM_LOCAL_NOTES_PER_GAME limit of ${config.localNotesPerGame} notes.`);
  }
  record.notes.push({ id: crypto.randomUUID(), note: trimmed, createdAt: new Date().toISOString() });
  record.updatedAt = new Date().toISOString();
  await writeLocalDb(config, db);
  return record;
}

export async function setLocalBacklogStatus(config: AppConfig, appid: number, status: BacklogStatus, name?: string): Promise<LocalGameRecord> {
  if (!config.allowLocalNotes) throw new Error("Local notes/backlog are disabled by STEAM_ALLOW_LOCAL_NOTES=false.");
  const db = await readLocalDb(config);
  const record = getOrCreateRecord(db, validateSteamAppId(appid), name);
  record.backlogStatus = status;
  record.updatedAt = new Date().toISOString();
  await writeLocalDb(config, db);
  return record;
}

export async function setLocalMoodTags(config: AppConfig, appid: number, tags: string[], name?: string): Promise<LocalGameRecord> {
  if (!config.allowLocalNotes) throw new Error("Local notes/tags are disabled by STEAM_ALLOW_LOCAL_NOTES=false.");
  const cleaned = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].slice(0, 50);
  const db = await readLocalDb(config);
  const record = getOrCreateRecord(db, validateSteamAppId(appid), name);
  record.moodTags = cleaned;
  record.updatedAt = new Date().toISOString();
  await writeLocalDb(config, db);
  return record;
}

export async function getLocalGameRecord(config: AppConfig, appid: number): Promise<LocalGameRecord | undefined> {
  const db = await readLocalDb(config);
  return db.games[String(validateSteamAppId(appid))];
}

export function steamStoreUrl(appid: number): string {
  return `https://store.steampowered.com/app/${validateSteamAppId(appid)}/`;
}

export function steamCommunityHubUrl(appid: number): string {
  return `https://steamcommunity.com/app/${validateSteamAppId(appid)}`;
}

export function steamAchievementsUrl(steamid: string, appid: number): string {
  return `https://steamcommunity.com/profiles/${encodeURIComponent(steamid)}/stats/${validateSteamAppId(appid)}/achievements`;
}

export function steamRunUri(appid: number): string {
  return `steam://run/${validateSteamAppId(appid)}`;
}

export function steamInstallUri(appid: number): string {
  return `steam://install/${validateSteamAppId(appid)}`;
}

export function steamUninstallUri(appid: number): string {
  return `steam://uninstall/${validateSteamAppId(appid)}`;
}

export function steamDownloadsUri(): string {
  return "steam://open/downloads";
}

export function steamFriendMessageUri(steamid: string): string {
  if (!/^\d{17}$/.test(steamid)) throw new Error("Friend SteamID64 must be a 17-digit value.");
  return `steam://friends/message/${steamid}`;
}
