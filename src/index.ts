#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, logError, redactSecrets } from "./config.js";
import { clearCacheTarget, getOrSetCache } from "./cache.js";
import { SteamClient } from "./steamClient.js";
import { getInstalledGames } from "./localSteam.js";
import { findBestGame, searchGames, sortGames } from "./normalize.js";
import { recommendFromLibrary } from "./recommend.js";
import {
  addLocalGameNote,
  assertActionModeEnabled,
  getLocalGameRecord,
  makeAuditRecord,
  openExternalUrl,
  openSteamUri,
  readActionAuditLog,
  readLocalDb,
  recordActionAuditLog,
  requireConfirmation,
  setLocalBacklogStatus,
  setLocalMoodTags,
  steamAchievementsUrl,
  steamCommunityHubUrl,
  steamDownloadsUri,
  steamFriendMessageUri,
  steamInstallUri,
  steamRunUri,
  steamStoreUrl,
  steamUninstallUri,
  validateSteamAppId
} from "./actions.js";
import {
  diffWishlist,
  fetchPublicWishlist,
  fetchWishlistNewsSignals,
  readWishlistSnapshot,
  wishlistSources,
  writeWishlistSnapshot
} from "./wishlist.js";
import {
  buildTasteProfile,
  cachedFeaturedStoreApps,
  cachedStoreAppDetails,
  cachedStoreReviews,
  enrichStoreApps,
  recommendFeaturedGames,
  storeSources
} from "./store.js";
import { achievementObjectives, analyzeStorage, analyzeUpdates, renderWeeklyBrief } from "./insights.js";
import { caveatText, commonCaveats, toolResult } from "./format.js";
import type {
  ActionAuditRecord,
  AppConfig,
  BacklogStatus,
  InstalledGame,
  MatchResult,
  NormalizedGame,
  SteamFriend,
  SortBy,
  SortDirection
} from "./types.js";

const SERVER_INSTRUCTIONS =
  "Steam-account-read-only library intelligence MCP with optional confirmed local actions. Use `steam_search_library` before answering ownership questions, `steam_game_brief` for Store/review/DLC context, `steam_weekly_brief` for recurring wishlist and discovery reports, and `steam_storage_commander` only for non-destructive planning. Wishlist IDs and some Store metadata use first-party but undocumented Steam endpoints. Never claim a game is not owned unless the Steam API result was successfully fetched and visibility caveats were considered. New-game discovery is a transparent local playtime/tag heuristic, not Steam's private recommender. Hidden achievement details require explicit spoiler opt-in. Action/local-write tools are not registered unless `STEAM_ENABLE_ACTIONS=true`. Launch/install/chat-window/download-window actions require preview and exact confirmation; opening friend chats never sends a message. Uninstall requires a preview followed by MCP user elicitation or exact confirmation text, and Steam presents its own native confirmation. Never buy, trade, auto-send chat, scrape credentials, handle cookies/sessions, modify account settings, edit Steam queue/config files, delete game files directly, or silently uninstall. Prefer dry-run previews before actions.";

const outputSchema = {
  summary: z.string(),
  data: z.record(z.string(), z.unknown())
};

const forceRefreshSchema = z.boolean().optional();
const optionalAppIdSchema = z.number().int().positive().optional();
const optionalNameSchema = z.string().min(1).optional();
const optionalConfirmSchema = z.string().optional();
const dryRunSchema = z.boolean().optional();

function limit(value: number | undefined, defaultValue: number, max = 500): number {
  return Math.max(1, Math.min(value ?? defaultValue, max));
}

function summarizeGame(game: NormalizedGame): string {
  return `${game.name ?? `App ${game.appid}`} (${game.appid}) - ${game.playtimeForeverHours}h`;
}

function errorResult(error: unknown) {
  const message = redactSecrets(error);
  return toolResult(`Error: ${message}`, { error: message }, true);
}

function withCaveats<T extends Record<string, unknown>>(data: T, caveats: string[]): T & { caveats: string[] } {
  return { ...data, caveats };
}

async function maybeAudit(config: AppConfig, input: Omit<ActionAuditRecord, "id" | "at">): Promise<void> {
  if (!config.enableActions) return;
  try {
    await recordActionAuditLog(config, makeAuditRecord(input));
  } catch (error) {
    logError("Failed to record Steam MCP action audit log:", error, config.steamApiKey);
  }
}

function assertActionsEnabled(config: AppConfig): void {
  assertActionModeEnabled(config);
}

async function cachedOwnedGames(
  config: AppConfig,
  client: SteamClient,
  input: { includeFreePlayed?: boolean; includeAppInfo?: boolean; forceRefresh?: boolean } = {}
): Promise<NormalizedGame[]> {
  const includeFreePlayed = input.includeFreePlayed ?? config.includePlayedFreeGames;
  const includeAppInfo = input.includeAppInfo ?? true;
  const key = `owned_games_${config.steamId64}_${includeFreePlayed}_${includeAppInfo}`;
  const envelope = await getOrSetCache(
    config,
    key,
    "steam-web-api:IPlayerService/GetOwnedGames/v1",
    input.forceRefresh,
    () => client.getOwnedGames({ includeFreePlayed, includeAppInfo })
  );
  return envelope.payload;
}

async function cachedRecentGames(config: AppConfig, client: SteamClient, count: number, forceRefresh?: boolean) {
  const key = `recent_${config.steamId64}_${count}`;
  const envelope = await getOrSetCache(
    config,
    key,
    "steam-web-api:IPlayerService/GetRecentlyPlayedGames/v1",
    forceRefresh,
    () => client.getRecentlyPlayedGames({ count })
  );
  return envelope.payload;
}

async function resolveGameFromLibrary(
  config: AppConfig,
  client: SteamClient,
  input: { appid?: number; name?: string; forceRefresh?: boolean }
): Promise<{ match?: MatchResult<NormalizedGame>; ownedGames: NormalizedGame[] }> {
  const ownedGames = await cachedOwnedGames(config, client, { includeAppInfo: true, forceRefresh: input.forceRefresh });
  const match = findBestGame(ownedGames, input);
  return { match, ownedGames };
}

async function resolveActionGame(
  config: AppConfig,
  client: SteamClient,
  input: { appid?: number; name?: string; forceRefresh?: boolean }
): Promise<{ appid: number; name?: string; owned: boolean; match?: MatchResult<NormalizedGame> }> {
  if (input.appid === undefined && !input.name) {
    throw new Error("Provide appid or name.");
  }
  const { match } = await resolveGameFromLibrary(config, client, input);
  if (match) {
    return { appid: match.item.appid, name: match.item.name, owned: true, match };
  }
  if (input.appid !== undefined) {
    return { appid: validateSteamAppId(input.appid), owned: false };
  }
  throw new Error("No matching owned game was found for that name.");
}

function requireOptionalConfirmation(config: AppConfig, expected: string, actual: string | undefined): void {
  if (config.requireConfirmation) requireConfirmation(expected, actual);
}

async function requestDestructiveConfirmation(
  server: McpServer,
  expected: string,
  actual: string | undefined,
  gameLabel: string
): Promise<"confirmed_by_text" | "confirmed_by_user" | "declined" | "unsupported"> {
  if (actual !== undefined) {
    requireConfirmation(expected, actual);
    return "confirmed_by_text";
  }
  try {
    const result = await server.server.elicitInput({
      mode: "form",
      message: `Uninstall ${gameLabel}? This opens Steam's own uninstall confirmation flow.`,
      requestedSchema: {
        type: "object",
        properties: {
          confirmUninstall: {
            type: "boolean",
            title: "Confirm uninstall",
            description: `I want to uninstall ${gameLabel}.`,
            default: false
          }
        },
        required: ["confirmUninstall"]
      }
    });
    if (result.action === "accept" && result.content?.confirmUninstall === true) return "confirmed_by_user";
    return "declined";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/does not support (form )?elicitation|Client does not support elicitation/i.test(message)) return "unsupported";
    throw error;
  }
}

function buildMatchedPayload(match: MatchResult<NormalizedGame> | undefined) {
  if (!match) return undefined;
  return {
    game: match.item,
    confidence: Math.round(match.score * 100) / 100,
    reason: match.reason
  };
}

