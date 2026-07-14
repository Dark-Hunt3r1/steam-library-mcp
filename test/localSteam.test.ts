import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { parseAppManifest, parseLibraryFolders, parseVdf } from "../src/localSteam.js";

test("parses libraryfolders.vdf fixture strings", () => {
  const fixture = `
  "libraryfolders"
  {
    "0"
    {
      "path" "C:\\\\Program Files (x86)\\\\Steam"
    }
    "1"
    {
      "path" "E:\\\\SteamLibrary"
    }
  }`;

  const folders = parseLibraryFolders(fixture, "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf");
  assert.ok(folders.includes("C:\\Program Files (x86)\\Steam"));
  assert.ok(folders.includes("E:\\SteamLibrary"));
});

test("parses appmanifest fixture strings", () => {
  const fixture = `
  "AppState"
  {
    "appid" "680420"
    "name" "OUTRIDERS"
    "installdir" "OUTRIDERS"
    "StateFlags" "4"
    "SizeOnDisk" "123456"
    "buildid" "9988"
    "LastUpdated" "1700000000"
    "ScheduledAutoUpdate" "1800000000"
    "BytesToDownload" "5000"
    "BytesDownloaded" "1000"
  }`;
  const manifestPath = "E:\\SteamLibrary\\steamapps\\appmanifest_680420.acf";
  const game = parseAppManifest(fixture, manifestPath, "E:\\SteamLibrary");
  assert.equal(game.appid, 680420);
  assert.equal(game.name, "OUTRIDERS");
  assert.equal(game.installPath, path.join("E:\\SteamLibrary", "steamapps", "common", "OUTRIDERS"));
  assert.equal(game.sizeOnDiskBytes, 123456);
  assert.equal(game.buildId, "9988");
  assert.equal(game.lastUpdatedIso, "2023-11-14T22:13:20.000Z");
  assert.equal(game.scheduledAutoUpdateUnix, 1800000000);
  assert.equal(game.bytesToDownload, 5000);
});

test("VDF parser rejects malformed object endings", () => {
  assert.throws(() => parseVdf('"root" }'), /unexpected object end/);
});
