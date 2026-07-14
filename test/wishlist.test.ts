import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  diffWishlist,
  fetchPublicWishlist,
  fetchWishlistNewsSignals,
  readWishlistSnapshot,
  writeWishlistSnapshot,
  type WishlistFetchLike
} from "../src/wishlist.js";
import type { AppConfig, WishlistItem } from "../src/types.js";

function config(): AppConfig {
  const cacheDir = path.join(os.tmpdir(), `steam-wishlist-${Date.now()}-${Math.random().toString(16).slice(2)}`);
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
    weeklyReportPath: path.join(cacheDir, "weekly-brief.md")
  };
}

function item(input: Partial<WishlistItem> & { appid: number; name: string }): WishlistItem {
  return {
    isReleased: false,
    hasDemo: false,
    metadataAvailable: true,
    tags: [],
    storeUrl: `https://store.steampowered.com/app/${input.appid}/`,
    ...input
  };
}

test("first wishlist check creates a baseline without announcing existing items", () => {
  const result = diffWishlist(undefined, [item({ appid: 1, name: "Upcoming Game" })]);
  assert.equal(result.baselineCreated, true);
  assert.equal(result.newlyAdded.length, 0);
  assert.equal(result.newlyReleased.length, 0);
  assert.equal(result.newDemos.length, 0);
});

test("wishlist diff detects newly released, added, removed, and rescheduled games", async () => {
  const cfg = config();
  const initial = [
    item({ appid: 1, name: "Upcoming Game", releaseDateUnix: 2_000_000_000, releaseString: "Coming soon", currency: "USD", finalPriceCents: 2999 }),
    item({ appid: 2, name: "Removed Game" })
  ];
  await writeWishlistSnapshot(cfg, initial, ["news-old"]);
  const previous = await readWishlistSnapshot(cfg);
  const current = [
    item({ appid: 1, name: "Upcoming Game", releaseDateUnix: 1_700_000_000, releaseString: "Released", isReleased: true, hasDemo: true, currency: "USD", finalPriceCents: 1999, discountPercent: 33 }),
    item({ appid: 3, name: "New Game" })
  ];
  const result = diffWishlist(previous, current);
  assert.equal(result.baselineCreated, false);
  assert.deepEqual(result.newlyAdded.map((value) => value.appid), [3]);
  assert.deepEqual(result.removed.map((value) => value.appid), [2]);
  assert.deepEqual(result.newlyReleased.map((value) => value.appid), [1]);
  assert.deepEqual(result.newDemos.map((value) => value.appid), [1]);
  assert.deepEqual(result.releaseDateChanges.map((value) => value.appid), [1]);
  assert.deepEqual(result.priceDrops.map((value) => value.appid), [1]);
  const raw = await fs.readFile(cfg.wishlistStatePath, "utf8");
  assert.doesNotMatch(raw, /00000000000000000/);
});

test("wishlist service and Store metadata contracts normalize releases and demos", async () => {
  const requested: URL[] = [];
  const fetchImpl: WishlistFetchLike = async (input) => {
    const url = new URL(String(input));
    requested.push(url);
    if (url.pathname.includes("IWishlistService/GetWishlist")) {
      return new Response(JSON.stringify({
        response: {
          items: [
            { appid: 10, priority: 1, date_added: 1_700_000_000 },
            { appid: 20, priority: 2, date_added: 1_700_000_001 }
          ]
        }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const appid = Number(url.searchParams.get("appids"));
    if (appid === 10) {
      return new Response(JSON.stringify({
        "10": {
          success: true,
          data: {
            name: "Released With Demo",
            type: "game",
            capsule_image: "https://cdn.example/10.jpg",
            genres: [{ description: "Action" }],
            release_date: { coming_soon: false, date: "Jan 1, 2020" },
            demos: [{ appid: 11 }]
          }
        }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
  };

  const result = await fetchPublicWishlist(config(), "00000000000000000", 10, fetchImpl);
  assert.equal(requested[0]?.hostname, "api.steampowered.com");
  assert.equal(requested[0]?.searchParams.get("steamid"), "00000000000000000");
  assert.equal(result.items.length, 2);
  assert.equal(result.metadataAppsRequested, 2);
  assert.equal(result.metadataAppsLoaded, 1);
  const released = result.items.find((value) => value.appid === 10);
  assert.equal(released?.name, "Released With Demo");
  assert.equal(released?.isReleased, true);
  assert.equal(released?.hasDemo, true);
  assert.equal(released?.metadataAvailable, true);
  assert.deepEqual(released?.tags, ["Action"]);
  const unavailable = result.items.find((value) => value.appid === 20);
  assert.equal(unavailable?.name, "App 20");
  assert.equal(unavailable?.metadataAvailable, false);
});

test("wishlist news contract emits only recent matching beta and Playtest signals", async () => {
  const now = Math.floor(Date.now() / 1000);
  const fetchImpl: WishlistFetchLike = async (input) => {
    const url = new URL(String(input));
    assert.match(url.pathname, /ISteamNews\/GetNewsForApp/);
    assert.equal(url.searchParams.get("appid"), "10");
    return new Response(JSON.stringify({
      appnews: {
        newsitems: [
          { gid: "new", title: "Open beta Playtest", date: now, url: "https://store.steampowered.com/news/", contents: "Signups are available." },
          { gid: "old", title: "Old demo", date: now - 20 * 24 * 60 * 60, contents: "Old news." },
          { gid: "other", title: "Patch notes", date: now, contents: "Bug fixes." }
        ]
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const result = await fetchWishlistNewsSignals(config(), [item({ appid: 10, name: "Signal Game" })], { sinceDays: 8, maxApps: 1 }, fetchImpl);
  assert.equal(result.appsChecked, 1);
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0]?.newsId, "new");
  assert.deepEqual(result.signals[0]?.matchedTerms, ["playtest", "beta"]);
});

test("wishlist service rejects an unexpected response instead of guessing", async () => {
  const fetchImpl: WishlistFetchLike = async () => new Response(JSON.stringify({ response: {} }), { status: 200, headers: { "content-type": "application/json" } });
  await assert.rejects(() => fetchPublicWishlist(config(), "00000000000000000", 10, fetchImpl), /unexpected wishlist response/);
});
