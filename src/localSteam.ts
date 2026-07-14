import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { InstalledGame } from "./types.js";

type VdfValue = string | VdfObject;
interface VdfObject {
  [key: string]: VdfValue;
}

function unescapeVdfString(value: string): string {
  return value.replace(/\\"/g, "\"").replace(/\\\\/g, "\\");
}

export function parseVdf(input: string): VdfObject {
  const tokens = [...input.matchAll(/"((?:\\.|[^"\\])*)"|([{}])/g)].map((match) =>
    match[1] !== undefined ? { type: "string" as const, value: unescapeVdfString(match[1]) } : { type: match[2] as "{" | "}", value: match[2] as string }
  );
  let index = 0;

  function parseObject(): VdfObject {
    const object: VdfObject = {};
    while (index < tokens.length) {
      const token = tokens[index++];
      if (!token) break;
      if (token.type === "}") break;
      if (token.type === "{") throw new Error("Invalid VDF: unexpected object start.");

      const key = token.value;
      const next = tokens[index++];
      if (!next) {
        object[key] = "";
      } else if (next.type === "string") {
        object[key] = next.value;
      } else if (next.type === "{") {
        object[key] = parseObject();
      } else {
        throw new Error("Invalid VDF: unexpected object end.");
      }
    }
    return object;
  }

  return parseObject();
}

function asObject(value: VdfValue | undefined): VdfObject | undefined {
  return typeof value === "object" && value !== null ? value : undefined;
}

function asString(value: VdfValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function commonLibraryFolderFiles(platform = process.platform, home = os.homedir()): string[] {
  if (platform === "win32") {
    return [
      "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf",
      "C:\\Program Files\\Steam\\steamapps\\libraryfolders.vdf"
    ];
  }
  if (platform === "darwin") {
    return [path.join(home, "Library", "Application Support", "Steam", "steamapps", "libraryfolders.vdf")];
  }
  return [
    path.join(home, ".steam", "steam", "steamapps", "libraryfolders.vdf"),
    path.join(home, ".local", "share", "Steam", "steamapps", "libraryfolders.vdf")
  ];
}

function normalizeLibraryPath(value: string): string {
  return value.replace(/\\\\/g, "\\");
}

export function parseLibraryFolders(vdfText: string, rootFilePath?: string): string[] {
  const parsed = parseVdf(vdfText);
  const libraryFolders = asObject(parsed.libraryfolders) ?? parsed;
  const paths = new Set<string>();

  if (rootFilePath) {
    paths.add(path.dirname(path.dirname(rootFilePath)));
  }

  for (const [key, value] of Object.entries(libraryFolders)) {
    if (!/^\d+$/.test(key)) continue;
    if (typeof value === "string") {
      paths.add(normalizeLibraryPath(value));
      continue;
    }
    const folder = asObject(value);
    const folderPath = asString(folder?.path);
    if (folderPath) paths.add(normalizeLibraryPath(folderPath));
  }

  return [...paths];
}

export function parseAppManifest(vdfText: string, manifestPath: string, libraryPath: string): InstalledGame {
  const parsed = parseVdf(vdfText);
  const appState = asObject(parsed.AppState) ?? parsed;
  const appidRaw = asString(appState.appid);
  const appid = appidRaw ? Number(appidRaw) : NaN;
  if (!Number.isSafeInteger(appid) || appid <= 0) {
    throw new Error(`Invalid appmanifest appid in ${manifestPath}.`);
  }
  const installDir = asString(appState.installdir);
  const optionalInteger = (value: VdfValue | undefined): number | undefined => {
    const text = asString(value);
    if (!text) return undefined;
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
  };
  const optionalIso = (value: number | undefined): string | undefined => value && value > 0 ? new Date(value * 1000).toISOString() : undefined;
  const lastUpdatedUnix = optionalInteger(appState.LastUpdated ?? appState.lastupdated);
  const scheduledAutoUpdateUnix = optionalInteger(appState.ScheduledAutoUpdate ?? appState.scheduledautoupdate);
  return {
    appid,
    name: asString(appState.name),
    libraryPath,
    manifestPath,
    installDir,
    installPath: installDir ? path.join(libraryPath, "steamapps", "common", installDir) : undefined,
    sizeOnDiskBytes: Number(asString(appState.SizeOnDisk) ?? asString(appState.sizeondisk)) || undefined,
    stateFlags: asString(appState.StateFlags ?? appState.stateflags),
    buildId: asString(appState.buildid ?? appState.BuildID),
    lastUpdatedUnix,
    lastUpdatedIso: optionalIso(lastUpdatedUnix),
    scheduledAutoUpdateUnix,
    scheduledAutoUpdateIso: optionalIso(scheduledAutoUpdateUnix),
    bytesToDownload: optionalInteger(appState.BytesToDownload ?? appState.bytestodownload),
    bytesDownloaded: optionalInteger(appState.BytesDownloaded ?? appState.bytesdownloaded),
    bytesToStage: optionalInteger(appState.BytesToStage ?? appState.bytestostage),
    bytesStaged: optionalInteger(appState.BytesStaged ?? appState.bytesstaged)
  };
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findLibraryFolderFiles(overridePath?: string): Promise<string[]> {
  if (overridePath) {
    const stat = await fs.stat(overridePath);
    if (stat.isDirectory()) {
      const direct = path.join(overridePath, "steamapps", "libraryfolders.vdf");
      const steamapps = path.join(overridePath, "libraryfolders.vdf");
      return (await pathExists(direct)) ? [direct] : [steamapps];
    }
    return [overridePath];
  }

  const candidates = commonLibraryFolderFiles();
  const existing: string[] = [];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) existing.push(candidate);
  }
  return existing;
}

export async function detectSteamLibraries(overridePath?: string): Promise<string[]> {
  const files = await findLibraryFolderFiles(overridePath);
  const libraries = new Set<string>();
  for (const file of files) {
    try {
      const text = await fs.readFile(file, "utf8");
      for (const libraryPath of parseLibraryFolders(text, file)) {
        libraries.add(libraryPath);
      }
    } catch {
      continue;
    }
  }
  return [...libraries].sort();
}

export async function getInstalledGames(overridePath?: string): Promise<InstalledGame[]> {
  const libraries = await detectSteamLibraries(overridePath);
  const installed: InstalledGame[] = [];
  for (const libraryPath of libraries) {
    const steamappsPath = path.join(libraryPath, "steamapps");
    let entries: string[];
    try {
      entries = await fs.readdir(steamappsPath);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!/^appmanifest_\d+\.acf$/i.test(entry)) continue;
      const manifestPath = path.join(steamappsPath, entry);
      try {
        const text = await fs.readFile(manifestPath, "utf8");
        installed.push(parseAppManifest(text, manifestPath, libraryPath));
      } catch {
        continue;
      }
    }
  }
  return installed.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.appid - b.appid);
}
