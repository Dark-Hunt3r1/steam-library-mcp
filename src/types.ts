export type SortBy = "name" | "playtime" | "recent" | "appid";
export type SortDirection = "asc" | "desc";

export type BacklogStatus =
  | "want_to_play"
  | "playing"
  | "paused"
  | "finished"
  | "dropped"
  | "revisit_later";

export interface AppConfig {
  steamApiKey: string;
  steamId64: string;
  steamVanityName?: string;
  includePlayedFreeGames: boolean;
  cacheTtlHours: number;
  cacheDir: string;
  localLibraryPath?: string;
  requestTimeoutMs: number;
  enableActions: boolean;
  requireConfirmation: boolean;
  allowBrowserOpen: boolean;
  allowSteamProtocol: boolean;
  allowUninstall: boolean;
  allowLaunchArgs: boolean;
  allowLocalNotes: boolean;
  actionLogPath: string;
  actionLogMaxBytes: number;
  actionLogMaxBackups: number;
  localDbPath: string;
  localDbMaxBytes: number;
  localNotesPerGame: number;
  localNoteMaxChars: number;
  wishlistStatePath: string;
  wishlistMetadataMaxApps: number;
  storeCountry: string;
  storeLanguage: string;
  weeklyDiscoveryEnabled: boolean;
  tasteSampleSize: number;
  discoveryMaxCandidates: number;
  weeklyReportPath: string;
}

export interface SourceStamped {
  source: string;
  asOf: string;
  caveats?: string[];
}

export interface NormalizedProfile extends SourceStamped {
  steamid: string;
  personaName?: string;
  profileUrl?: string;
  avatar?: string;
  avatarMedium?: string;
  avatarFull?: string;
  communityVisibilityState?: number;
  profileState?: number;
  lastLogoff?: number;
}

export interface NormalizedGame extends SourceStamped {
  appid: number;
  name?: string;
  playtimeForeverMinutes: number;
  playtimeForeverHours: number;
  playtimeTwoWeeksMinutes?: number;
  lastPlayedUnix?: number;
  lastPlayedIso?: string;
  iconHash?: string;
  iconUrl?: string;
  logoHash?: string;
  logoUrl?: string;
}

export interface RecentGame extends NormalizedGame {
  playtimeTwoWeeksMinutes: number;
}

export interface AchievementSchemaItem {
  name: string;
  displayName?: string;
  description?: string;
  icon?: string;
  iconGray?: string;
  hidden?: boolean;
}

export interface PlayerAchievement {
  apiName: string;
  achieved: boolean;
  unlockTime?: number;
  unlockTimeIso?: string;
  displayName?: string;
  description?: string;
  icon?: string;
  iconGray?: string;
  hidden?: boolean;
}

export interface AchievementProgress extends SourceStamped {
  appid: number;
  gameName?: string;
  unlockedCount: number;
  totalCount: number;
  percentComplete: number;
  unlocked: PlayerAchievement[];
  locked: PlayerAchievement[];
}

export interface InstalledGame {
  appid: number;
  name?: string;
  libraryPath: string;
  manifestPath: string;
  installDir?: string;
  installPath?: string;
  sizeOnDiskBytes?: number;
  stateFlags?: string;
  buildId?: string;
  lastUpdatedUnix?: number;
  lastUpdatedIso?: string;
  scheduledAutoUpdateUnix?: number;
  scheduledAutoUpdateIso?: string;
  bytesToDownload?: number;
  bytesDownloaded?: number;
  bytesToStage?: number;
  bytesStaged?: number;
}

export interface CachedEnvelope<T> {
  asOf: string;
  source: string;
  ttlHours: number;
  payload: T;
}

export interface CacheReadResult<T> {
  hit: boolean;
  stale: boolean;
  path: string;
  envelope?: CachedEnvelope<T>;
}

export interface MatchResult<T> {
  item: T;
  score: number;
  reason: string;
}

export interface Recommendation {
  game: NormalizedGame;
  score: number;
  reasons: string[];
  installed?: boolean;
  local?: LocalGameRecord;
}

export interface LocalGameRecord {
  appid: number;
  name?: string;
  notes: LocalNote[];
  backlogStatus?: BacklogStatus;
  moodTags: string[];
  updatedAt: string;
}

