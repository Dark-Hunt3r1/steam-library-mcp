import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fetchStoreAppDetails, fetchStoreReviews, type StoreFetchLike } from "../src/store.js";
import type { AppConfig } from "../src/types.js";

function config(): AppConfig {
  const cacheDir = path.join(os.tmpdir(), "steam-store-test");
  return {
    steamApiKey: "SECRET", steamId64: "00000000000000000", includePlayedFreeGames: true,
    cacheTtlHours: 24, cacheDir, requestTimeoutMs: 5000, enableActions: false, requireConfirmation: true,
    allowBrowserOpen: true, allowSteamProtocol: true, allowUninstall: false, allowLaunchArgs: false,
    allowLocalNotes: true, actionLogPath: path.join(cacheDir, "actions.jsonl"), actionLogMaxBytes: 2_000_000,
    actionLogMaxBackups: 3, localDbPath: path.join(cacheDir, "local.json"), localDbMaxBytes: 5_000_000,
    localNotesPerGame: 200, localNoteMaxChars: 10_000, wishlistStatePath: path.join(cacheDir, "wishlist.json"),
    wishlistMetadataMaxApps: 100, storeCountry: "US", storeLanguage: "english", weeklyDiscoveryEnabled: true,
    tasteSampleSize: 30, discoveryMaxCandidates: 24, weeklyReportPath: path.join(cacheDir, "weekly.md")
  };
}

test("Store adapter normalizes price, DLC, demos, platforms, and co-op categories", async () => {
  const fetchImpl: StoreFetchLike = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/api/appdetails");
    assert.equal(url.searchParams.get("cc"), "US");
    return new Response(JSON.stringify({ "10": { success: true, data: {
      name: "Test Game", type: "game", is_free: false,
      genres: [{ description: "Action" }], categories: [{ description: "Online Co-op" }, { description: "Full controller support" }],
      dlc: [20, 21], demos: [{ appid: 11 }], platforms: { windows: true, mac: false, linux: true },
      price_overview: { currency: "USD", initial: 2999, final: 1499, discount_percent: 50, final_formatted: "$14.99" },
      release_date: { coming_soon: false, date: "Jan 1, 2025" }
    } } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const details = await fetchStoreAppDetails(config(), 10, fetchImpl);
  assert.equal(details?.name, "Test Game");
  assert.equal(details?.price?.discountPercent, 50);
  assert.deepEqual(details?.dlcAppids, [20, 21]);
  assert.deepEqual(details?.demoAppids, [11]);
  assert.equal(details?.platforms.linux, true);
  assert.ok(details?.categories.includes("Online Co-op"));
});

test("documented Store reviews adapter reports filters and bounded samples", async () => {
  const fetchImpl: StoreFetchLike = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/appreviews/10");
    assert.equal(url.searchParams.get("language"), "all");
    assert.equal(url.searchParams.get("filter"), "all");
    return new Response(JSON.stringify({ query_summary: { review_score: 8, review_score_desc: "Very Positive", total_positive: 90, total_negative: 10, total_reviews: 100 }, reviews: [{ voted_up: true, review: "Good game", timestamp_created: 1700000000, author: { playtime_forever: 120 } }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const reviews = await fetchStoreReviews(config(), 10, 1, fetchImpl);
  assert.equal(reviews.reviewScoreDescription, "Very Positive");
  assert.equal(reviews.totalReviews, 100);
  assert.equal(reviews.reviewSamples?.[0]?.playtimeHours, 2);
});
