import test from "node:test";
import assert from "node:assert/strict";
import { normalizeName, searchGames, sortGames } from "../src/normalize.js";
import type { NormalizedGame } from "../src/types.js";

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

test("normalizes names for fuzzy search", () => {
  assert.equal(normalizeName("OUTRIDERS: Worldslayer Edition"), "outriders worldslayer edition");
  const matches = searchGames(
    [
      game({ appid: 680420, name: "OUTRIDERS" }),
      game({ appid: 1085660, name: "Destiny 2" })
    ],
    "outrdrs"
  );
  assert.equal(matches[0]?.item.appid, 680420);
  assert.ok((matches[0]?.score ?? 0) > 0.4);
});

test("sorts games by name, playtime, recent, and appid", () => {
  const games = [
    game({ appid: 30, name: "Charlie", playtimeForeverMinutes: 60, playtimeForeverHours: 1, lastPlayedUnix: 50 }),
    game({ appid: 10, name: "Alpha", playtimeForeverMinutes: 300, playtimeForeverHours: 5, lastPlayedUnix: 10 }),
    game({ appid: 20, name: "Bravo", playtimeForeverMinutes: 0, playtimeForeverHours: 0, lastPlayedUnix: 90 })
  ];

  assert.deepEqual(sortGames(games, "name").map((item) => item.appid), [10, 20, 30]);
  assert.deepEqual(sortGames(games, "playtime", "desc").map((item) => item.appid), [10, 30, 20]);
  assert.deepEqual(sortGames(games, "recent", "desc").map((item) => item.appid), [20, 30, 10]);
  assert.deepEqual(sortGames(games, "appid", "asc").map((item) => item.appid), [10, 20, 30]);
});