export interface LocalNote {
  id: string;
  note: string;
  createdAt: string;
}

export interface LocalDb {
  version: 1;
  games: Record<string, LocalGameRecord>;
}

export interface ActionAuditRecord {
  id: string;
  action: string;
  appid?: number;
  name?: string;
  dryRun?: boolean;
  status: "success" | "rejected" | "dry_run" | "error";
  message: string;
  at: string;
  details?: Record<string, unknown>;
}

export interface WishlistItem {
  appid: number;
  name: string;
  priority?: number;
  addedAtUnix?: number;
  addedAtIso?: string;
  releaseDateUnix?: number;
  releaseDateIso?: string;
  releaseString?: string;
  isReleased: boolean;
  hasDemo: boolean;
  metadataAvailable: boolean;
  type?: string;
  tags: string[];
  currency?: string;
  initialPriceCents?: number;
  finalPriceCents?: number;
  discountPercent?: number;
  capsuleUrl?: string;
  storeUrl: string;
}

export interface WishlistNewsSignal {
  appid: number;
  gameName: string;
  newsId: string;
  title: string;
  url?: string;
  publishedAtUnix: number;
  publishedAtIso: string;
  matchedTerms: string[];
}

export interface WishlistSnapshotItem {
  appid: number;
  name: string;
  releaseDateUnix?: number;
  releaseString?: string;
  isReleased: boolean;
  hasDemo: boolean;
  metadataAvailable: boolean;
  currency?: string;
  initialPriceCents?: number;
  finalPriceCents?: number;
  discountPercent?: number;
}

export interface SteamFriend {
  steamid: string;
  relationship?: string;
  friendSinceUnix?: number;
  friendSinceIso?: string;
  personaName?: string;
  profileUrl?: string;
  avatar?: string;
  personaState?: number;
  gameAppId?: number;
  gameExtraInfo?: string;
}

export interface GlobalAchievementPercentage {
  name: string;
  percent: number;
}

export interface WishlistSnapshot {
  version: 1;
  identityHash: string;
  checkedAt: string;
  items: Record<string, WishlistSnapshotItem>;
  seenNewsIds: string[];
}

export interface SteamOwnedGamesResponse {
  response?: {
    game_count?: number;
    games?: SteamOwnedGameRaw[];
  };
}

export interface SteamOwnedGameRaw {
  appid: number;
  name?: string;
  playtime_forever?: number;
  playtime_2weeks?: number;
  rtime_last_played?: number;
  img_icon_url?: string;
  img_logo_url?: string;
}

export interface SteamRecentGamesResponse {
  response?: {
    total_count?: number;
    games?: SteamOwnedGameRaw[];
  };
}

export interface SteamPlayerSummariesResponse {
  response?: {
    players?: SteamPlayerSummaryRaw[];
  };
}

export interface SteamPlayerSummaryRaw {
  steamid: string;
  personaname?: string;
  profileurl?: string;
  avatar?: string;
  avatarmedium?: string;
  avatarfull?: string;
  communityvisibilitystate?: number;
  profilestate?: number;
  lastlogoff?: number;
  personastate?: number;
  gameid?: string;
  gameextrainfo?: string;
}

export interface SteamFriendListResponse {
  friendslist?: {
    friends?: Array<{
      steamid: string;
      relationship?: string;
      friend_since?: number;
    }>;
  };
}

export interface SteamGlobalAchievementPercentagesResponse {
  achievementpercentages?: {
    achievements?: Array<{
      name?: string;
      percent?: number;
    }>;
  };
}

export interface SteamResolveVanityResponse {
  response?: {
    success?: number;
    steamid?: string;
    message?: string;
  };
}

export interface SteamPlayerAchievementsResponse {
  playerstats?: {
    steamID?: string;
    gameName?: string;
    achievements?: Array<{
      apiname: string;
      achieved: number;
      unlocktime?: number;
    }>;
    success?: boolean;
    error?: string;
  };
}

export interface SteamSchemaForGameResponse {
  game?: {
    gameName?: string;
    availableGameStats?: {
      achievements?: Array<{
        name: string;
        displayName?: string;
        description?: string;
        icon?: string;
        icongray?: string;
        hidden?: number;
      }>;
    };
  };
}
