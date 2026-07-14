#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const result = { serverRoot: scriptRoot, report: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--server-root") result.serverRoot = path.resolve(argv[++index]);
    else if (argv[index] === "--report") result.report = path.resolve(argv[++index]);
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return result;
}

async function readDotEnv(filePath) {
  const values = {};
  let text;
  try { text = await fs.readFile(filePath, "utf8"); } catch (error) {
    if (error?.code === "ENOENT") return values;
    throw error;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(rawLine.trim());
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

function dataOf(result) {
  const structured = result.structuredContent;
  if (!structured || typeof structured !== "object" || typeof structured.summary !== "string" || !structured.data || typeof structured.data !== "object") {
    throw new Error("Tool returned malformed structuredContent.");
  }
  return structured.data;
}

function safeEnvironment(values) {
  return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => typeof value === "string" ? [[key, value]] : []));
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const serverPath = path.join(args.serverRoot, "dist", "index.js");
  await fs.access(serverPath);
  const dotEnv = await readDotEnv(path.join(args.serverRoot, ".env"));
  const apiKey = process.env.STEAM_API_KEY || dotEnv.STEAM_API_KEY;
  if (!apiKey) throw new Error("A private STEAM_API_KEY is required for the live QA run.");

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "steam-library-mcp-full-qa-"));
  const startedAt = new Date().toISOString();
  const checks = [];
  const calledTools = new Set();
  const env = safeEnvironment({
    ...process.env,
    STEAM_ENABLE_ACTIONS: "true",
    STEAM_REQUIRE_CONFIRMATION: "true",
    STEAM_ALLOW_BROWSER_OPEN: "true",
    STEAM_ALLOW_STEAM_PROTOCOL: "true",
    STEAM_ALLOW_UNINSTALL: "true",
    STEAM_ALLOW_LOCAL_NOTES: "true",
    STEAM_CACHE_DIR: path.join(tempRoot, "cache"),
    STEAM_WISHLIST_STATE_PATH: path.join(tempRoot, "wishlist-state.json"),
    STEAM_LOCAL_DB_PATH: path.join(tempRoot, "local-db.json"),
    STEAM_ACTION_LOG_PATH: path.join(tempRoot, "action-history.jsonl"),
    STEAM_WEEKLY_REPORT_PATH: path.join(tempRoot, "weekly-brief.md"),
    STEAM_TASTE_SAMPLE_SIZE: "5",
    STEAM_DISCOVERY_MAX_CANDIDATES: "8",
    STEAM_WISHLIST_METADATA_MAX_APPS: "10",
    STEAM_REQUEST_TIMEOUT_MS: "30000"
  });

  const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath], cwd: args.serverRoot, env, stderr: "pipe" });
  let childStderr = "";
  transport.stderr?.on("data", (chunk) => {
    childStderr = `${childStderr}${chunk.toString()}`.slice(-10000);
  });
  const client = new Client({ name: "steam-library-mcp-full-qa", version: "0.3.0" });

  const call = async (name, toolArgs = {}, label = name) => {
    const began = Date.now();
    calledTools.add(name);
    let result;
    const retryDelays = [15000, 30000, 60000];
    for (let attempt = 0; ; attempt += 1) {
      result = await client.callTool({ name, arguments: toolArgs }, undefined, { timeout: 180000, maxTotalTimeout: 180000 });
      const message = result.content?.find((item) => item.type === "text")?.text ?? "";
      if (!result.isError || !/HTTP 429|rate-limit/i.test(message) || attempt >= retryDelays.length) break;
      const delay = retryDelays[attempt];
      process.stdout.write(`RETRY ${label} after Steam rate limit (${delay / 1000}s)\n`);
      await wait(delay);
    }
    const serialized = JSON.stringify(result);
    if (apiKey && serialized.includes(apiKey)) throw new Error(`${label} exposed the configured Steam API key.`);
    if (result.isError) {
      const message = result.content?.find((item) => item.type === "text")?.text ?? "unknown tool error";
      throw new Error(`${label}: ${message}`);
    }
    const data = dataOf(result);
    checks.push({ label, tool: name, status: "pass", durationMs: Date.now() - began });
    process.stdout.write(`PASS ${label}\n`);
    return { result, data };
  };

  const expectError = async (name, toolArgs, pattern, label) => {
    const began = Date.now();
    calledTools.add(name);
    const result = await client.callTool({ name, arguments: toolArgs }, undefined, { timeout: 180000, maxTotalTimeout: 180000 });
    const serialized = JSON.stringify(result);
    if (apiKey && serialized.includes(apiKey)) throw new Error(`${label} exposed the configured Steam API key.`);
    const message = result.content?.find((item) => item.type === "text")?.text ?? "";
    if (!result.isError || !pattern.test(message)) throw new Error(`${label} did not return the expected safe rejection.`);
    dataOf(result);
    checks.push({ label, tool: name, status: "pass", durationMs: Date.now() - began });
    process.stdout.write(`PASS ${label}\n`);
  };

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const toolNames = listed.tools.map((tool) => tool.name).sort();
    if (toolNames.length !== 34 || new Set(toolNames).size !== 34) throw new Error(`Expected 34 unique tools, received ${toolNames.length}.`);
    checks.push({ label: "tools/list exposes 34 unique tools", tool: "tools/list", status: "pass", durationMs: 0 });
    process.stdout.write("PASS tools/list exposes 34 unique tools\n");

    const profile = await call("steam_get_profile", { forceRefresh: true });
    const vanity = dotEnv.STEAM_VANITY_NAME || "GabeN";
    await call("steam_resolve_vanity_url", { vanityName: vanity });
    const ownedResult = await call("steam_get_owned_games", { includeAppInfo: true, forceRefresh: true, limit: 50, sortBy: "playtime", sortDirection: "desc" });
    const ownedGames = Array.isArray(ownedResult.data.games) ? ownedResult.data.games : [];
    if (ownedGames.length === 0) throw new Error("The live owned-games result was empty.");

    const installedResult = await call("steam_get_installed_games", { includeOwnedMetadata: true });
    const installedGames = Array.isArray(installedResult.data.games) ? installedResult.data.games : [];
    if (installedGames.length === 0) throw new Error("No local Steam installs were detected.");
    const ownedIds = new Set(ownedGames.map((game) => game.appid));
    const installedOwned = installedGames.find((game) => ownedIds.has(game.appid)) ?? installedGames[0];
    const testGame = ownedGames.find((game) => game.appid === installedOwned.appid) ?? ownedGames[0];
    if (!Number.isSafeInteger(testGame?.appid) || !testGame?.name) throw new Error("Could not choose a safe owned game for QA.");

    await call("steam_search_library", { query: testGame.name, limit: 5, includeInstalledStatus: true });
    await call("steam_get_game", { appid: testGame.appid, includeAchievements: false, includeInstalledStatus: true });
    await call("steam_get_recently_played", { count: 10, forceRefresh: true });

    let achievementGame;
    let achievementResult;
    for (const candidate of ownedGames.slice(0, 12)) {
      calledTools.add("steam_get_achievements");
      const result = await client.callTool({ name: "steam_get_achievements", arguments: { appid: candidate.appid, includeSchema: true, revealHiddenTitles: false } }, undefined, { timeout: 180000, maxTotalTimeout: 180000 });
      if (!result.isError) {
        dataOf(result);
        achievementGame = candidate;
        achievementResult = result;
        break;
      }
    }
    if (!achievementGame || !achievementResult) throw new Error("No achievement-capable owned game was found among the top 12 candidates.");
    if (JSON.stringify(achievementResult).includes(apiKey)) throw new Error("steam_get_achievements exposed the configured Steam API key.");
    checks.push({ label: "steam_get_achievements", tool: "steam_get_achievements", status: "pass", durationMs: 0 });
    process.stdout.write("PASS steam_get_achievements\n");

    await call("steam_library_stats", { forceRefresh: false });
    await call("steam_recommend_from_library", { mood: "co-op action", availableMinutes: 90, preferUnplayed: true, preferInstalled: true, limit: 5 });
    await call("steam_get_wishlist", { limit: 10, maxMetadataApps: 10 });
    await call("steam_check_wishlist_updates", { includeNewsSignals: true, sinceDays: 8, maxNewsApps: 2, maxMetadataApps: 10, saveSnapshot: true });
    await call("steam_game_brief", { appid: testGame.appid, includeReviewSamples: 1, includeDlcDetails: true, dlcLimit: 2, forceRefresh: true });
    await call("steam_find_deals", { limit: 8, maxMetadataApps: 10 });
    await call("steam_discover_games", { includeNewGames: true, limit: 3 });
    await call("steam_storage_commander", { mode: "audit", limit: 10 }, "steam_storage_commander:audit");
    await call("steam_storage_commander", { mode: "find_large", limit: 10 }, "steam_storage_commander:find_large");
    await call("steam_storage_commander", { mode: "make_room", neededGigabytes: 1, limit: 10 }, "steam_storage_commander:make_room");
    await call("steam_storage_commander", { mode: "uninstall_plan", neededGigabytes: 1, protectedTags: ["favorite", "keep"], limit: 10 }, "steam_storage_commander:uninstall_plan");
    await call("steam_update_center", {});
    await call("steam_achievement_objectives", { appid: achievementGame.appid, revealHiddenTitles: false, forceRefresh: true }, "steam_achievement_objectives:spoilers_off");
    await call("steam_achievement_objectives", { appid: achievementGame.appid, revealHiddenTitles: true, forceRefresh: false }, "steam_achievement_objectives:spoilers_on");
    const explicitQaSteamId = process.env.STEAM_ID_64 || dotEnv.STEAM_ID_64;
    if (!explicitQaSteamId) throw new Error("STEAM_ID_64 is required for explicit-ID co-op QA.");
    const gameNight = await call("steam_plan_game_night", { friendSteamIds: [explicitQaSteamId], maxFriends: 1, minFriendsOwning: 1, limit: 5 });
    await call("steam_weekly_brief", { includeDiscovery: true, saveSnapshot: true, maxNewsApps: 2, maxMetadataApps: 10 });
    await call("steam_refresh_cache", { target: "profile" });

    await call("steam_launch_game", { appid: testGame.appid, confirmText: `LAUNCH ${testGame.appid}`, dryRun: true });
    await expectError("steam_launch_game", { appid: testGame.appid, confirmText: "WRONG", dryRun: true }, /Confirmation required/i, "steam_launch_game:wrong_confirmation_rejected");
    await call("steam_open_store_page", { appid: testGame.appid, confirmText: `OPEN STORE ${testGame.appid}`, dryRun: true });
    await call("steam_open_community_hub", { appid: testGame.appid, confirmText: `OPEN COMMUNITY ${testGame.appid}`, dryRun: true });
    await call("steam_open_achievements_page", { appid: testGame.appid, confirmText: `OPEN ACHIEVEMENTS ${testGame.appid}`, dryRun: true });
    await call("steam_open_install_flow", { appid: testGame.appid, confirmText: `INSTALL FLOW ${testGame.appid}`, dryRun: true });
    await call("steam_uninstall_game", { appid: installedOwned.appid, dryRun: true });
    await expectError("steam_uninstall_game", { appid: installedOwned.appid, confirmText: "WRONG", dryRun: false }, /Confirmation required/i, "steam_uninstall_game:wrong_confirmation_rejected");

    const selectedFriends = Array.isArray(gameNight.data.selectedFriends) ? gameNight.data.selectedFriends : [];
    if (!selectedFriends[0]?.steamid) throw new Error("Explicit-ID co-op QA returned no selected profile.");
    await call("steam_prepare_game_night_invites", { friendSteamIds: [selectedFriends[0].steamid], allowUnverifiedRecipients: true, message: "Full QA preview only; this message was not sent.", dryRun: true });
    await call("steam_open_download_manager", { dryRun: true });
    await call("steam_add_local_game_note", { appid: testGame.appid, note: "Temporary exhaustive QA note.", confirmText: `NOTE ${testGame.appid}` });
    await call("steam_set_local_backlog_status", { appid: testGame.appid, status: "revisit_later", confirmText: `SET STATUS ${testGame.appid}` });
    await call("steam_set_local_mood_tags", { appid: testGame.appid, tags: ["qa-temporary", "co-op"], confirmText: `SET TAGS ${testGame.appid}` });
    const notes = await call("steam_get_local_game_notes", { appid: testGame.appid });
    if (notes.data.localDbPath && !path.resolve(notes.data.localDbPath).startsWith(path.resolve(tempRoot))) throw new Error("Local-note QA escaped its temporary directory.");
    const history = await call("steam_action_history", { limit: 100 });
    if (!Array.isArray(history.data.records) || history.data.records.length < 10) throw new Error("Action history did not contain the expected dry-run/local QA records.");

    const missingCalls = toolNames.filter((name) => !calledTools.has(name));
    if (missingCalls.length > 0) throw new Error(`Advertised tools not called: ${missingCalls.join(", ")}`);
    const report = {
      status: "pass",
      startedAt,
      finishedAt: new Date().toISOString(),
      advertisedToolCount: toolNames.length,
      uniqueToolsCalled: calledTools.size,
      checksPassed: checks.length,
      realExternalActionsExecuted: 0,
      temporaryStateIsolated: true,
      checks
    };
    if (args.report) await fs.writeFile(args.report, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stdout.write(`FULL QA PASS: ${calledTools.size}/${toolNames.length} tools called, ${checks.length} checks passed, 0 real external actions.\n`);
  } catch (error) {
    const baseMessage = error instanceof Error ? error.message : String(error);
    const sanitizedStderr = childStderr.trim().replaceAll(apiKey, "[REDACTED]");
    throw new Error(sanitizedStderr ? `${baseMessage}\nServer stderr:\n${sanitizedStderr}` : baseMessage);
  } finally {
    await client.close().catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`FULL QA FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
