import test from "node:test";
import assert from "node:assert/strict";
import { achievementObjectives, analyzeStorage, analyzeUpdates, renderWeeklyBrief } from "../src/insights.js";
import type { AchievementProgress, InstalledGame, NormalizedGame } from "../src/types.js";

const source = { source: "test", asOf: "2026-01-01T00:00:00.000Z" };

test("Storage Commander protects active/tagged games and builds a bounded make-room plan", () => {
  const installed: InstalledGame[] = [
    { appid: 1, name: "Protected", libraryPath: "C:\\Steam", manifestPath: "one", sizeOnDiskBytes: 100 * 1024 ** 3 },
    { appid: 2, name: "Candidate", libraryPath: "C:\\Steam", manifestPath: "two", sizeOnDiskBytes: 50 * 1024 ** 3 }
  ];
  const owned: NormalizedGame[] = [
    { appid: 1, name: "Protected", playtimeForeverMinutes: 100, playtimeForeverHours: 1.7, ...source },
    { appid: 2, name: "Candidate", playtimeForeverMinutes: 0, playtimeForeverHours: 0, ...source }
  ];
  const result = analyzeStorage(installed, owned, { version: 1, games: { "1": { appid: 1, name: "Protected", notes: [], backlogStatus: "playing", moodTags: ["favorite"], updatedAt: source.asOf } } }, { mode: "make_room", neededBytes: 40 * 1024 ** 3 });
  assert.equal(result.protectedCount, 1);
  assert.deepEqual(result.plan?.map((game) => game.appid), [2]);
  assert.equal(result.targetMet, true);
});

test("Update Center reports manifest evidence without claiming queue control", () => {
  const result = analyzeUpdates([{ appid: 2, name: "Update", libraryPath: "C:\\Steam", manifestPath: "two", stateFlags: "1026", bytesToDownload: 5000, bytesDownloaded: 1000, scheduledAutoUpdateUnix: Math.floor(Date.now() / 1000) + 3600 }]);
  assert.equal(result.needsAttention.length, 1);
  assert.equal(result.scheduled.length, 1);
  assert.match(result.caveat, /does not edit/i);
});

test("Hidden achievement objectives stay masked until explicitly revealed", () => {
  const progress: AchievementProgress = { appid: 1, unlockedCount: 0, totalCount: 1, percentComplete: 0, unlocked: [], locked: [{ apiName: "SECRET", achieved: false, displayName: "Spoiler", description: "Do the secret thing", hidden: true }], ...source };
  const hidden = achievementObjectives(progress, new Map([["SECRET", 3.5]]), false);
  assert.equal(hidden[0]?.title, "Hidden achievement");
  assert.equal(hidden[0]?.objective, undefined);
  const revealed = achievementObjectives(progress, new Map([["SECRET", 3.5]]), true);
  assert.equal(revealed[0]?.title, "Spoiler");
  assert.equal(revealed[0]?.objective, "Do the secret thing");
});

test("weekly brief renders host-ready Markdown and a discovery toggle", () => {
  const markdown = renderWeeklyBrief({ generatedAt: source.asOf, wishlist: { baselineCreated: false, changes: { newlyReleased: [{ name: "Released" }], newDemos: [], priceDrops: [], releaseDateChanges: [] }, newNewsSignals: [] }, recommendations: [], rediscover: [], discoveryEnabled: false });
  assert.match(markdown, /^# Steam Weekly Brief/);
  assert.match(markdown, /STEAM_WEEKLY_DISCOVERY=false/);
});
