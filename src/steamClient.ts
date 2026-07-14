import type {
  AchievementProgress,
  AchievementSchemaItem,
  AppConfig,
  GlobalAchievementPercentage,
  NormalizedGame,
  NormalizedProfile,
  PlayerAchievement,
  RecentGame,
  SteamOwnedGameRaw,
  SteamOwnedGamesResponse,
  SteamFriend,
  SteamFriendListResponse,
  SteamGlobalAchievementPercentagesResponse,
  SteamPlayerAchievementsResponse,
  SteamPlayerSummariesResponse,
  SteamRecentGamesResponse,
  SteamResolveVanityResponse,
  SteamSchemaForGameResponse
} from "./types.js";
import { redactSecrets } from "./config.js";
import { hours, isoFromUnix } from "./format.js";

const STEAM_API_BASE = "https://api.steampowered.com";

export class SteamApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly url?: string
  ) {
    super(message);
    this.name = "SteamApiError";
  }
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

function serviceUrl(interfaceName: string, method: string, version: string, key: string, input: Record<string, unknown>): URL {
  const url = new URL(`/${interfaceName}/${method}/${version}/`, STEAM_API_BASE);
  url.searchParams.set("key", key);
  url.searchParams.set("input_json", JSON.stringify(input));
  return url;
}

function queryUrl(interfaceName: string, method: string, version: string, query: Record<string, string | number | boolean>): URL {
  const url = new URL(`/${interfaceName}/${method}/${version}/`, STEAM_API_BASE);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, String(value));
  }
  return url;
}

function statusExplanation(status: number): string {
  if (status === 401 || status === 403) {
    return "Steam rejected the request. Check STEAM_API_KEY, SteamID64, profile privacy, game-details privacy, and private-game visibility.";
  }
  if (status === 429) {
    return "Steam rate-limited the request. Wait and retry, or use cached results without forceRefresh.";
  }
  return `Steam API returned HTTP ${status}.`;
}

function normalizeGame(raw: SteamOwnedGameRaw, source: string, asOf: string): NormalizedGame {
  const iconHash = raw.img_icon_url || undefined;
  const logoHash = raw.img_logo_url || undefined;
  const lastPlayedUnix = raw.rtime_last_played && raw.rtime_last_played > 0 ? raw.rtime_last_played : undefined;
  return {
    appid: raw.appid,
    name: raw.name,
    playtimeForeverMinutes: raw.playtime_forever ?? 0,
    playtimeForeverHours: hours(raw.playtime_forever ?? 0),
    playtimeTwoWeeksMinutes: raw.playtime_2weeks,
    lastPlayedUnix,
    lastPlayedIso: isoFromUnix(lastPlayedUnix),
    iconHash,
    iconUrl: iconHash ? `https://media.steampowered.com/steamcommunity/public/images/apps/${raw.appid}/${iconHash}.jpg` : undefined,
    logoHash,
    logoUrl: logoHash ? `https://media.steampowered.com/steamcommunity/public/images/apps/${raw.appid}/${logoHash}.jpg` : undefined,
    source,
    asOf
  };
}

function normalizeSchema(response: SteamSchemaForGameResponse): Map<string, AchievementSchemaItem> {
  const achievements = response.game?.availableGameStats?.achievements ?? [];
  return new Map(
    achievements.map((achievement) => [
      achievement.name,
      {
        name: achievement.name,
        displayName: achievement.displayName,
        description: achievement.description,
        icon: achievement.icon,
        iconGray: achievement.icongray,
        hidden: achievement.hidden === 1
      }
    ])
  );
}

export class SteamClient {
  constructor(
    private readonly config: AppConfig,
    private readonly fetchImpl: FetchLike = fetch
  ) {}

