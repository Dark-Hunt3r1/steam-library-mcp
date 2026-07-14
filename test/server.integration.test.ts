import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.js";
import type { AppConfig } from "../src/types.js";

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  const cacheDir = path.join(os.tmpdir(), `steam-server-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  return {
    steamApiKey: "SECRET",
    steamId64: "00000000000000000",
    includePlayedFreeGames: true,
    cacheTtlHours: 24,
    cacheDir,
    requestTimeoutMs: 5000,
    enableActions: false,
    requireConfirmation: true,
    allowBrowserOpen: true,
    allowSteamProtocol: true,
    allowUninstall: false,
    allowLaunchArgs: false,
    allowLocalNotes: true,
    actionLogPath: path.join(cacheDir, "actions.jsonl"),
    actionLogMaxBytes: 2_000_000,
    actionLogMaxBackups: 3,
    localDbPath: path.join(cacheDir, "local-db.json"),
    localDbMaxBytes: 5_000_000,
    localNotesPerGame: 200,
    localNoteMaxChars: 10_000,
    wishlistStatePath: path.join(cacheDir, "wishlist-state.json"),
    wishlistMetadataMaxApps: 100,
    storeCountry: "US",
    storeLanguage: "english",
    weeklyDiscoveryEnabled: true,
    tasteSampleSize: 30,
    discoveryMaxCandidates: 24,
    weeklyReportPath: path.join(cacheDir, "weekly-brief.md"),
    ...overrides
  };
}

test("MCP protocol hides the action surface in read-only mode", async () => {
  const server = createServer(config());
  const client = new Client({ name: "steam-library-mcp-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 21);
    assert.ok(listed.tools.some((tool) => tool.name === "steam_get_wishlist"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_check_wishlist_updates"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_weekly_brief"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_storage_commander"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_plan_game_night"));
    assert.equal(listed.tools.some((tool) => tool.name === "steam_uninstall_game"), false);
    assert.equal(listed.tools.some((tool) => tool.name === "steam_add_local_game_note"), false);
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP protocol advertises the complete confirmed action surface when enabled", async () => {
  const server = createServer(config({ enableActions: true }));
  const client = new Client({ name: "steam-library-mcp-action-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 34);
    const uninstall = listed.tools.find((tool) => tool.name === "steam_uninstall_game");
    assert.equal(uninstall?.annotations?.destructiveHint, true);
    assert.ok(listed.tools.some((tool) => tool.name === "steam_add_local_game_note"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_action_history"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_prepare_game_night_invites"));
    assert.ok(listed.tools.some((tool) => tool.name === "steam_open_download_manager"));
  } finally {
    await client.close();
    await server.close();
  }
});
