import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  AppConfig,
  WishlistItem,
  WishlistNewsSignal,
  WishlistSnapshot,
  WishlistSnapshotItem
} from "./types.js";

const WISHLIST_SOURCE = "steam-web-api:IWishlistService/GetWishlist/v1 (undocumented)";
const STORE_METADATA_SOURCE = "steam-store:api/appdetails (undocumented)";
const NEWS_SOURCE = "steam-web-api:ISteamNews/GetNewsForApp/v2";
const SIGNAL_TERMS = [
  "playtest",
  "play test",
  "beta",
  "demo",
  "alpha",
  "technical test",
  "closed test",
  "open test",
  "free weekend"
];

interface RawWishlistServiceItem {
  appid?: unknown;
  priority?: unknown;
  date_added?: unknown;
}

interface WishlistServiceResponse {
  response?: {
    items?: RawWishlistServiceItem[];
  };
}

interface RawStoreMetadata {
  type?: unknown;
  name?: unknown;
  header_image?: unknown;
  capsule_image?: unknown;
  genres?: Array<{ description?: unknown }>;
  release_date?: {
    coming_soon?: unknown;
    date?: unknown;
  };
  demos?: unknown[];
  price_overview?: {
    currency?: unknown;
    initial?: unknown;
    final?: unknown;
    discount_percent?: unknown;
  };
}

interface RawStoreAppDetailsResponse {
  success?: unknown;
  data?: RawStoreMetadata;
}

interface RawNewsItem {
  gid?: unknown;
  title?: unknown;
  url?: unknown;
  date?: unknown;
  contents?: unknown;
}

interface SteamNewsResponse {
  appnews?: {
    newsitems?: RawNewsItem[];
  };
}

export type WishlistFetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface WishlistFetchResult {
  items: WishlistItem[];
  metadataAppsRequested: number;
  metadataAppsLoaded: number;
  metadataTruncated: boolean;
  source: string;
  metadataSource: string;
  asOf: string;
}

export interface WishlistDiff {
  baselineCreated: boolean;
  newlyAdded: WishlistItem[];
  removed: WishlistSnapshotItem[];
  newlyReleased: WishlistItem[];
  newDemos: WishlistItem[];
  priceDrops: Array<{
    appid: number;
    name: string;
    currency?: string;
    previousPriceCents?: number;
    currentPriceCents?: number;
    discountPercent?: number;
  }>;
  releaseDateChanges: Array<{
    appid: number;
    name: string;
    previousReleaseDateUnix?: number;
    currentReleaseDateUnix?: number;
    previousReleaseString?: string;
    currentReleaseString?: string;
  }>;
}

function optionalNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isoFromUnix(value: number | undefined): string | undefined {
  if (!value || value <= 0) return undefined;
  return new Date(value * 1000).toISOString();
}

function parseStoreReleaseDate(value: unknown): number | undefined {
  const text = optionalString(value);
  if (!text) return undefined;
  const milliseconds = Date.parse(text);
  return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1000) : undefined;
}

function fallbackWishlistItem(raw: RawWishlistServiceItem): WishlistItem | undefined {
  const appid = optionalNumber(raw.appid);
  if (!appid || !Number.isSafeInteger(appid) || appid <= 0) return undefined;
  const addedAtUnix = optionalNumber(raw.date_added);
  return {
    appid,
    name: `App ${appid}`,
    priority: optionalNumber(raw.priority),
    addedAtUnix,
    addedAtIso: isoFromUnix(addedAtUnix),
    isReleased: false,
    hasDemo: false,
    metadataAvailable: false,
    tags: [],
    storeUrl: `https://store.steampowered.com/app/${appid}/`
  };
}

function enrichWishlistItem(item: WishlistItem, metadata: RawStoreMetadata, nowUnix: number): WishlistItem {
  const releaseString = optionalString(metadata.release_date?.date);
  const releaseDateUnix = parseStoreReleaseDate(metadata.release_date?.date);
  const comingSoon = typeof metadata.release_date?.coming_soon === "boolean"
    ? metadata.release_date.coming_soon
    : undefined;
  const isReleased = comingSoon !== undefined
    ? !comingSoon
    : Boolean(releaseDateUnix && releaseDateUnix <= nowUnix);
  const tags = Array.isArray(metadata.genres)
    ? metadata.genres.flatMap((genre) => optionalString(genre.description) ?? [])
    : [];
  return {
    ...item,
    name: optionalString(metadata.name) ?? item.name,
    releaseDateUnix,
    releaseDateIso: isoFromUnix(releaseDateUnix),
    releaseString,
    isReleased,
    hasDemo: Array.isArray(metadata.demos) && metadata.demos.length > 0,
    metadataAvailable: true,
    type: optionalString(metadata.type),
    tags,
    currency: optionalString(metadata.price_overview?.currency),
    initialPriceCents: optionalNumber(metadata.price_overview?.initial),
    finalPriceCents: optionalNumber(metadata.price_overview?.final),
    discountPercent: optionalNumber(metadata.price_overview?.discount_percent),
    capsuleUrl: optionalString(metadata.capsule_image) ?? optionalString(metadata.header_image)
  };
}