  private async requestJson<T>(url: URL): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
    const redactedUrl = redactSecrets(url.toString(), this.config.steamApiKey);
    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal
      });
      const text = await response.text();
      if (!response.ok) {
        throw new SteamApiError(`${statusExplanation(response.status)} URL: ${redactedUrl}`, response.status, redactedUrl);
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new SteamApiError(`Steam returned non-JSON data for ${redactedUrl}.`, response.status, redactedUrl);
      }
    } catch (error) {
      if (error instanceof SteamApiError) throw error;
      if ((error as Error).name === "AbortError") {
        throw new SteamApiError(`Steam request timed out after ${this.config.requestTimeoutMs}ms. URL: ${redactedUrl}`, undefined, redactedUrl);
      }
      throw new SteamApiError(redactSecrets(error, this.config.steamApiKey), undefined, redactedUrl);
    } finally {
      clearTimeout(timeout);
    }
  }

  async resolveVanityUrl(vanityName: string): Promise<{ steamid?: string; message: string; success: boolean; source: string; asOf: string }> {
    const source = "steam-web-api:ISteamUser/ResolveVanityURL/v1";
    const asOf = new Date().toISOString();
    const data = await this.requestJson<SteamResolveVanityResponse>(
      queryUrl("ISteamUser", "ResolveVanityURL", "v1", {
        key: this.config.steamApiKey,
        vanityurl: vanityName
      })
    );
    const response = data.response;
    const success = response?.success === 1 && Boolean(response.steamid);
    return {
      steamid: response?.steamid,
      message: success ? "Vanity URL resolved." : response?.message ?? "No Steam user found for that vanity URL.",
      success,
      source,
      asOf
    };
  }

  async getProfile(steamid = this.config.steamId64): Promise<NormalizedProfile | undefined> {
    const source = "steam-web-api:ISteamUser/GetPlayerSummaries/v2";
    const asOf = new Date().toISOString();
    const data = await this.requestJson<SteamPlayerSummariesResponse>(
      queryUrl("ISteamUser", "GetPlayerSummaries", "v2", {
        key: this.config.steamApiKey,
        steamids: steamid
      })
    );
    const player = data.response?.players?.[0];
    if (!player) return undefined;
    return {
      steamid: player.steamid,
      personaName: player.personaname,
      profileUrl: player.profileurl,
      avatar: player.avatar,
      avatarMedium: player.avatarmedium,
      avatarFull: player.avatarfull,
      communityVisibilityState: player.communityvisibilitystate,
      profileState: player.profilestate,
      lastLogoff: player.lastlogoff,
      source,
      asOf
    };
  }

  async getProfiles(steamids: string[]): Promise<SteamFriend[]> {
    const unique = [...new Set(steamids)].filter((value) => /^\d{17}$/.test(value)).slice(0, 100);
    if (unique.length === 0) return [];
    const data = await this.requestJson<SteamPlayerSummariesResponse>(
      queryUrl("ISteamUser", "GetPlayerSummaries", "v2", {
        key: this.config.steamApiKey,
        steamids: unique.join(",")
      })
    );
    return (data.response?.players ?? []).map((player) => ({
      steamid: player.steamid,
      personaName: player.personaname,
      profileUrl: player.profileurl,
      avatar: player.avatarmedium ?? player.avatar,
      personaState: player.personastate,
      gameAppId: player.gameid && /^\d+$/.test(player.gameid) ? Number(player.gameid) : undefined,
      gameExtraInfo: player.gameextrainfo
    }));
  }

  async getFriendList(steamid = this.config.steamId64, maxFriends = 100): Promise<SteamFriend[]> {
    const data = await this.requestJson<SteamFriendListResponse>(
      queryUrl("ISteamUser", "GetFriendList", "v1", {
        key: this.config.steamApiKey,
        steamid,
        relationship: "friend"
      })
    );
    const raw = (data.friendslist?.friends ?? []).slice(0, Math.max(1, Math.min(maxFriends, 200)));
    const profiles: SteamFriend[] = [];
    for (let index = 0; index < raw.length; index += 100) {
      profiles.push(...await this.getProfiles(raw.slice(index, index + 100).map((friend) => friend.steamid)));
    }
    const profilesById = new Map(profiles.map((profile) => [profile.steamid, profile]));
    return raw.map((friend) => ({
      ...profilesById.get(friend.steamid),
      steamid: friend.steamid,
      relationship: friend.relationship,
      friendSinceUnix: friend.friend_since,
      friendSinceIso: isoFromUnix(friend.friend_since)
    }));
  }

  async getOwnedGames(input: {
    steamid?: string;
    includeFreePlayed?: boolean;
    includeAppInfo?: boolean;
  } = {}): Promise<NormalizedGame[]> {
    const source = "steam-web-api:IPlayerService/GetOwnedGames/v1";
    const asOf = new Date().toISOString();
    const data = await this.requestJson<SteamOwnedGamesResponse>(
      serviceUrl("IPlayerService", "GetOwnedGames", "v1", this.config.steamApiKey, {
        steamid: input.steamid ?? this.config.steamId64,
        include_appinfo: input.includeAppInfo ?? true,
        include_played_free_games: input.includeFreePlayed ?? this.config.includePlayedFreeGames
      })
    );
    return (data.response?.games ?? []).map((game) => normalizeGame(game, source, asOf));
  }

  async getRecentlyPlayedGames(input: { steamid?: string; count?: number } = {}): Promise<RecentGame[]> {
    const source = "steam-web-api:IPlayerService/GetRecentlyPlayedGames/v1";
    const asOf = new Date().toISOString();
    const data = await this.requestJson<SteamRecentGamesResponse>(
      serviceUrl("IPlayerService", "GetRecentlyPlayedGames", "v1", this.config.steamApiKey, {
        steamid: input.steamid ?? this.config.steamId64,
        count: input.count ?? 10
      })
    );
    return (data.response?.games ?? []).map((game) => ({
      ...normalizeGame(game, source, asOf),
      playtimeTwoWeeksMinutes: game.playtime_2weeks ?? 0
    }));
  }

  async getAchievementSchema(appid: number): Promise<Map<string, AchievementSchemaItem>> {
    const data = await this.requestJson<SteamSchemaForGameResponse>(
      queryUrl("ISteamUserStats", "GetSchemaForGame", "v2", {
        key: this.config.steamApiKey,
        appid
      })
    );
    return normalizeSchema(data);
  }

  async getPlayerAchievements(input: {
    appid: number;
    steamid?: string;
    includeSchema?: boolean;
  }): Promise<AchievementProgress> {
    const source = "steam-web-api:ISteamUserStats/GetPlayerAchievements/v1";
    const asOf = new Date().toISOString();
    const data = await this.requestJson<SteamPlayerAchievementsResponse>(
      queryUrl("ISteamUserStats", "GetPlayerAchievements", "v1", {
        key: this.config.steamApiKey,
        steamid: input.steamid ?? this.config.steamId64,
        appid: input.appid
      })
    );

    const stats = data.playerstats;
    if (stats?.success === false || stats?.error) {
      throw new SteamApiError(
        `Steam did not expose achievements for app ${input.appid}: ${stats.error ?? "profile/game privacy or no achievements available"}.`
      );
    }

    const schema = input.includeSchema ? await this.getAchievementSchema(input.appid) : new Map<string, AchievementSchemaItem>();
    const achievements = stats?.achievements ?? [];
    const normalized: PlayerAchievement[] = achievements.map((achievement) => {
      const schemaItem = schema.get(achievement.apiname);
      const unlockTime = achievement.unlocktime && achievement.unlocktime > 0 ? achievement.unlocktime : undefined;
      return {
        apiName: achievement.apiname,
        achieved: achievement.achieved === 1,
        unlockTime,
        unlockTimeIso: isoFromUnix(unlockTime),
        displayName: schemaItem?.displayName,
        description: schemaItem?.description,
        icon: schemaItem?.icon,
        iconGray: schemaItem?.iconGray,
        hidden: schemaItem?.hidden
      };
    });

    if (schema.size > normalized.length) {
      const existing = new Set(normalized.map((achievement) => achievement.apiName));
      for (const item of schema.values()) {
        if (!existing.has(item.name)) {
          normalized.push({
            apiName: item.name,
            achieved: false,
            displayName: item.displayName,
            description: item.description,
            icon: item.icon,
            iconGray: item.iconGray,
            hidden: item.hidden
          });
        }
      }
    }

    const unlocked = normalized.filter((achievement) => achievement.achieved);
    const locked = normalized.filter((achievement) => !achievement.achieved);
    const totalCount = normalized.length;
    return {
      appid: input.appid,
      gameName: stats?.gameName,
      unlockedCount: unlocked.length,
      totalCount,
      percentComplete: totalCount === 0 ? 0 : Math.round((unlocked.length / totalCount) * 1000) / 10,
      unlocked,
      locked,
      source,
      asOf
    };
  }

  async getGlobalAchievementPercentages(appid: number): Promise<GlobalAchievementPercentage[]> {
    const data = await this.requestJson<SteamGlobalAchievementPercentagesResponse>(
      queryUrl("ISteamUserStats", "GetGlobalAchievementPercentagesForApp", "v2", { gameid: appid })
    );
    return (data.achievementpercentages?.achievements ?? [])
      .flatMap((item) => item.name && Number.isFinite(item.percent) ? [{ name: item.name, percent: Number(item.percent) }] : [])
      .sort((a, b) => a.percent - b.percent);
  }
}