export function createServer(config: AppConfig, client = new SteamClient(config)): McpServer {
  const server = new McpServer(
    { name: "steam-library-mcp", version: "0.3.0" },
    { instructions: SERVER_INSTRUCTIONS }
  );

  server.registerTool(
    "steam_get_profile",
    {
      title: "Get Steam Profile",
      description: "Get my Steam profile summary from Steam ID or vanity name.",
      inputSchema: {
        steamid: z.string().regex(/^\d{17}$/).optional(),
        vanityName: z.string().min(1).optional(),
        forceRefresh: forceRefreshSchema
      },
      outputSchema
    },
    async (input) => {
      try {
        let steamid = input.steamid ?? config.steamId64;
        if (input.vanityName) {
          const resolved = await client.resolveVanityUrl(input.vanityName);
          if (!resolved.success || !resolved.steamid) {
            return toolResult(resolved.message, { resolved }, true);
          }
          steamid = resolved.steamid;
        }
        const envelope = await getOrSetCache(
          config,
          `profile_${steamid}`,
          "steam-web-api:ISteamUser/GetPlayerSummaries/v2",
          input.forceRefresh,
          () => client.getProfile(steamid)
        );
        const profile = envelope.payload;
        if (!profile) {
          return toolResult("Steam returned no profile summary for that SteamID64.", { steamid, source: envelope.source, asOf: envelope.asOf }, true);
        }
        return toolResult(`Profile: ${profile.personaName ?? profile.steamid}`, { profile, source: envelope.source, asOf: envelope.asOf });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_resolve_vanity_url",
    {
      title: "Resolve Steam Vanity URL",
      description: "Resolve a Steam vanity URL name to SteamID64.",
      inputSchema: { vanityName: z.string().min(1) },
      outputSchema
    },
    async (input) => {
      try {
        const envelope = await getOrSetCache(
          config,
          `vanity_${input.vanityName.toLowerCase()}`,
          "steam-web-api:ISteamUser/ResolveVanityURL/v1",
          false,
          () => client.resolveVanityUrl(input.vanityName)
        );
        const result = envelope.payload;
        return toolResult(result.success ? `SteamID64: ${result.steamid}` : result.message, { result, source: envelope.source, asOf: envelope.asOf }, !result.success);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_owned_games",
    {
      title: "Get Owned Steam Games",
      description: "Get my owned Steam games.",
      inputSchema: {
        includeFreePlayed: z.boolean().optional(),
        includeAppInfo: z.boolean().optional(),
        forceRefresh: forceRefreshSchema,
        limit: z.number().int().positive().optional(),
        sortBy: z.enum(["name", "playtime", "recent", "appid"]).optional(),
        sortDirection: z.enum(["asc", "desc"]).optional()
      },
      outputSchema
    },
    async (input) => {
      try {
        const games = await cachedOwnedGames(config, client, input);
        const sorted = sortGames(games, input.sortBy as SortBy | undefined, input.sortDirection as SortDirection | undefined);
        const limited = sorted.slice(0, limit(input.limit, sorted.length, 10_000));
        const caveats = [commonCaveats.library];
        return toolResult(
          `Returned ${limited.length} of ${games.length} Steam games.${caveatText(caveats)}`,
          withCaveats({ games: limited, totalReturnedByApi: games.length, source: "steam-web-api:IPlayerService/GetOwnedGames/v1", asOf: games[0]?.asOf ?? new Date().toISOString() }, caveats)
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_search_library",
    {
      title: "Search Steam Library",
      description: "Search my owned Steam games by fuzzy name/query.",
      inputSchema: {
        query: z.string().min(1),
        limit: z.number().int().positive().optional(),
        includeInstalledStatus: z.boolean().optional(),
        forceRefresh: forceRefreshSchema
      },
      outputSchema
    },
    async (input) => {
      try {
        const games = await cachedOwnedGames(config, client, { includeAppInfo: true, forceRefresh: input.forceRefresh });
        const matches = searchGames(games, input.query, limit(input.limit, 10, 50));
        let installed = new Map<number, InstalledGame>();
        if (input.includeInstalledStatus) {
          installed = new Map((await getInstalledGames(config.localLibraryPath)).map((game) => [game.appid, game]));
        }
        const results = matches.map((match) => ({
          appid: match.item.appid,
          name: match.item.name,
          confidence: Math.round(match.score * 100) / 100,
          reason: match.reason,
          owned: true,
          installed: input.includeInstalledStatus ? installed.has(match.item.appid) : undefined,
          playtimeForeverHours: match.item.playtimeForeverHours,
          lastPlayedIso: match.item.lastPlayedIso
        }));
        const summary =
          results.length === 0
            ? `No confident owned-library match found for "${input.query}". Do not treat this as proof of non-ownership without considering Steam visibility caveats.`
            : `Best match for "${input.query}": ${results[0]?.name ?? `App ${results[0]?.appid}`} (${Math.round((results[0]?.confidence ?? 0) * 100)}% confidence).`;
        const caveats = [commonCaveats.library];
        return toolResult(`${summary}${caveatText(caveats)}`, withCaveats({ query: input.query, results, source: "steam-web-api:IPlayerService/GetOwnedGames/v1", asOf: games[0]?.asOf ?? new Date().toISOString() }, caveats));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_game",
    {
      title: "Get Steam Game",
      description: "Get details for one game in my library by appid or name.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        includeAchievements: z.boolean().optional(),
        includeInstalledStatus: z.boolean().optional(),
        forceRefresh: forceRefreshSchema
      },
      outputSchema
    },
    async (input) => {
      try {
        const { match } = await resolveGameFromLibrary(config, client, input);
        if (!match) {
          return toolResult(`No owned game match found.${caveatText([commonCaveats.library])}`, { input, caveats: [commonCaveats.library] }, true);
        }
        const installed = input.includeInstalledStatus
          ? (await getInstalledGames(config.localLibraryPath)).find((game) => game.appid === match.item.appid)
          : undefined;
        const achievements = input.includeAchievements
          ? await getOrSetCache(
              config,
              `achievements_${match.item.appid}_true`,
              "steam-web-api:ISteamUserStats/GetPlayerAchievements/v1",
              input.forceRefresh,
              () => client.getPlayerAchievements({ appid: match.item.appid, includeSchema: true })
            ).then((envelope) => envelope.payload)
          : undefined;
        const summary = `Matched ${summarizeGame(match.item)} with ${Math.round(match.score * 100)}% confidence.`;
        return toolResult(summary, {
          match: buildMatchedPayload(match),
          installed,
          achievements,
          source: match.item.source,
          asOf: match.item.asOf,
          caveats: [commonCaveats.library, ...(input.includeAchievements ? [commonCaveats.achievements] : [])]
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_recently_played",
    {
      title: "Get Recently Played Steam Games",
      description: "Get my recently played Steam games.",
      inputSchema: {
        count: z.number().int().positive().optional(),
        forceRefresh: forceRefreshSchema
      },
      outputSchema
    },
    async (input) => {
      try {
        const count = limit(input.count, 10, 100);
        const games = await cachedRecentGames(config, client, count, input.forceRefresh);
        return toolResult(
          games.length ? `Recently played: ${games.slice(0, 5).map(summarizeGame).join(", ")}.` : "Steam returned no recently played games.",
          { games, source: "steam-web-api:IPlayerService/GetRecentlyPlayedGames/v1", asOf: games[0]?.asOf ?? new Date().toISOString(), caveats: [commonCaveats.library] }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_achievements",
    {
      title: "Get Steam Achievements",
      description: "Get achievement progress for a specific appid or game name.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        includeSchema: z.boolean().optional(),
        revealHiddenTitles: z.boolean().optional(),
        forceRefresh: forceRefreshSchema
      },
      outputSchema
    },
    async (input) => {
      try {
        const { match } = await resolveGameFromLibrary(config, client, input);
        const appid = match?.item.appid ?? input.appid;
        if (!appid) {
          return toolResult(`No owned game match found for achievements.${caveatText([commonCaveats.library])}`, { input, caveats: [commonCaveats.library] }, true);
        }
        const includeSchema = input.includeSchema ?? true;
        const envelope = await getOrSetCache(
          config,
          `achievements_${appid}_${includeSchema}`,
          "steam-web-api:ISteamUserStats/GetPlayerAchievements/v1",
          input.forceRefresh,
          () => client.getPlayerAchievements({ appid, includeSchema })
        );
        const achievements = envelope.payload;
        const visibleAchievements = {
          ...achievements,
          locked: achievements.locked.map((achievement) => achievement.hidden && !(input.revealHiddenTitles ?? false)
            ? { ...achievement, displayName: "Hidden achievement", description: undefined, icon: undefined, iconGray: undefined }
            : achievement)
        };
        return toolResult(
          `${achievements.gameName ?? match?.item.name ?? `App ${appid}`}: ${achievements.unlockedCount}/${achievements.totalCount} achievements unlocked (${achievements.percentComplete}%).${caveatText([commonCaveats.achievements])}`,
          { achievements: visibleAchievements, hiddenTitlesRevealed: input.revealHiddenTitles ?? false, match: buildMatchedPayload(match), source: envelope.source, asOf: envelope.asOf, caveats: [commonCaveats.achievements, "Locked hidden achievement titles/descriptions are masked unless revealHiddenTitles=true."] }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_installed_games",
    {
      title: "Get Installed Steam Games",
      description: "List Steam games installed locally on this computer.",
      inputSchema: {
        libraryPath: z.string().min(1).optional(),
        includeOwnedMetadata: z.boolean().optional()
      },
      outputSchema
    },
    async (input) => {
      try {
        const installed = await getInstalledGames(input.libraryPath ?? config.localLibraryPath);
        const owned = input.includeOwnedMetadata ? await cachedOwnedGames(config, client, { includeAppInfo: true }) : [];
        const ownedByAppid = new Map(owned.map((game) => [game.appid, game]));
        const games = installed.map((game) => ({
          ...game,
          ownedMetadata: input.includeOwnedMetadata ? ownedByAppid.get(game.appid) : undefined
        }));
        return toolResult(
          `Detected ${games.length} locally installed Steam games.${caveatText([commonCaveats.local])}`,
          { games, installedCount: games.length, source: "local-steam:appmanifest", asOf: new Date().toISOString(), caveats: [commonCaveats.local] }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_library_stats",
    {
      title: "Steam Library Stats",
      description: "Summarize my Steam library.",
      inputSchema: { forceRefresh: forceRefreshSchema },
      outputSchema
    },
    async (input) => {
      try {
        const games = await cachedOwnedGames(config, client, { includeAppInfo: true, forceRefresh: input.forceRefresh });
        const recent = await cachedRecentGames(config, client, 10, input.forceRefresh);
        let installedCount: number | undefined;
        const caveats = [commonCaveats.library];
        try {
          installedCount = (await getInstalledGames(config.localLibraryPath)).length;
        } catch {
          caveats.push("Local installed-game detection was unavailable or found no readable Steam library manifests.");
        }
        const totalPlaytimeHours = Math.round(games.reduce((sum, game) => sum + game.playtimeForeverMinutes, 0) / 6) / 10;
        const neverPlayed = games.filter((game) => game.playtimeForeverMinutes === 0);
        const barelyPlayed = games.filter((game) => game.playtimeForeverMinutes > 0 && game.playtimeForeverMinutes < 120);
        const topByPlaytime = sortGames(games, "playtime", "desc").slice(0, 10);
        return toolResult(
          `${games.length} games returned by Steam API, ${totalPlaytimeHours} total hours, ${neverPlayed.length} never played, ${barelyPlayed.length} under 2 hours.`,
          {
            totalGamesReturnedByApi: games.length,
            totalPlaytimeHours,
            top10ByPlaytime: topByPlaytime,
            neverPlayedCount: neverPlayed.length,
            neverPlayed: neverPlayed.slice(0, 50),
            barelyPlayedUnder2HoursCount: barelyPlayed.length,
            barelyPlayedUnder2Hours: barelyPlayed.slice(0, 50),
            recentlyPlayed: recent,
            installedCount,
            source: "steam-web-api:IPlayerService/GetOwnedGames/v1",
            asOf: games[0]?.asOf ?? new Date().toISOString(),
            caveats
          }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_recommend_from_library",
    {
      title: "Recommend From Steam Library",
      description: "Recommend games from my Steam library based on mood, available time, and discovery preference.",
      inputSchema: {
        mood: z.string().optional(),
        availableMinutes: z.number().int().positive().optional(),
        preferUnplayed: z.boolean().optional(),
        preferInstalled: z.boolean().optional(),
        queryTerms: z.array(z.string()).optional(),
        excludeTerms: z.array(z.string()).optional(),
        limit: z.number().int().positive().optional()
      },
      outputSchema
    },
    async (input) => {
      try {
        const games = await cachedOwnedGames(config, client, { includeAppInfo: true });
        const installed = input.preferInstalled ? await getInstalledGames(config.localLibraryPath).catch(() => []) : [];
        const localDb = await readLocalDb(config).catch(() => undefined);
        const recommendations = recommendFromLibrary(games, {
          ...input,
          limit: limit(input.limit, 10, 50),
          installedGames: installed,
          localRecords: localDb?.games
        });
        const caveats = [
          commonCaveats.library,
          "Steam owned-game data does not include reliable genres/tags here; ranking uses playtime, recent activity, install status, name/query matches, and local MCP tags when available."
        ];
        return toolResult(
          recommendations.length
            ? `Top recommendation: ${recommendations[0]?.game.name ?? `App ${recommendations[0]?.game.appid}`} because ${recommendations[0]?.reasons.join(", ")}.${caveatText(caveats)}`
            : `No recommendations matched the requested filters.${caveatText(caveats)}`,
          { recommendations, source: "steam-web-api:IPlayerService/GetOwnedGames/v1", asOf: games[0]?.asOf ?? new Date().toISOString(), caveats }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_wishlist",
    {
      title: "Get Steam Wishlist",
      description: "Get a Steam wishlist through Steam's first-party but undocumented wishlist service and Store metadata endpoints.",
      inputSchema: {
        steamid: z.string().regex(/^\d{17}$/).optional(),
        unreleasedOnly: z.boolean().optional(),
        limit: z.number().int().positive().optional(),
        maxMetadataApps: z.number().int().nonnegative().max(250).optional()
      },
      outputSchema
    },
    async (input) => {
      try {
        const result = await fetchPublicWishlist(config, input.steamid ?? config.steamId64, input.maxMetadataApps);
        const filtered = input.unreleasedOnly ? result.items.filter((item) => !item.isReleased) : result.items;
        const items = filtered.slice(0, limit(input.limit, filtered.length, 10_000));
        const caveats = [
          "Wishlist IDs use first-party but undocumented IWishlistService/GetWishlist/v1; names and release/demo metadata use the first-party but undocumented Store appdetails endpoint.",
          "These are not supported consumer wishlist APIs and may change. Availability can depend on Steam privacy settings; no cookies, browser sessions, credentials, or authenticated scraping are used.",
          "Release dates may be approximate, hidden, or changed by publishers.",
          ...(result.metadataAppsLoaded < result.metadataAppsRequested ? [`Store metadata loaded for ${result.metadataAppsLoaded} of ${result.metadataAppsRequested} requested apps; missing entries are clearly marked and excluded from release/demo transition claims.`] : []),
          ...(result.metadataTruncated ? [`Store metadata was checked for ${result.metadataAppsRequested} of ${result.items.length} wishlist apps; increase maxMetadataApps to inspect more.`] : [])
        ];
        return toolResult(
          `Returned ${items.length} of ${filtered.length} matching wishlist items.${caveatText(caveats)}`,
          { ...result, items, totalWishlistItems: result.items.length, matchingItems: filtered.length, caveats }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_check_wishlist_updates",
    {
      title: "Check Steam Wishlist Updates",
      description: "Compare the current wishlist with a local snapshot for releases, demos, date changes, additions, removals, and playtest/beta/demo news signals.",
      inputSchema: {
        steamid: z.string().regex(/^\d{17}$/).optional(),
        includeNewsSignals: z.boolean().optional(),
        sinceDays: z.number().int().positive().max(90).optional(),
        maxNewsApps: z.number().int().positive().max(100).optional(),
        maxMetadataApps: z.number().int().nonnegative().max(250).optional(),
        saveSnapshot: z.boolean().optional()
      },
      outputSchema
    },
    async (input) => {
      try {
        const steamid = input.steamid ?? config.steamId64;
        const current = await fetchPublicWishlist(config, steamid, input.maxMetadataApps);
        const previous = await readWishlistSnapshot(config, steamid);
        const changes = diffWishlist(previous, current.items);
        const includeNewsSignals = input.includeNewsSignals ?? true;
        const news = includeNewsSignals
          ? await fetchWishlistNewsSignals(config, current.items, { sinceDays: input.sinceDays, maxApps: input.maxNewsApps })
          : { signals: [], appsChecked: 0, source: wishlistSources.news };
        const previouslySeen = new Set(previous?.seenNewsIds ?? []);
        const newNewsSignals = previous ? news.signals.filter((signal) => !previouslySeen.has(signal.newsId)) : [];
        const saveSnapshot = input.saveSnapshot ?? true;
        let snapshotSavedAt: string | undefined;
        if (saveSnapshot) {
          const snapshot = await writeWishlistSnapshot(
            config,
            current.items,
            [...previouslySeen, ...news.signals.map((signal) => signal.newsId)],
            steamid
          );
          snapshotSavedAt = snapshot.checkedAt;
        }
        const caveats = [
          "Wishlist IDs and Store metadata use first-party but undocumented Steam endpoints. They may change, and availability can depend on Steam privacy settings.",
          "Playtest, beta, demo, alpha, and free-weekend results are keyword matches from the official public Steam news API. They are signals, not proof that access is currently available.",
          "Steam has no documented consumer API for querying Playtest availability or a user's wishlist.",
          ...(current.metadataAppsLoaded < current.metadataAppsRequested ? [`Store metadata loaded for ${current.metadataAppsLoaded} of ${current.metadataAppsRequested} requested apps; missing entries are excluded from release/demo transition claims.`] : []),
          ...(current.metadataTruncated ? [`Store metadata was checked for ${current.metadataAppsRequested} of ${current.items.length} wishlist apps; increase maxMetadataApps to inspect more.`] : []),
          ...(includeNewsSignals && news.appsChecked < current.items.length ? [`News was checked for ${news.appsChecked} of ${current.items.length} wishlist apps; increase maxNewsApps to inspect more.`] : [])
        ];
        const summary = changes.baselineCreated
          ? `Wishlist baseline created with ${current.items.length} items. Existing games were not reported as new.`
          : `Wishlist check found ${changes.newlyReleased.length} newly released, ${changes.newDemos.length} newly available demos, ${changes.releaseDateChanges.length} release-date changes, ${changes.newlyAdded.length} additions, ${changes.removed.length} removals, and ${newNewsSignals.length} new playtest/beta/demo news signals.`;
        return toolResult(`${summary}${caveatText(caveats)}`, {
          baselineCreated: changes.baselineCreated,
          changes,
          newNewsSignals,
          newsAppsChecked: news.appsChecked,
          wishlistCount: current.items.length,
          wishlistSource: current.source,
          wishlistMetadataSource: current.metadataSource,
          wishlistMetadataAppsLoaded: current.metadataAppsLoaded,
          newsSource: news.source,
          snapshotSaved: saveSnapshot,
          snapshotSavedAt,
          snapshotPath: saveSnapshot ? config.wishlistStatePath : undefined,
          asOf: current.asOf,
          caveats
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_game_brief",
    {
      title: "Steam Game Brief",
      description: "Build one useful Store brief with price, release state, review summary, DLC, demos, platforms, controller/co-op features, and ownership/install status.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        includeReviewSamples: z.number().int().nonnegative().max(10).optional(),
        includeDlcDetails: z.boolean().optional(),
        dlcLimit: z.number().int().positive().max(25).optional(),
        forceRefresh: forceRefreshSchema
      },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async (input) => {
      try {
        const { match } = await resolveGameFromLibrary(config, client, input);
        const appid = match?.item.appid ?? input.appid;
        if (!appid) return toolResult("Provide an appid, or a name matching an owned game.", { input }, true);
        const details = await cachedStoreAppDetails(config, appid, input.forceRefresh);
        if (!details) return toolResult(`Steam Store returned no app details for ${appid}.`, { appid, source: storeSources.appDetails }, true);
        const [reviews, installed] = await Promise.all([
          cachedStoreReviews(config, appid, input.includeReviewSamples ?? 0, input.forceRefresh).catch(() => undefined),
          getInstalledGames(config.localLibraryPath).then((games) => games.find((game) => game.appid === appid)).catch(() => undefined)
        ]);
        const dlc = input.includeDlcDetails
          ? await enrichStoreApps(config, details.dlcAppids.slice(0, input.dlcLimit ?? 10).map((dlcAppid) => ({
              appid: dlcAppid, name: `App ${dlcAppid}`, isFree: false, genres: [], categories: [], developers: [], publishers: [], dlcAppids: [], demoAppids: [], platforms: { windows: false, mac: false, linux: false }, earlyAccess: false, storeUrl: `https://store.steampowered.com/app/${dlcAppid}/`, source: storeSources.appDetails, asOf: new Date().toISOString()
            })), input.dlcLimit ?? 10)
          : undefined;
        const caveats = [
          "Store appdetails is a first-party but undocumented endpoint and may change.",
          "Review totals use the documented Store reviews endpoint with language=all, purchase_type=all, and review_type=all.",
          "Base-app pricing may not describe every edition or package, and missing price data does not prove an app is free."
        ];
        return toolResult(`${details.name}: ${details.price?.finalFormatted ?? (details.isFree ? "free" : "price unavailable")}; ${reviews?.reviewScoreDescription ?? "review summary unavailable"}; ${details.dlcAppids.length} DLC appids.`, {
          details, reviews, dlc, owned: Boolean(match), installed, match: buildMatchedPayload(match), sources: storeSources, caveats
        });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_find_deals",
    {
      title: "Find Steam Deals",
      description: "Find current wishlist and featured Store discounts, prioritizing the wishlist and excluding already-owned featured games.",
      inputSchema: { limit: z.number().int().positive().max(50).optional(), maxMetadataApps: z.number().int().nonnegative().max(250).optional() },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async (input) => {
      try {
        const [wishlist, featured, owned] = await Promise.all([
          fetchPublicWishlist(config, config.steamId64, input.maxMetadataApps),
          cachedFeaturedStoreApps(config),
          cachedOwnedGames(config, client, { includeAppInfo: false })
        ]);
        const ownedIds = new Set(owned.map((game) => game.appid));
        const wishlistDeals = wishlist.items.filter((item) => (item.discountPercent ?? 0) > 0).map((item) => ({ dealSource: "wishlist", discountPercent: item.discountPercent ?? 0, item }));
        const featuredDiscounts = featured.filter((item) => item.price && (item.price.discountPercent ?? 0) > 0 && !ownedIds.has(item.appid));
        const enrichedFeatured = await enrichStoreApps(config, featuredDiscounts, Math.min(featuredDiscounts.length, 30));
        const featuredDeals = enrichedFeatured.map((item) => ({ dealSource: item.parentAppid && ownedIds.has(item.parentAppid) ? "owned-game-dlc" : "featured", discountPercent: item.price?.discountPercent ?? 0, item }));
        const ownedDlcDeals = featuredDeals.filter((deal) => deal.dealSource === "owned-game-dlc");
        const deals = [...wishlistDeals, ...featuredDeals]
          .sort((a, b) => b.discountPercent - a.discountPercent)
          .slice(0, input.limit ?? 20);
        return toolResult(`Found ${wishlistDeals.length} discounted wishlist games, ${ownedDlcDeals.length} featured DLC deals for owned base games, and ${featuredDeals.length} total discounted featured items not returned as owned.`, {
          deals, wishlistDealsFound: wishlistDeals.length, ownedDlcDealsFound: ownedDlcDeals.length, featuredDealsFound: featuredDeals.length, sources: { wishlist: wishlist.source, metadata: wishlist.metadataSource, featured: storeSources.featured }, asOf: new Date().toISOString(), caveats: [commonCaveats.library, "Featured Store categories and appdetails are undocumented first-party endpoints and may change; DLC discovery is limited to DLC appearing in the featured specials feed."]
        });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_discover_games",
    {
      title: "Discover Steam Games",
      description: "Analyze the most-played part of the library into a transparent taste profile, then recommend new featured games and forgotten owned games.",
      inputSchema: { includeNewGames: z.boolean().optional(), limit: z.number().int().positive().max(20).optional() },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async (input) => {
      try {
        const owned = await cachedOwnedGames(config, client, { includeAppInfo: true });
        const [installed, wishlistItems] = await Promise.all([
          getInstalledGames(config.localLibraryPath).catch(() => []),
          fetchPublicWishlist(config).then((result) => result.items).catch(() => [])
        ]);
        const localDb = await readLocalDb(config).catch(() => undefined);
        const profile = await buildTasteProfile(config, owned);
        const includeNewGames = input.includeNewGames ?? config.weeklyDiscoveryEnabled;
        const newGames = includeNewGames ? await recommendFeaturedGames(config, owned, wishlistItems, profile, input.limit ?? 8) : [];
        const rediscover = recommendFromLibrary(owned, { preferUnplayed: true, preferInstalled: true, installedGames: installed, localRecords: localDb?.games, limit: input.limit ?? 8 });
        return toolResult(`Taste profile analyzed ${profile.gamesAnalyzed} games; found ${newGames.length} new-game matches and ${rediscover.length} owned rediscovery picks.`, {
          tasteProfile: profile, newGames, rediscover, discoveryEnabled: includeNewGames, caveats: ["This is a transparent local playtime/tag heuristic, not Steam's private Discovery Queue or Interactive Recommender.", "Store discovery uses first-party but undocumented featured/appdetails endpoints."]
        });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_storage_commander",
    {
      title: "Steam Storage Commander",
      description: "Audit installed-game storage, find large games, or build a non-destructive make-room/uninstall plan using size, playtime, recency, backlog, and protected local tags.",
      inputSchema: {
        mode: z.enum(["audit", "find_large", "make_room", "uninstall_plan"]).optional(),
        neededGigabytes: z.number().nonnegative().optional(),
        protectedTags: z.array(z.string()).max(25).optional(),
        limit: z.number().int().positive().max(100).optional()
      },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async (input) => {
      try {
        const [installed, owned, localDb] = await Promise.all([
          getInstalledGames(config.localLibraryPath), cachedOwnedGames(config, client, { includeAppInfo: true }), readLocalDb(config).catch(() => undefined)
        ]);
        const analysis = analyzeStorage(installed, owned, localDb, { mode: input.mode ?? "audit", neededBytes: input.neededGigabytes ? input.neededGigabytes * 1024 ** 3 : undefined, protectedTags: input.protectedTags, limit: input.limit });
        return toolResult(`Storage audit found ${analysis.totalInstalled} installed games using ${analysis.totalSizeFormatted}; the current plan identifies ${analysis.reclaimableFormatted} as reclaimable.`, { analysis, source: "local-steam:appmanifest + Steam library metadata", asOf: new Date().toISOString(), caveats: [commonCaveats.local, "This tool only plans. Use the separately confirmed steam_uninstall_game action for each actual uninstall."] });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_update_center",
    {
      title: "Steam Update Center",
      description: "Read local appmanifest update and schedule evidence without modifying Steam's private queue or configuration.",
      inputSchema: {}, outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async () => {
      try {
        const installed = await getInstalledGames(config.localLibraryPath);
        const analysis = analyzeUpdates(installed);
        return toolResult(`${analysis.needsAttention.length} of ${analysis.totalInstalled} installed games have manifest evidence that may need update attention; ${analysis.scheduled.length} have a future scheduled-auto-update time.`, { analysis, source: "local-steam:appmanifest", asOf: new Date().toISOString(), caveats: [analysis.caveat, "Steam may keep additional queue state outside appmanifests, so this is an audit rather than a complete queue replica."] });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_achievement_objectives",
    {
      title: "Steam Achievement Objectives",
      description: "List locked achievement objectives and global rarity, with explicit opt-in before revealing hidden titles/descriptions exposed by Steam's schema.",
      inputSchema: { appid: optionalAppIdSchema, name: optionalNameSchema, revealHiddenTitles: z.boolean().optional(), forceRefresh: forceRefreshSchema },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async (input) => {
      try {
        const { match } = await resolveGameFromLibrary(config, client, input);
        const appid = match?.item.appid ?? input.appid;
        if (!appid) return toolResult("Provide an appid, or a name matching an owned game.", { input }, true);
        const [progress, percentages] = await Promise.all([
          client.getPlayerAchievements({ appid, includeSchema: true }),
          client.getGlobalAchievementPercentages(appid).catch(() => [])
        ]);
        const objectives = achievementObjectives(progress, new Map(percentages.map((item) => [item.name, item.percent])), input.revealHiddenTitles ?? false);
        return toolResult(`${progress.gameName ?? match?.item.name ?? `App ${appid}`}: ${objectives.length} locked objectives; ${objectives.filter((item) => item.hidden).length} are hidden.`, { progress: { unlockedCount: progress.unlockedCount, totalCount: progress.totalCount, percentComplete: progress.percentComplete }, objectives, hiddenTitlesRevealed: input.revealHiddenTitles ?? false, match: buildMatchedPayload(match), caveats: ["Hidden titles/objectives are masked unless revealHiddenTitles=true.", "Steam often leaves hidden achievement descriptions blank; unavailable objectives are reported honestly and are never invented."] });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_plan_game_night",
    {
      title: "Plan Steam Game Night",
      description: "Find games shared with selected or currently visible friends, with online status and co-op/multiplayer Store metadata when available.",
      inputSchema: {
        friendSteamIds: z.array(z.string().regex(/^\d{17}$/)).max(12).optional(),
        friendNames: z.array(z.string()).max(12).optional(),
        maxFriends: z.number().int().positive().max(50).optional(),
        minFriendsOwning: z.number().int().positive().max(12).optional(),
        limit: z.number().int().positive().max(25).optional()
      },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    async (input) => {
      try {
        const lookupLimit = input.maxFriends ?? ((input.friendSteamIds?.length || input.friendNames?.length) ? 50 : 8);
        const requestedIds = new Set(input.friendSteamIds ?? []);
        const requestedNames = (input.friendNames ?? []).map((value) => value.toLowerCase());
        let friendListUnavailable = false;
        let friends: SteamFriend[];
        if (requestedIds.size > 0) {
          const profiles = await client.getProfiles([...requestedIds]);
          const profileById = new Map(profiles.map((profile) => [profile.steamid, profile]));
          friends = [...requestedIds].map((steamid) => ({ steamid, ...profileById.get(steamid) }));
        } else {
          try {
            friends = await client.getFriendList(config.steamId64, lookupLimit);
          } catch {
            friendListUnavailable = true;
            friends = [];
          }
        }
        const owned = await cachedOwnedGames(config, client, { includeAppInfo: true });
        const selected = friends.filter((friend) => requestedIds.size || requestedNames.length
          ? requestedIds.has(friend.steamid) || requestedNames.some((name) => friend.personaName?.toLowerCase().includes(name))
          : true)
          .sort((a, b) => Number(Boolean(b.gameAppId)) - Number(Boolean(a.gameAppId)) || (b.personaState ?? 0) - (a.personaState ?? 0))
          .slice(0, input.maxFriends ?? 8);
        const libraries: Array<{ friend: typeof selected[number]; games: NormalizedGame[]; unavailableOrEmpty: boolean }> = [];
        for (let index = 0; index < selected.length; index += 4) {
          const batch = selected.slice(index, index + 4);
          const results = await Promise.all(batch.map(async (friend) => {
            try { const games = await client.getOwnedGames({ steamid: friend.steamid, includeAppInfo: false }); return { friend, games, unavailableOrEmpty: games.length === 0 }; }
            catch { return { friend, games: [], unavailableOrEmpty: true }; }
          }));
          libraries.push(...results);
        }
        const counts = new Map<number, { game: NormalizedGame; friends: typeof selected }>();
        const ownById = new Map(owned.map((game) => [game.appid, game]));
        for (const library of libraries) for (const game of library.games) {
          const own = ownById.get(game.appid);
          if (!own) continue;
          const current = counts.get(game.appid) ?? { game: own, friends: [] };
          current.friends.push(library.friend);
          counts.set(game.appid, current);
        }
        const shared = [...counts.values()].filter((item) => item.friends.length >= (input.minFriendsOwning ?? 1)).sort((a, b) => b.friends.length - a.friends.length || b.game.playtimeForeverMinutes - a.game.playtimeForeverMinutes).slice(0, input.limit ?? 12);
        const details = await enrichStoreApps(config, shared.map((item) => ({ appid: item.game.appid, name: item.game.name ?? `App ${item.game.appid}`, isFree: false, genres: [], categories: [], developers: [], publishers: [], dlcAppids: [], demoAppids: [], platforms: { windows: false, mac: false, linux: false }, earlyAccess: false, storeUrl: `https://store.steampowered.com/app/${item.game.appid}/`, source: storeSources.appDetails, asOf: new Date().toISOString() })), shared.length);
        const detailsById = new Map(details.map((item) => [item.appid, item]));
        const suggestions = shared.map((item) => ({ ...item, store: detailsById.get(item.game.appid), multiplayerSignals: detailsById.get(item.game.appid)?.categories.filter((category) => /co-op|multi-player|shared\/split screen|remote play together/i.test(category)) ?? [] }));
        return toolResult(`Scanned ${selected.length} selected friends; ${libraries.filter((item) => !item.unavailableOrEmpty).length} exposed non-empty libraries and ${suggestions.length} shared-game suggestions met the threshold.`, { selectedFriends: selected, suggestions, friendListUnavailable, explicitSteamIdsUsed: requestedIds.size > 0, unavailableOrEmptyFriends: libraries.filter((item) => item.unavailableOrEmpty).map((item) => item.friend), caveats: ["Private or unavailable friend libraries are reported separately and never treated as proof that a friend owns nothing.", ...(friendListUnavailable ? ["Steam did not expose the configured account's friend list. Supply explicit friendSteamIds to plan without friend-list visibility."] : []), "Steam has no batch friend-library overlap API, so this tool bounds per-friend requests."] });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_weekly_brief",
    {
      title: "Steam Weekly Brief",
      description: "Create a Markdown-ready weekly brief with wishlist releases, demos, price drops, beta/playtest news, forgotten owned games, and optional new-game discovery.",
      inputSchema: { includeDiscovery: z.boolean().optional(), saveSnapshot: z.boolean().optional(), maxNewsApps: z.number().int().positive().max(100).optional(), maxMetadataApps: z.number().int().nonnegative().max(250).optional() },
      outputSchema,
      annotations: { readOnlyHint: true, idempotentHint: false }
    },
    async (input) => {
      try {
        const current = await fetchPublicWishlist(config, config.steamId64, input.maxMetadataApps);
        const previous = await readWishlistSnapshot(config);
        const changes = diffWishlist(previous, current.items);
        const news = await fetchWishlistNewsSignals(config, current.items, { sinceDays: 8, maxApps: input.maxNewsApps });
        const previouslySeen = new Set(previous?.seenNewsIds ?? []);
        const newNewsSignals = previous ? news.signals.filter((signal) => !previouslySeen.has(signal.newsId)) : [];
        if (input.saveSnapshot ?? true) await writeWishlistSnapshot(config, current.items, [...previouslySeen, ...news.signals.map((signal) => signal.newsId)]);
        const owned = await cachedOwnedGames(config, client, { includeAppInfo: true });
        const installed = await getInstalledGames(config.localLibraryPath).catch(() => []);
        const localDb = await readLocalDb(config).catch(() => undefined);
        const rediscover = recommendFromLibrary(owned, { preferUnplayed: true, preferInstalled: true, installedGames: installed, localRecords: localDb?.games, limit: 5 });
        const includeDiscovery = input.includeDiscovery ?? config.weeklyDiscoveryEnabled;
        const profile = await buildTasteProfile(config, owned);
        const recommendations = includeDiscovery ? await recommendFeaturedGames(config, owned, current.items, profile, 6) : [];
        const wishlist = { baselineCreated: changes.baselineCreated, changes, newNewsSignals };
        const markdown = renderWeeklyBrief({ generatedAt: new Date().toISOString(), wishlist, recommendations, rediscover, discoveryEnabled: includeDiscovery });
        return toolResult(`Weekly brief: ${changes.newlyReleased.length} releases, ${changes.newDemos.length} demos, ${changes.priceDrops.length} price drops, ${newNewsSignals.length} news signals, ${recommendations.length} new-game recommendations.`, { markdown, wishlist, tasteProfile: profile, recommendations, rediscover, discoveryEnabled: includeDiscovery, suggestedReportPath: config.weeklyReportPath, source: "steam-library-mcp:weekly-brief", asOf: new Date().toISOString(), caveats: ["The MCP returns Markdown; the optional companion script writes it to disk for schedulers and other hosts.", "Discovery is a local heuristic and can be disabled with STEAM_WEEKLY_DISCOVERY=false or includeDiscovery=false."] });
      } catch (error) { return errorResult(error); }
    }
  );

  server.registerTool(
    "steam_refresh_cache",
    {
      title: "Refresh Steam Cache",
      description: "Refresh cached Steam API data.",
      inputSchema: {
        target: z.enum(["all", "owned_games", "recent", "profile", "achievements"]).optional()
      },
      outputSchema
    },
    async (input) => {
      try {
        const target = input.target ?? "all";
        const removed = await clearCacheTarget(config, target);
        const refreshed: string[] = [];
        if (target === "all" || target === "owned_games") {
          await cachedOwnedGames(config, client, { includeAppInfo: true, forceRefresh: true });
          refreshed.push("owned_games");
        }
        if (target === "all" || target === "recent") {
          await cachedRecentGames(config, client, 10, true);
          refreshed.push("recent");
        }
        if (target === "all" || target === "profile") {
          await getOrSetCache(config, `profile_${config.steamId64}`, "steam-web-api:ISteamUser/GetPlayerSummaries/v2", true, () => client.getProfile(config.steamId64));
          refreshed.push("profile");
        }
        if (target === "achievements") {
          refreshed.push("achievements cache cleared; use steam_get_achievements for a specific appid/name to refill it");
        }
        return toolResult(`Cache target ${target} refreshed at ${new Date().toISOString()}.`, { target, removed, refreshed, asOf: new Date().toISOString(), source: "steam-library-mcp:cache" });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  if (config.enableActions) {
  server.registerTool(
    "steam_launch_game",
    {
      title: "Launch Steam Game",
      description: "Launch a Steam game locally using the Steam client.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        confirmText: z.string(),
        dryRun: dryRunSchema,
        allowUnownedLaunchFlow: z.boolean().optional()
      },
      outputSchema
    },
    async (input) => {
      const dryRun = input.dryRun ?? true;
      let appid: number | undefined;
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        appid = resolved.appid;
        requireConfirmation(`LAUNCH ${appid}`, input.confirmText);
        if (!resolved.owned && !input.allowUnownedLaunchFlow) {
          throw new Error("Refusing to launch because Steam API did not confirm this app is owned. Pass allowUnownedLaunchFlow=true only if you intentionally want Steam to handle the unowned app flow.");
        }
        const uri = steamRunUri(appid);
        if (!dryRun && !config.allowSteamProtocol) throw new Error("Steam protocol actions are disabled by STEAM_ALLOW_STEAM_PROTOCOL=false.");
        if (!dryRun) await openSteamUri(uri);
        await maybeAudit(config, { action: "steam_launch_game", appid, name: resolved.name, dryRun, status: dryRun ? "dry_run" : "success", message: dryRun ? "Dry-run launch preview." : "Opened Steam launch URI.", details: { uri, owned: resolved.owned } });
        return toolResult(dryRun ? `Dry run: would open ${uri}.` : `Opened ${uri}.`, { matchedGame: resolved.match?.item, owned: resolved.owned, uri, dryRun, launched: !dryRun, requiredConfirmation: `LAUNCH ${appid}`, source: "steam-library-mcp:actions", asOf: new Date().toISOString() });
      } catch (error) {
        await maybeAudit(config, { action: "steam_launch_game", appid, dryRun, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  const browserTools = [
    {
      name: "steam_open_store_page",
      title: "Open Steam Store Page",
      description: "Open the Steam store page for a game.",
      confirmPrefix: "OPEN STORE",
      urlBuilder: steamStoreUrl
    },
    {
      name: "steam_open_community_hub",
      title: "Open Steam Community Hub",
      description: "Open the Steam Community Hub for a game.",
      confirmPrefix: "OPEN COMMUNITY",
      urlBuilder: steamCommunityHubUrl
    },
    {
      name: "steam_open_achievements_page",
      title: "Open Steam Achievements Page",
      description: "Open the Steam achievements page for a game if enough profile/app data exists.",
      confirmPrefix: "OPEN ACHIEVEMENTS",
      urlBuilder: (appid: number) => steamAchievementsUrl(config.steamId64, appid)
    }
  ] as const;

  for (const browserTool of browserTools) {
    server.registerTool(
      browserTool.name,
      {
        title: browserTool.title,
        description: browserTool.description,
        inputSchema: {
          appid: optionalAppIdSchema,
          name: optionalNameSchema,
          confirmText: optionalConfirmSchema,
          dryRun: dryRunSchema
        },
        outputSchema
      },
      async (input) => {
        const dryRun = input.dryRun ?? true;
        let appid: number | undefined;
        try {
          assertActionsEnabled(config);
          if (!config.allowBrowserOpen) throw new Error("Browser-open actions are disabled by STEAM_ALLOW_BROWSER_OPEN=false.");
          const resolved = await resolveActionGame(config, client, input);
          appid = resolved.appid;
          requireOptionalConfirmation(config, `${browserTool.confirmPrefix} ${appid}`, input.confirmText);
          const url = browserTool.urlBuilder(appid);
          if (!dryRun) await openExternalUrl(url);
          await maybeAudit(config, { action: browserTool.name, appid, name: resolved.name, dryRun, status: dryRun ? "dry_run" : "success", message: dryRun ? "Dry-run browser-open preview." : "Opened Steam URL.", details: { url, owned: resolved.owned } });
          return toolResult(dryRun ? `Dry run: would open ${url}.` : `Opened ${url}.`, { matchedGame: resolved.match?.item, owned: resolved.owned, url, dryRun, opened: !dryRun, requiredConfirmation: config.requireConfirmation ? `${browserTool.confirmPrefix} ${appid}` : undefined, source: "steam-library-mcp:actions", asOf: new Date().toISOString() });
        } catch (error) {
          await maybeAudit(config, { action: browserTool.name, appid, dryRun, status: "rejected", message: redactSecrets(error) });
          return errorResult(error);
        }
      }
    );
  }

  server.registerTool(
    "steam_open_install_flow",
    {
      title: "Open Steam Install Flow",
      description: "Open Steam's install/launch flow for a game.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        confirmText: z.string(),
        dryRun: dryRunSchema
      },
      outputSchema
    },
    async (input) => {
      const dryRun = input.dryRun ?? true;
      let appid: number | undefined;
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        appid = resolved.appid;
        requireConfirmation(`INSTALL FLOW ${appid}`, input.confirmText);
        const uri = steamInstallUri(appid);
        if (!dryRun && !config.allowSteamProtocol) throw new Error("Steam protocol actions are disabled by STEAM_ALLOW_STEAM_PROTOCOL=false.");
        if (!dryRun) await openSteamUri(uri);
        await maybeAudit(config, { action: "steam_open_install_flow", appid, name: resolved.name, dryRun, status: dryRun ? "dry_run" : "success", message: dryRun ? "Dry-run install flow preview." : "Opened Steam install flow URI.", details: { uri, owned: resolved.owned } });
        return toolResult(
          dryRun ? `Dry run: would open ${uri}. Steam may prompt before installing.` : `Opened ${uri}. Steam may prompt before installing.`,
          { matchedGame: resolved.match?.item, owned: resolved.owned, uri, dryRun, opened: !dryRun, silentInstall: false, requiredConfirmation: `INSTALL FLOW ${appid}`, source: "steam-library-mcp:actions", asOf: new Date().toISOString() }
        );
      } catch (error) {
        await maybeAudit(config, { action: "steam_open_install_flow", appid, dryRun, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_uninstall_game",
    {
      title: "Uninstall Steam Game",
      description: "Preview or open Steam's native uninstall confirmation flow for a locally installed game. Never deletes files directly.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        confirmText: optionalConfirmSchema,
        dryRun: dryRunSchema
      },
      outputSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (input) => {
      const dryRun = input.dryRun ?? true;
      let appid: number | undefined;
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        appid = resolved.appid;
        const installed = (await getInstalledGames(config.localLibraryPath)).find((game) => game.appid === appid);
        if (!installed) throw new Error("Refusing to uninstall because the app was not found in local Steam library manifests.");
        const uri = steamUninstallUri(appid);
        const requiredConfirmation = `UNINSTALL ${appid}`;

        if (dryRun) {
          await maybeAudit(config, { action: "steam_uninstall_game", appid, name: installed.name ?? resolved.name, dryRun: true, status: "dry_run", message: "Dry-run uninstall preview.", details: { uri } });
          return toolResult(
            `Dry run: would ask you to confirm uninstalling ${installed.name ?? `App ${appid}`}, then open Steam's native uninstall flow. No files were changed.`,
            { installedGame: installed, uri, dryRun: true, opened: false, needsConfirmation: true, requiredConfirmation, steamWillConfirmAgain: true, source: "steam-library-mcp:actions", asOf: new Date().toISOString() }
          );
        }

        if (!config.allowUninstall) throw new Error("Uninstall actions are disabled by STEAM_ALLOW_UNINSTALL=false.");
        if (!config.allowSteamProtocol) throw new Error("Steam protocol actions are disabled by STEAM_ALLOW_STEAM_PROTOCOL=false.");
        const confirmation = await requestDestructiveConfirmation(server, requiredConfirmation, input.confirmText, installed.name ?? `App ${appid}`);
        if (confirmation === "declined") {
          await maybeAudit(config, { action: "steam_uninstall_game", appid, name: installed.name ?? resolved.name, dryRun: false, status: "rejected", message: "User declined uninstall confirmation." });
          return toolResult("Uninstall cancelled. Steam was not opened and no files were changed.", { installedGame: installed, uri, dryRun: false, opened: false, cancelled: true, source: "steam-library-mcp:actions", asOf: new Date().toISOString() });
        }
        if (confirmation === "unsupported") {
          return toolResult(
            `Your MCP client cannot show the built-in confirmation form. Ask the user to approve, then call this tool again with confirmText exactly equal to ${requiredConfirmation}.`,
            { installedGame: installed, uri, dryRun: false, opened: false, needsConfirmation: true, requiredConfirmation, source: "steam-library-mcp:actions", asOf: new Date().toISOString() }
          );
        }

        await openSteamUri(uri);
        await maybeAudit(config, { action: "steam_uninstall_game", appid, name: installed.name ?? resolved.name, dryRun: false, status: "success", message: "Opened Steam native uninstall confirmation flow.", details: { uri, confirmation } });
        return toolResult(
          `Opened Steam's native uninstall confirmation flow for ${installed.name ?? `App ${appid}`}. Steam still requires its own confirmation before uninstalling.`,
          { installedGame: installed, uri, dryRun: false, opened: true, confirmationMethod: confirmation, steamWillConfirmAgain: true, silentUninstall: false, source: "steam-library-mcp:actions", asOf: new Date().toISOString() }
        );
      } catch (error) {
        await maybeAudit(config, { action: "steam_uninstall_game", appid, dryRun, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_prepare_game_night_invites",
    {
      title: "Prepare Steam Game Night Invites",
      description: "Preview a user-written message and, after exact confirmation, open up to four existing friends' Steam chat windows. It never presses Send.",
      inputSchema: {
        friendSteamIds: z.array(z.string().regex(/^\d{17}$/)).max(4).optional(),
        friendNames: z.array(z.string().min(1)).max(4).optional(),
        allowUnverifiedRecipients: z.boolean().optional(),
        message: z.string().min(1).max(2000),
        confirmText: optionalConfirmSchema,
        dryRun: dryRunSchema
      },
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (input) => {
      const dryRun = input.dryRun ?? true;
      try {
        assertActionsEnabled(config);
        const ids = new Set(input.friendSteamIds ?? []);
        const names = (input.friendNames ?? []).map((value) => value.toLowerCase());
        let friends: SteamFriend[] = [];
        let recipientsVerifiedAsFriends = true;
        try {
          friends = await client.getFriendList(config.steamId64, 200);
        } catch {
          if (ids.size === 0 || !input.allowUnverifiedRecipients) {
            throw new Error("Steam did not expose the friend list. Supply explicit friendSteamIds with allowUnverifiedRecipients=true to preview/open those exact chat recipients.");
          }
          recipientsVerifiedAsFriends = false;
          const profiles = await client.getProfiles([...ids]);
          const profileById = new Map(profiles.map((profile) => [profile.steamid, profile]));
          friends = [...ids].map((steamid) => ({ steamid, ...profileById.get(steamid) }));
        }
        const recipients = friends.filter((friend) => ids.has(friend.steamid) || names.some((name) => friend.personaName?.toLowerCase().includes(name))).slice(0, 4);
        if (recipients.length === 0) throw new Error("No existing Steam friends matched the supplied Steam IDs or names.");
        const uris = recipients.map((friend) => ({ steamid: friend.steamid, personaName: friend.personaName, uri: steamFriendMessageUri(friend.steamid) }));
        const expected = `OPEN CHATS ${recipients.length}`;
        if (!dryRun) {
          requireOptionalConfirmation(config, expected, input.confirmText);
          if (!config.allowSteamProtocol) throw new Error("Steam protocol actions are disabled by STEAM_ALLOW_STEAM_PROTOCOL=false.");
          for (const item of uris) await openSteamUri(item.uri);
        }
        await maybeAudit(config, { action: "steam_prepare_game_night_invites", dryRun, status: dryRun ? "dry_run" : "success", message: dryRun ? "Previewed friend chat openings." : "Opened Steam friend chat windows; no messages sent.", details: { recipientSteamIds: recipients.map((friend) => friend.steamid), messageLength: input.message.length } });
        return toolResult(dryRun ? `Preview ready for ${recipients.length} recipients. To open the chat windows, call again with dryRun=false and confirmText exactly ${expected}.` : `Opened ${recipients.length} Steam chat windows. The message was not sent; paste/review it and press Send yourself.`, { recipients, recipientsVerifiedAsFriends, message: input.message, uris, dryRun, requiredConfirmation: expected, sent: false, caveats: ["The supported Steam Web API has no personal-chat send method.", ...(recipientsVerifiedAsFriends ? [] : ["Friend-list privacy prevented verification; the exact recipient IDs were explicitly supplied with allowUnverifiedRecipients=true."]), "This tool never handles Steam sessions/cookies and never presses Send."] });
      } catch (error) {
        await maybeAudit(config, { action: "steam_prepare_game_night_invites", dryRun, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_open_download_manager",
    {
      title: "Open Steam Download Manager",
      description: "Preview or open Steam's Downloads page after exact confirmation. It does not reorder, reschedule, or start downloads itself.",
      inputSchema: { confirmText: optionalConfirmSchema, dryRun: dryRunSchema },
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (input) => {
      const dryRun = input.dryRun ?? true;
      try {
        assertActionsEnabled(config);
        const uri = steamDownloadsUri();
        if (!dryRun) {
          requireOptionalConfirmation(config, "OPEN DOWNLOADS", input.confirmText);
          if (!config.allowSteamProtocol) throw new Error("Steam protocol actions are disabled by STEAM_ALLOW_STEAM_PROTOCOL=false.");
          await openSteamUri(uri);
        }
        await maybeAudit(config, { action: "steam_open_download_manager", dryRun, status: dryRun ? "dry_run" : "success", message: dryRun ? "Previewed Steam Downloads opener." : "Opened Steam Downloads." });
        return toolResult(dryRun ? "Dry-run only. Call again with dryRun=false and confirmText exactly OPEN DOWNLOADS." : "Opened Steam Downloads. No queue or schedule was changed.", { uri, dryRun, requiredConfirmation: "OPEN DOWNLOADS" });
      } catch (error) {
        await maybeAudit(config, { action: "steam_open_download_manager", dryRun, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_add_local_game_note",
    {
      title: "Add Local Steam Game Note",
      description: "Add a local note about a game in the MCP's own local database.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        note: z.string().min(1),
        confirmText: optionalConfirmSchema
      },
      outputSchema
    },
    async (input) => {
      let appid: number | undefined;
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        appid = resolved.appid;
        requireOptionalConfirmation(config, `NOTE ${appid}`, input.confirmText);
        const record = await addLocalGameNote(config, appid, input.note, resolved.name);
        await maybeAudit(config, { action: "steam_add_local_game_note", appid, name: resolved.name, status: "success", message: "Saved local game note." });
        return toolResult(`Saved local note for ${resolved.name ?? `App ${appid}`}.`, { savedNote: record.notes.at(-1), record, localDbPath: config.localDbPath, source: "steam-library-mcp:local-db", asOf: record.updatedAt });
      } catch (error) {
        await maybeAudit(config, { action: "steam_add_local_game_note", appid, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_set_local_backlog_status",
    {
      title: "Set Local Steam Backlog Status",
      description: "Set my local backlog status for a game.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        status: z.enum(["want_to_play", "playing", "paused", "finished", "dropped", "revisit_later"]),
        confirmText: optionalConfirmSchema
      },
      outputSchema
    },
    async (input) => {
      let appid: number | undefined;
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        appid = resolved.appid;
        requireOptionalConfirmation(config, `SET STATUS ${appid}`, input.confirmText);
        const record = await setLocalBacklogStatus(config, appid, input.status as BacklogStatus, resolved.name);
        await maybeAudit(config, { action: "steam_set_local_backlog_status", appid, name: resolved.name, status: "success", message: `Set local backlog status to ${input.status}.` });
        return toolResult(`Set local backlog status for ${resolved.name ?? `App ${appid}`} to ${input.status}.`, { record, localDbPath: config.localDbPath, source: "steam-library-mcp:local-db", asOf: record.updatedAt });
      } catch (error) {
        await maybeAudit(config, { action: "steam_set_local_backlog_status", appid, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_set_local_mood_tags",
    {
      title: "Set Local Steam Mood Tags",
      description: "Set local personal tags for a game.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema,
        tags: z.array(z.string()).max(50),
        confirmText: optionalConfirmSchema
      },
      outputSchema
    },
    async (input) => {
      let appid: number | undefined;
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        appid = resolved.appid;
        requireOptionalConfirmation(config, `SET TAGS ${appid}`, input.confirmText);
        const record = await setLocalMoodTags(config, appid, input.tags, resolved.name);
        await maybeAudit(config, { action: "steam_set_local_mood_tags", appid, name: resolved.name, status: "success", message: "Set local mood tags." });
        return toolResult(`Set ${record.moodTags.length} local mood tags for ${resolved.name ?? `App ${appid}`}.`, { record, localDbPath: config.localDbPath, source: "steam-library-mcp:local-db", asOf: record.updatedAt });
      } catch (error) {
        await maybeAudit(config, { action: "steam_set_local_mood_tags", appid, status: "rejected", message: redactSecrets(error) });
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_get_local_game_notes",
    {
      title: "Get Local Steam Game Notes",
      description: "Read local notes, backlog status, and personal tags for a game.",
      inputSchema: {
        appid: optionalAppIdSchema,
        name: optionalNameSchema
      },
      outputSchema
    },
    async (input) => {
      try {
        assertActionsEnabled(config);
        const resolved = await resolveActionGame(config, client, input);
        const record = await getLocalGameRecord(config, resolved.appid);
        return toolResult(
          record ? `Found local notes for ${record.name ?? `App ${record.appid}`}.` : `No local notes found for ${resolved.name ?? `App ${resolved.appid}`}.`,
          { record, localDbPath: config.localDbPath, source: "steam-library-mcp:local-db", asOf: new Date().toISOString() }
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "steam_action_history",
    {
      title: "Steam Action History",
      description: "Show recent local action history from the MCP audit log.",
      inputSchema: { limit: z.number().int().positive().optional() },
      outputSchema
    },
    async (input) => {
      try {
        assertActionsEnabled(config);
        const records = await readActionAuditLog(config, limit(input.limit, 20, 200));
        return toolResult(`Returned ${records.length} local Steam MCP action audit records.`, { records, actionLogPath: config.actionLogPath, source: "steam-library-mcp:audit-log", asOf: new Date().toISOString() });
      } catch (error) {
        return errorResult(error);
      }
    }
  );
  }

  return server;
}

export async function main(): Promise<void> {
  const config = loadConfig();
  const server = createServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isDirectEntryPoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isDirectEntryPoint()) {
  main().catch((error) => {
    logError("steam-library-mcp failed:", error);
    process.exitCode = 1;
  });
}
