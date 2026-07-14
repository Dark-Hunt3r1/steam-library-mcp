#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  const text = fs.readFileSync(filePath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

const envPath = path.join(process.cwd(), ".env");
const fileEnv = loadDotEnv(envPath);
const steamApiKey = process.env.STEAM_API_KEY || fileEnv.STEAM_API_KEY || "";
const steamId64 = process.env.STEAM_ID_64 || fileEnv.STEAM_ID_64 || "";

if (!steamApiKey.trim()) {
  console.error("STEAM_API_KEY is missing or blank. Put the generated Steam Web API key in .env.");
  process.exit(1);
}

if (!/^\d{17}$/.test(steamId64)) {
  console.error("STEAM_ID_64 is missing or invalid. It must be a 17-digit SteamID64.");
  process.exit(1);
}

const url = new URL("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/");
url.searchParams.set("key", steamApiKey);
url.searchParams.set("steamids", steamId64);

try {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    console.error(`Steam API check failed with HTTP ${response.status}. Check the key, SteamID64, and Steam privacy settings.`);
    process.exit(1);
  }
  const data = await response.json();
  const player = data?.response?.players?.[0];
  if (!player) {
    console.error("Steam API check succeeded but returned no player. Check STEAM_ID_64.");
    process.exit(1);
  }
  console.log("Steam API configuration verified.");
  console.log(`SteamID64:  ${player.steamid}`);
  console.log(`Persona:    ${player.personaname ?? "(blank)"}`);
  console.log(`Visibility: ${player.communityvisibilitystate ?? "(unknown)"}`);
  console.log("API key was not printed.");
} catch (error) {
  console.error(`Steam API check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