async function requestJson<T>(url: URL, timeoutMs: number, fetchImpl: WishlistFetchLike): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/json", "user-agent": "steam-library-mcp/0.2" },
      signal: controller.signal
    });
    if (!response.ok) {
      const detail = response.status === 429 ? " Steam rate-limited the request; wait before retrying." : "";
      throw new Error(`Steam returned HTTP ${response.status}.${detail}`);
    }
    if (response.redirected || response.headers.get("content-type")?.includes("text/html")) {
      throw new Error("Steam returned an HTML page instead of JSON. The first-party endpoint may be unavailable or may have changed.");
    }
    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error("Steam returned non-JSON data. The first-party endpoint may have changed.");
    }
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      throw new Error(`Steam request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchStoreMetadata(config: AppConfig, appid: number, fetchImpl: WishlistFetchLike): Promise<RawStoreMetadata | undefined> {
  const url = new URL("https://store.steampowered.com/api/appdetails");
  url.searchParams.set("appids", String(appid));
  url.searchParams.set("cc", config.storeCountry);
  url.searchParams.set("l", config.storeLanguage);
  const data = await requestJson<Record<string, RawStoreAppDetailsResponse>>(url, config.requestTimeoutMs, fetchImpl);
  const entry = data[String(appid)];
  return entry?.success === true ? entry.data : undefined;
}

export async function fetchPublicWishlist(
  config: AppConfig,
  steamid = config.steamId64,
  maxMetadataApps = config.wishlistMetadataMaxApps,
  fetchImpl: WishlistFetchLike = fetch
): Promise<WishlistFetchResult> {
  if (!/^\d{17}$/.test(steamid)) throw new Error("SteamID64 must be a 17-digit value.");
  const url = new URL("https://api.steampowered.com/IWishlistService/GetWishlist/v1/");
  url.searchParams.set("steamid", steamid);
  const data = await requestJson<WishlistServiceResponse>(url, config.requestTimeoutMs, fetchImpl);
  if (!Array.isArray(data.response?.items)) {
    throw new Error("Steam returned an unexpected wishlist response. Access may be limited by privacy settings, or the undocumented endpoint may have changed.");
  }

  const items = data.response.items.flatMap((raw) => fallbackWishlistItem(raw) ?? []);
  const metadataLimit = Math.max(0, Math.min(Math.floor(maxMetadataApps), 250));
  const candidates = items.slice(0, metadataLimit);
  const nowUnix = Math.floor(Date.now() / 1000);
  let metadataAppsLoaded = 0;

  for (let index = 0; index < candidates.length; index += 4) {
    const batch = candidates.slice(index, index + 4);
    const enriched = await Promise.all(batch.map(async (item) => {
      try {
        const metadata = await fetchStoreMetadata(config, item.appid, fetchImpl);
        if (!metadata) return item;
        metadataAppsLoaded += 1;
        return enrichWishlistItem(item, metadata, nowUnix);
      } catch {
        return item;
      }
    }));
    items.splice(index, enriched.length, ...enriched);
  }

  return {
    items: items.sort((a, b) => (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name)),
    metadataAppsRequested: candidates.length,
    metadataAppsLoaded,
    metadataTruncated: items.length > candidates.length,
    source: WISHLIST_SOURCE,
    metadataSource: STORE_METADATA_SOURCE,
    asOf: new Date().toISOString()
  };
}

function identityHash(steamid: string): string {
  return crypto.createHash("sha256").update(steamid).digest("hex");
}

export async function readWishlistSnapshot(config: AppConfig, steamid = config.steamId64): Promise<WishlistSnapshot | undefined> {
  try {
    const raw = await fs.readFile(config.wishlistStatePath, "utf8");
    const snapshot = JSON.parse(raw) as WishlistSnapshot;
    if (snapshot.version !== 1 || snapshot.identityHash !== identityHash(steamid) || !snapshot.items) return undefined;
    return snapshot;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function writeWishlistSnapshot(
  config: AppConfig,
  items: WishlistItem[],
  seenNewsIds: string[],
  steamid = config.steamId64
): Promise<WishlistSnapshot> {
  const snapshot: WishlistSnapshot = {
    version: 1,
    identityHash: identityHash(steamid),
    checkedAt: new Date().toISOString(),
    items: Object.fromEntries(
      items.map((item) => [
        String(item.appid),
        {
          appid: item.appid,
          name: item.name,
          releaseDateUnix: item.releaseDateUnix,
          releaseString: item.releaseString,
          isReleased: item.isReleased,
          hasDemo: item.hasDemo,
          metadataAvailable: item.metadataAvailable,
          currency: item.currency,
          initialPriceCents: item.initialPriceCents,
          finalPriceCents: item.finalPriceCents,
          discountPercent: item.discountPercent
        }
      ])
    ),
    seenNewsIds: [...new Set(seenNewsIds)].slice(-5000)
  };
  await fs.mkdir(path.dirname(config.wishlistStatePath), { recursive: true });
  const tempPath = `${config.wishlistStatePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  await fs.rename(tempPath, config.wishlistStatePath);
  return snapshot;
}

export function diffWishlist(previous: WishlistSnapshot | undefined, current: WishlistItem[]): WishlistDiff {
  if (!previous) {
    return { baselineCreated: true, newlyAdded: [], removed: [], newlyReleased: [], newDemos: [], priceDrops: [], releaseDateChanges: [] };
  }
  const currentById = new Map(current.map((item) => [String(item.appid), item]));
  const newlyAdded = current.filter((item) => !previous.items[String(item.appid)]);
  const removed = Object.entries(previous.items)
    .filter(([appid]) => !currentById.has(appid))
    .map(([, item]) => item);
  const newlyReleased = current.filter((item) => {
    const old = previous.items[String(item.appid)];
    return old?.metadataAvailable && item.metadataAvailable && !old.isReleased && item.isReleased;
  });
  const newDemos = current.filter((item) => {
    const old = previous.items[String(item.appid)];
    return old?.metadataAvailable && item.metadataAvailable && !old.hasDemo && item.hasDemo;
  });
  const priceDrops = current.flatMap((item) => {
    const old = previous.items[String(item.appid)];
    if (!old?.metadataAvailable || !item.metadataAvailable) return [];
    if (!old.currency || old.currency !== item.currency || old.finalPriceCents === undefined || item.finalPriceCents === undefined) return [];
    if (item.finalPriceCents >= old.finalPriceCents) return [];
    return [{ appid: item.appid, name: item.name, currency: item.currency, previousPriceCents: old.finalPriceCents, currentPriceCents: item.finalPriceCents, discountPercent: item.discountPercent }];
  });
  const releaseDateChanges = current.flatMap((item) => {
    const old = previous.items[String(item.appid)];
    if (!old?.metadataAvailable || !item.metadataAvailable) return [];
    if (old.releaseDateUnix === item.releaseDateUnix && old.releaseString === item.releaseString) return [];
    return [{
      appid: item.appid,
      name: item.name,
      previousReleaseDateUnix: old.releaseDateUnix,
      currentReleaseDateUnix: item.releaseDateUnix,
      previousReleaseString: old.releaseString,
      currentReleaseString: item.releaseString
    }];
  });
  return { baselineCreated: false, newlyAdded, removed, newlyReleased, newDemos, priceDrops, releaseDateChanges };
}

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, " ").replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
}

