#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const candidates =
  process.platform === "win32"
    ? [
        "C:\\Program Files (x86)\\Steam\\config\\loginusers.vdf",
        "C:\\Program Files\\Steam\\config\\loginusers.vdf"
      ]
    : process.platform === "darwin"
      ? [path.join(os.homedir(), "Library", "Application Support", "Steam", "config", "loginusers.vdf")]
      : [
          path.join(os.homedir(), ".steam", "steam", "config", "loginusers.vdf"),
          path.join(os.homedir(), ".local", "share", "Steam", "config", "loginusers.vdf")
        ];

const filePath = candidates.find((candidate) => fs.existsSync(candidate));

if (!filePath) {
  console.error("No Steam loginusers.vdf file found in common Steam config locations.");
  console.error("This script only reads benign account metadata and does not read credentials, cookies, or sessions.");
  process.exit(1);
}

const text = fs.readFileSync(filePath, "utf8");
const accountBlocks = [...text.matchAll(/"(?<steamid>\d{17})"\s*\{(?<body>.*?)\n\s*\}/gs)];

if (accountBlocks.length === 0) {
  console.error(`No SteamID64 account blocks found in ${filePath}.`);
  process.exit(1);
}

console.log(`Read account metadata from: ${filePath}`);
console.log("No credentials, cookies, or session files were read.\n");

for (const match of accountBlocks) {
  const body = match.groups?.body ?? "";
  const get = (key) => new RegExp(`"${key}"\\s+"([^"]*)"`).exec(body)?.[1] ?? "";
  const timestamp = Number(get("Timestamp"));
  const lastLogin = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp * 1000).toISOString() : "";
  console.log(`SteamID64:   ${match.groups?.steamid}`);
  console.log(`Persona:     ${get("PersonaName") || "(blank)"}`);
  console.log(`AccountName: ${get("AccountName") || "(blank)"}`);
  console.log(`MostRecent:  ${get("MostRecent") || "0"}`);
  if (lastLogin) console.log(`LastLogin:   ${lastLogin}`);
  console.log("");
}
