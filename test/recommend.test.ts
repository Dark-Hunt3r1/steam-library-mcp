import test from "node:test";
import assert from "node:assert/strict";
import { recommendFromLibrary } from "../src/recommend.js";
import type { InstalledGame, NormalizedGame } from "../src/types.js";

const asOf = "2026-07-06T00:00:00.000Z";
const source = "test";

function game(input: Partial<NormalizedGame> & { appid: number; name: string }): NormalizedGame {
  return {
    playtimeForeverMinutes: 0,
    playtimeForeverHours: 0,
    source,
    asOf,
    ...input
  };
}

test("recommendation ranking prefers installed games for short sessions", () => {
  const games = [
    game({ appid: 1, name: "Installed Shooter", playtimeForeverMinutes: 120, playtimeForeverHours: 2 }),
    game({ appid: 2, name: "Huge RPG", playtimeForeverMinutes: 5000, playtimeForeverHours: 83.3 })
  ];
  const installed: InstalledGame[] = [
    { appid: 1, name: "Installed Shooter", libraryPath: "C:\\Steam", manifestPath: "C:\\Steam\\steamapps\\appmanifest_1.acf" }
  ];

  const recommendations = recommendFromLibrary(games, {
    availableMinutes: 60,
    preferInstalled: true,
    installedGames: installed
  });

  assert.equal(recommendations[0]?.game.appid, 1);
  assert.ok(recommendations[0]?.reasons.includes("installed locally"));
});

test("recommendation ranking can prefer unplayed discovery", () => {
  const games = [
    game({ appid: 1, name: "Played Game", playtimeForeverMinutes: 500, playtimeForeverHours: 8.3 }),
    game({ appid: 2, name: "Unplayed Game", playtimeForeverMinutes: 0, playtimeForeverHours: 0 })
  ];

  const recommendations = recommendFromLibrary(games, { preferUnplayed: true });
  assert.equal(recommendations[0]?.game.appid, 2);
  assert.ok(recommendations[0]?.reasons.includes("unplayed"));
});