export async function fetchWishlistNewsSignals(
  config: AppConfig,
  items: WishlistItem[],
  input: { sinceDays?: number; maxApps?: number; postsPerApp?: number } = {},
  fetchImpl: WishlistFetchLike = fetch
): Promise<{ signals: WishlistNewsSignal[]; appsChecked: number; source: string }> {
  const sinceDays = Math.max(1, Math.min(input.sinceDays ?? 8, 90));
  const maxApps = Math.max(1, Math.min(input.maxApps ?? 25, 100));
  const postsPerApp = Math.max(1, Math.min(input.postsPerApp ?? 10, 50));
  const cutoff = Math.floor(Date.now() / 1000) - sinceDays * 24 * 60 * 60;
  const candidates = [...items]
    .sort((a, b) => Number(a.isReleased) - Number(b.isReleased) || (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER))
    .slice(0, maxApps);
  const signals: WishlistNewsSignal[] = [];

  for (let index = 0; index < candidates.length; index += 4) {
    const batch = candidates.slice(index, index + 4);
    const results = await Promise.all(
      batch.map(async (item) => {
        try {
          const url = new URL("https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/");
          url.searchParams.set("appid", String(item.appid));
          url.searchParams.set("count", String(postsPerApp));
          url.searchParams.set("maxlength", "800");
          url.searchParams.set("format", "json");
          const data = await requestJson<SteamNewsResponse>(url, config.requestTimeoutMs, fetchImpl);
          return (data.appnews?.newsitems ?? []).flatMap((raw) => {
            const publishedAtUnix = optionalNumber(raw.date) ?? 0;
            if (publishedAtUnix < cutoff) return [];
            const title = optionalString(raw.title) ?? "Untitled Steam news post";
            const searchable = `${title} ${stripHtml(optionalString(raw.contents) ?? "")}`.toLowerCase();
            const matchedTerms = SIGNAL_TERMS.filter((term) => searchable.includes(term));
            if (matchedTerms.length === 0) return [];
            const newsId = optionalString(raw.gid) ?? `${item.appid}:${publishedAtUnix}:${title}`;
            return [{
              appid: item.appid,
              gameName: item.name,
              newsId,
              title,
              url: optionalString(raw.url),
              publishedAtUnix,
              publishedAtIso: new Date(publishedAtUnix * 1000).toISOString(),
              matchedTerms
            } satisfies WishlistNewsSignal];
          });
        } catch {
          return [];
        }
      })
    );
    for (const result of results) signals.push(...result);
  }

  return {
    signals: signals.sort((a, b) => b.publishedAtUnix - a.publishedAtUnix),
    appsChecked: candidates.length,
    source: NEWS_SOURCE
  };
}

export const wishlistSources = { wishlist: WISHLIST_SOURCE, metadata: STORE_METADATA_SOURCE, news: NEWS_SOURCE };
