import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { SteamClient, type FetchLike } from "../src/steamClient.js";
import { cacheInternals, readCache, writeCache } from "../src/cache.js";
import type { AppConfig } from "../src/types.js";

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  const cacheDir = path.join(os.tmpdir(), "steam-library-mcp-tests");
  return {
    steamApiKey: "SECRET_KEY_123",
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

test("Steam client normalizes owned game mock responses", async () => {
  const fetchImpl: FetchLike = async (url) => {
    const parsed = new URL(String(url));
    assert.match(parsed.pathname, /GetOwnedGames/);
    assert.equal(parsed.searchParams.get("key"), "SECRET_KEY_123");
    const input = JSON.parse(parsed.searchParams.get("input_json") ?? "{}") as Record<string, unknown>;
    assert.equal(input.key, undefined);
    assert.equal(input.include_appinfo, true);
    return new Response(
      JSON.stringify({
        response: {
          game_count: 1,
          games: [
            {
              appid: 680420,
              name: "OUTRIDERS",
              playtime_forever: 90,
              playtime_2weeks: 15,
              rtime_last_played: 1700000000,
              img_icon_url: "abc",
              img_logo_url: "def"
            }
          ]
        }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const games = await new SteamClient(config(), fetchImpl).getOwnedGames({ includeAppInfo: true });
  assert.equal(games[0]?.appid, 680420);
  assert.equal(games[0]?.playtimeForeverHours, 1.5);
  assert.equal(games[0]?.lastPlayedIso, "2023-11-14T22:13:20.000Z");
  assert.match(games[0]?.iconUrl ?? "", /680420\/abc\.jpg$/);
});

test("Steam client explains HTTP errors and redacts API keys", async () => {
  const fetchImpl: FetchLike = async () => new Response(JSON.stringify({ error: "denied" }), { status: 403 });
  await assert.rejects(
    () => new SteamClient(config(), fetchImpl).getOwnedGames(),
    (error) => {
      const message = (error as Error).message;
      assert.match(message, /profile privacy|game-details privacy|private-game visibility/);
      assert.doesNotMatch(message, /SECRET_KEY_123/);
      assert.match(message, /\[REDACTED_STEAM_API_KEY]/);
      return true;
    }
  );
});

test("Steam client explains rate limits", async () => {
  const fetchImpl: FetchLike = async () => new Response("{}", { status: 429 });
  await assert.rejects(
    () => new SteamClient(config(), fetchImpl).getRecentlyPlayedGames(),
    /rate-limited/
  );
});

test("Steam client batches friend summaries and preserves presence/game state", async () => {
  const fetchImpl: FetchLike = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes("GetFriendList")) {
      return new Response(JSON.stringify({ friendslist: { friends: [{ steamid: "00000000000000001", relationship: "friend", friend_since: 1700000000 }] } }), { status: 200 });
    }
    assert.match(url.pathname, /GetPlayerSummaries/);
    return new Response(JSON.stringify({ response: { players: [{ steamid: "00000000000000001", personaname: "Friend", personastate: 1, gameid: "10", gameextrainfo: "Test Game" }] } }), { status: 200 });
  };
  const friends = await new SteamClient(config(), fetchImpl).getFriendList();
  assert.equal(friends[0]?.personaName, "Friend");
  assert.equal(friends[0]?.gameAppId, 10);
  assert.equal(friends[0]?.friendSinceIso, "2023-11-14T22:13:20.000Z");
});

test("Steam client normalizes global achievement rarity", async () => {
  const fetchImpl: FetchLike = async (input) => {
    const url = new URL(String(input));
    assert.match(url.pathname, /GetGlobalAchievementPercentagesForApp/);
    assert.equal(url.searchParams.get("gameid"), "10");
    return new Response(JSON.stringify({ achievementpercentages: { achievements: [{ name: "RARE", percent: 2.5 }, { name: "COMMON", percent: 80 }] } }), { status: 200 });
  };
  const rarity = await new SteamClient(config(), fetchImpl).getGlobalAchievementPercentages(10);
  assert.deepEqual(rarity.map((item) => item.name), ["RARE", "COMMON"]);
});

test("cache TTL behavior distinguishes fresh and stale entries", async () => {
  assert.equal(cacheInternals.isFresh(new Date().toISOString(), 24), true);
  assert.equal(cacheInternals.isFresh("2000-01-01T00:00:00.000Z", 24), false);

  const cfg = config({ cacheDir: path.join(os.tmpdir(), `steam-cache-${Date.now()}`) });
  await writeCache(cfg, "owned_games_test", [{ appid: 1 }], "test", 24);
  const cached = await readCache<Array<{ appid: number }>>(cfg, "owned_games_test");
  assert.equal(cached.hit, true);
  assert.equal(cached.stale, false);
  assert.equal(cached.envelope?.payload[0]?.appid, 1);
});
