import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  addLocalGameNote,
  assertActionModeEnabled,
  getLocalGameRecord,
  makeAuditRecord,
  readActionAuditLog,
  recordActionAuditLog,
  requireConfirmation,
  steamRunUri,
  steamDownloadsUri,
  steamFriendMessageUri,
  steamUninstallUri,
  validateSteamAppId,
  validateSteamBrowserUrl,
  validateSteamUri
} from "../src/actions.js";
import type { AppConfig } from "../src/types.js";

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  const dir = path.join(os.tmpdir(), `steam-actions-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  return {
    steamApiKey: "SECRET",
    steamId64: "00000000000000000",
    includePlayedFreeGames: true,
    cacheTtlHours: 24,
    cacheDir: dir,
    requestTimeoutMs: 5000,
    enableActions: true,
    requireConfirmation: true,
    allowBrowserOpen: true,
    allowSteamProtocol: true,
    allowUninstall: false,
    allowLaunchArgs: false,
    allowLocalNotes: true,
    actionLogPath: path.join(dir, "actions.jsonl"),
    actionLogMaxBytes: 2_000_000,
    actionLogMaxBackups: 3,
    localDbPath: path.join(dir, "local-db.json"),
    localDbMaxBytes: 5_000_000,
    localNotesPerGame: 200,
    localNoteMaxChars: 10_000,
    wishlistStatePath: path.join(dir, "wishlist-state.json"),
    wishlistMetadataMaxApps: 100,
    storeCountry: "US",
    storeLanguage: "english",
    weeklyDiscoveryEnabled: true,
    tasteSampleSize: 30,
    discoveryMaxCandidates: 24,
    weeklyReportPath: path.join(dir, "weekly-brief.md"),
    ...overrides
  };
}

test("action mode disabled rejects action policy", () => {
  assert.throws(() => assertActionModeEnabled(config({ enableActions: false })), /STEAM_ENABLE_ACTIONS=true/);
});

test("wrong confirmation text rejects action", () => {
  assert.throws(() => requireConfirmation("LAUNCH 680420", "LAUNCH 123"), /Confirmation required/);
});

test("launch game dry-run URI is the safe Steam run URI", () => {
  assert.equal(steamRunUri(680420), "steam://run/680420");
});

test("uninstall URI is allowlisted and contains only the appid", () => {
  assert.equal(steamUninstallUri(680420), "steam://uninstall/680420");
  assert.equal(validateSteamUri("steam://uninstall/680420").hostname, "uninstall");
  assert.throws(() => validateSteamUri("steam://uninstall/680420/delete-everything"), /positive numeric integer/);
});

test("download and friend-message URI helpers are narrowly allowlisted", () => {
  assert.equal(steamDownloadsUri(), "steam://open/downloads");
  assert.equal(steamFriendMessageUri("00000000000000000"), "steam://friends/message/00000000000000000");
  assert.equal(validateSteamUri(steamDownloadsUri()).protocol, "steam:");
  assert.equal(validateSteamUri(steamFriendMessageUri("00000000000000000")).protocol, "steam:");
  assert.throws(() => validateSteamUri("steam://friends/add/00000000000000000"), /Only approved/);
});

test("appid validation rejects non-numeric values", () => {
  assert.throws(() => validateSteamAppId("680420"), /numeric integer/);
  assert.throws(() => validateSteamAppId(1.2), /numeric integer/);
  assert.equal(validateSteamAppId(680420), 680420);
});

test("browser URLs are allowlisted to Steam HTTPS domains", () => {
  assert.equal(validateSteamBrowserUrl("https://store.steampowered.com/app/680420/").hostname, "store.steampowered.com");
  assert.throws(() => validateSteamBrowserUrl("https://example.com/app/680420/"), /Steam-owned domains/);
  assert.throws(() => validateSteamBrowserUrl("http://store.steampowered.com/app/680420/"), /HTTPS/);
});

test("local notes write and read only the MCP local database", async () => {
  const cfg = config();
  const record = await addLocalGameNote(cfg, 680420, "Try expeditions for a one-hour session.", "OUTRIDERS");
  assert.equal(record.notes.length, 1);
  const readBack = await getLocalGameRecord(cfg, 680420);
  assert.equal(readBack?.notes[0]?.note, "Try expeditions for a one-hour session.");
  const raw = await fs.readFile(cfg.localDbPath, "utf8");
  assert.match(raw, /OUTRIDERS/);
  const files = await fs.readdir(path.dirname(cfg.localDbPath));
  assert.equal(files.some((name) => name.endsWith(".tmp")), false);
});

test("local notes enforce per-note, per-game, and database size bounds", async () => {
  const characterCfg = config({ localNoteMaxChars: 5 });
  await assert.rejects(() => addLocalGameNote(characterCfg, 1, "123456"), /LOCAL_NOTE_MAX_CHARS/);

  const countCfg = config({ localNotesPerGame: 1 });
  await addLocalGameNote(countCfg, 1, "first");
  await assert.rejects(() => addLocalGameNote(countCfg, 1, "second"), /LOCAL_NOTES_PER_GAME/);

  const sizeCfg = config({ localDbMaxBytes: 100 });
  await assert.rejects(() => addLocalGameNote(sizeCfg, 1, "a note large enough to exceed a tiny database limit"), /LOCAL_DB_MAX_BYTES/);
  assert.equal(await fs.stat(sizeCfg.localDbPath).then(() => true, () => false), false);
});

test("audit log records actions", async () => {
  const cfg = config();
  await recordActionAuditLog(
    cfg,
    makeAuditRecord({
      action: "steam_launch_game",
      appid: 680420,
      dryRun: true,
      status: "dry_run",
      message: "Dry run"
    })
  );
  const records = await readActionAuditLog(cfg, 10);
  assert.equal(records[0]?.action, "steam_launch_game");
  assert.equal(records[0]?.status, "dry_run");
});

test("audit log rotates within configured size and backup bounds", async () => {
  const cfg = config({ actionLogMaxBytes: 400, actionLogMaxBackups: 2 });
  for (const action of ["first", "second", "third"]) {
    await recordActionAuditLog(
      cfg,
      makeAuditRecord({
        action,
        status: "success",
        message: action.repeat(40)
      })
    );
  }
  assert.equal(await fs.stat(`${cfg.actionLogPath}.1`).then(() => true, () => false), true);
  assert.equal(await fs.stat(`${cfg.actionLogPath}.2`).then(() => true, () => false), true);
  assert.equal(await fs.stat(`${cfg.actionLogPath}.3`).then(() => true, () => false), false);
  const records = await readActionAuditLog(cfg, 10);
  assert.deepEqual(records.map((record) => record.action), ["third", "second", "first"]);
});

test("action tools do not expose purchase, trade, message, or account-modification behavior", async () => {
  const source = await fs.readFile(path.join(process.cwd(), "src", "index.ts"), "utf8");
  const registerToolNames = [...new Set([...source.matchAll(/["'](steam_[a-z_]+)["']/g)].map((match) => match[1]))];
  assert.ok(registerToolNames.length >= 20, `found ${registerToolNames.length} steam tool names`);
  for (const forbidden of ["purchase", "buy", "trade", "message", "account", "password", "cookie"]) {
    assert.equal(registerToolNames.some((name) => name?.includes(forbidden)), false, `forbidden tool token: ${forbidden}`);
  }
});
