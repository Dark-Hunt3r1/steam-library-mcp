import type { AppConfig, NormalizedGame, WishlistItem } from "./types.js";
import { getOrSetCache } from "./cache.js";

const APPDETAILS_SOURCE = "steam-store:api/appdetails (undocumented)";
const REVIEWS_SOURCE = "steam-store:appreviews (documented)";
const FEATURED_SOURCE = "steam-store:api/featuredcategories (undocumented)";

export type StoreFetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface StorePrice {
  currency?: string;
  initialCents?: number;
  finalCents?: number;
  discountPercent?: number;
  initialFormatted?: string;
  finalFormatted?: string;
}

export interface StoreAppDetails {
  appid: number;
  name: string;
  type?: string;
  shortDescription?: string;
  isFree: boolean;
  genres: string[];
  categories: string[];
  developers: string[];
  publishers: string[];
  parentAppid?: number;
  parentName?: string;
  dlcAppids: number[];
  demoAppids: number[];
  platforms: { windows: boolean; mac: boolean; linux: boolean };
  controllerSupport?: string;
  price?: StorePrice;
  releaseDate?: string;
  comingSoon?: boolean;
  earlyAccess: boolean;
  metacriticScore?: number;
  recommendationCount?: number;
  headerImage?: string;
  storeUrl: string;
  source: string;
  asOf: string;
}

export interface StoreReviewSummary {
  reviewScore?: number;
  reviewScoreDescription?: string;
  totalPositive: number;
  totalNegative: number;
  totalReviews: number;
  reviewSamples?: Array<{ recommended: boolean; playtimeHours: number; text: string; createdAt?: string }>;
  filters: { language: string; purchaseType: string; reviewType: string };
  source: string;
  asOf: string;
}

interface RawAppDetails {
  type?: unknown;
  name?: unknown;
  short_description?: unknown;
  is_free?: unknown;
  genres?: Array<{ description?: unknown }>;
  categories?: Array<{ description?: unknown }>;
  developers?: unknown[];
  publishers?: unknown[];
  fullgame?: { appid?: unknown; name?: unknown };
  dlc?: unknown[];
  demos?: Array<{ appid?: unknown }>;
  platforms?: { windows?: unknown; mac?: unknown; linux?: unknown };
  controller_support?: unknown;
  price_overview?: Record<string, unknown>;
  release_date?: { date?: unknown; coming_soon?: unknown };
  metacritic?: { score?: unknown };
  recommendations?: { total?: unknown };
  header_image?: unknown;
}

interface RawFeaturedItem {
  id?: unknown;
  name?: unknown;
  large_capsule_image?: unknown;
  original_price?: unknown;
  final_price?: unknown;
  discount_percent?: unknown;
  currency?: unknown;
}

interface RawReviewResponse {
  query_summary?: {
    review_score?: unknown;
    review_score_desc?: unknown;
    total_positive?: unknown;
    total_negative?: unknown;
    total_reviews?: unknown;
  };
  reviews?: Array<{
    voted_up?: unknown;
    review?: unknown;
    timestamp_created?: unknown;
    author?: { playtime_forever?: unknown };
  }>;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

async function requestJson<T>(config: AppConfig, url: URL, fetchImpl: StoreFetchLike): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/json", "user-agent": "steam-library-mcp/0.3" },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Steam Store returned HTTP ${response.status}${response.status === 429 ? "; wait before retrying" : ""}.`);
    if (response.headers.get("content-type")?.includes("text/html")) throw new Error("Steam Store returned HTML instead of JSON.");
    return JSON.parse(await response.text()) as T;
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error(`Steam Store request timed out after ${config.requestTimeoutMs}ms.`);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => optionalString(item) ?? []) : [];
}

function normalizeDetails(appid: number, raw: RawAppDetails): StoreAppDetails {
  const categories = (raw.categories ?? []).flatMap((item) => optionalString(item.description) ?? []);
  const price = raw.price_overview ? {
    currency: optionalString(raw.price_overview.currency),
    initialCents: optionalNumber(raw.price_overview.initial),
    finalCents: optionalNumber(raw.price_overview.final),
    discountPercent: optionalNumber(raw.price_overview.discount_percent),
    initialFormatted: optionalString(raw.price_overview.initial_formatted),
    finalFormatted: optionalString(raw.price_overview.final_formatted)
  } : undefined;
  return {
    appid,
    name: optionalString(raw.name) ?? `App ${appid}`,
    type: optionalString(raw.type),
    shortDescription: optionalString(raw.short_description),
    isFree: raw.is_free === true,
    genres: (raw.genres ?? []).flatMap((item) => optionalString(item.description) ?? []),
    categories,
    developers: stringList(raw.developers),
    publishers: stringList(raw.publishers),
    parentAppid: optionalNumber(raw.fullgame?.appid),
    parentName: optionalString(raw.fullgame?.name),
    dlcAppids: (raw.dlc ?? []).flatMap((value) => {
      const id = optionalNumber(value);
      return id && Number.isSafeInteger(id) && id > 0 ? [id] : [];
    }),
    demoAppids: (raw.demos ?? []).flatMap((item) => {
      const id = optionalNumber(item.appid);
      return id && Number.isSafeInteger(id) && id > 0 ? [id] : [];
    }),
    platforms: { windows: raw.platforms?.windows === true, mac: raw.platforms?.mac === true, linux: raw.platforms?.linux === true },
    controllerSupport: optionalString(raw.controller_support),
    price,
    releaseDate: optionalString(raw.release_date?.date),
    comingSoon: typeof raw.release_date?.coming_soon === "boolean" ? raw.release_date.coming_soon : undefined,
    earlyAccess: categories.some((value) => value.toLowerCase() === "early access"),
    metacriticScore: optionalNumber(raw.metacritic?.score),
    recommendationCount: optionalNumber(raw.recommendations?.total),
    headerImage: optionalString(raw.header_image),
    storeUrl: `https://store.steampowered.com/app/${appid}/`,
    source: APPDETAILS_SOURCE,
    asOf: new Date().toISOString()
  };
}

export async function fetchStoreAppDetails(config: AppConfig, appid: number, fetchImpl: StoreFetchLike = fetch): Promise<StoreAppDetails | undefined> {
  const url = new URL("https://store.steampowered.com/api/appdetails");
  url.searchParams.set("appids", String(appid));
  url.searchParams.set("cc", config.storeCountry);
  url.searchParams.set("l", config.storeLanguage);
  const result = await requestJson<Record<string, { success?: unknown; data?: RawAppDetails }>>(config, url, fetchImpl);
  const entry = result[String(appid)];
  return entry?.success === true && entry.data ? normalizeDetails(appid, entry.data) : undefined;
}

export async function cachedStoreAppDetails(config: AppConfig, appid: number, forceRefresh = false): Promise<StoreAppDetails | undefined> {
  const envelope = await getOrSetCache(config, `store_app_${appid}_${config.storeCountry}_${config.storeLanguage}`, APPDETAILS_SOURCE, forceRefresh, () => fetchStoreAppDetails(config, appid));
  return envelope.payload;
}

export async function fetchStoreReviews(config: AppConfig, appid: number, reviewSamples = 0, fetchImpl: StoreFetchLike = fetch): Promise<StoreReviewSummary> {
  const url = new URL(`https://store.steampowered.com/appreviews/${appid}`);
  url.searchParams.set("json", "1");
  url.searchParams.set("language", "all");
  url.searchParams.set("purchase_type", "all");
  url.searchParams.set("review_type", "all");
  url.searchParams.set("filter", "all");
  url.searchParams.set("num_per_page", String(Math.max(1, Math.min(reviewSamples || 1, 10))));
  const data = await requestJson<RawReviewResponse>(config, url, fetchImpl);
  const summary = data.query_summary ?? {};
  return {
    reviewScore: optionalNumber(summary.review_score),
    reviewScoreDescription: optionalString(summary.review_score_desc),
    totalPositive: optionalNumber(summary.total_positive) ?? 0,
    totalNegative: optionalNumber(summary.total_negative) ?? 0,
    totalReviews: optionalNumber(summary.total_reviews) ?? 0,
    reviewSamples: reviewSamples > 0 ? (Array.isArray(data.reviews) ? data.reviews.slice(0, reviewSamples).map((review) => ({
      recommended: review.voted_up === true,
      playtimeHours: Math.round(((optionalNumber(review.author?.playtime_forever) ?? 0) / 60) * 10) / 10,
      text: (optionalString(review.review) ?? "").slice(0, 700),
      createdAt: optionalNumber(review.timestamp_created) ? new Date(Number(review.timestamp_created) * 1000).toISOString() : undefined
    })) : []) : undefined,
    filters: { language: "all", purchaseType: "all", reviewType: "all" },
    source: REVIEWS_SOURCE,
    asOf: new Date().toISOString()
  };
}

export async function cachedStoreReviews(config: AppConfig, appid: number, reviewSamples = 0, forceRefresh = false): Promise<StoreReviewSummary> {
  const envelope = await getOrSetCache(config, `store_reviews_${appid}_${Math.max(0, Math.min(reviewSamples, 10))}`, REVIEWS_SOURCE, forceRefresh, () => fetchStoreReviews(config, appid, reviewSamples));
  return envelope.payload;
}

export async function fetchFeaturedStoreApps(config: AppConfig, fetchImpl: StoreFetchLike = fetch): Promise<Array<StoreAppDetails & { featuredSection: string }>> {
  const url = new URL("https://store.steampowered.com/api/featuredcategories");
  url.searchParams.set("cc", config.storeCountry);
  url.searchParams.set("l", config.storeLanguage);
  const data = await requestJson<Record<string, { items?: RawFeaturedItem[] }>>(config, url, fetchImpl);
  const seen = new Set<number>();
  const results: Array<StoreAppDetails & { featuredSection: string }> = [];
  for (const section of ["new_releases", "specials", "top_sellers"]) {
    for (const raw of data[section]?.items ?? []) {
      const appid = optionalNumber(raw.id);
      if (!appid || !Number.isSafeInteger(appid) || appid <= 0 || seen.has(appid)) continue;
      seen.add(appid);
      results.push({
        appid,
        name: optionalString(raw.name) ?? `App ${appid}`,
        isFree: false,
        genres: [], categories: [], developers: [], publishers: [], dlcAppids: [], demoAppids: [],
        platforms: { windows: false, mac: false, linux: false },
        price: {
          currency: optionalString(raw.currency),
          initialCents: optionalNumber(raw.original_price),
          finalCents: optionalNumber(raw.final_price),
          discountPercent: optionalNumber(raw.discount_percent)
        },
        earlyAccess: false,
        headerImage: optionalString(raw.large_capsule_image),
        storeUrl: `https://store.steampowered.com/app/${appid}/`,
        source: FEATURED_SOURCE,
        asOf: new Date().toISOString(),
        featuredSection: section
      });
    }
  }
  return results;
}

export async function cachedFeaturedStoreApps(config: AppConfig, forceRefresh = false): Promise<Array<StoreAppDetails & { featuredSection: string }>> {
  const envelope = await getOrSetCache(config, `store_featured_${config.storeCountry}_${config.storeLanguage}`, FEATURED_SOURCE, forceRefresh, () => fetchFeaturedStoreApps(config));
  return envelope.payload;
}

export async function enrichStoreApps(config: AppConfig, apps: StoreAppDetails[], maxApps: number, fetchImpl: StoreFetchLike = fetch): Promise<StoreAppDetails[]> {
  const selected = apps.slice(0, Math.max(0, Math.min(maxApps, 100)));
  const output: StoreAppDetails[] = [];
  for (let index = 0; index < selected.length; index += 4) {
    const batch = selected.slice(index, index + 4);
    const enriched = await Promise.all(batch.map(async (item) => {
      try { return await (fetchImpl === fetch ? cachedStoreAppDetails(config, item.appid) : fetchStoreAppDetails(config, item.appid, fetchImpl)) ?? item; } catch { return item; }
    }));
    output.push(...enriched);
  }
  return output;
}

export interface TasteProfile {
  sampleSize: number;
  gamesAnalyzed: number;
  topGenres: Array<{ name: string; weight: number; gameCount: number }>;
  topCategories: Array<{ name: string; weight: number; gameCount: number }>;
  source: string;
  asOf: string;
}

export async function buildTasteProfile(config: AppConfig, ownedGames: NormalizedGame[], fetchImpl: StoreFetchLike = fetch): Promise<TasteProfile> {
  const sample = [...ownedGames].sort((a, b) => b.playtimeForeverMinutes - a.playtimeForeverMinutes).slice(0, Math.max(5, Math.min(config.tasteSampleSize, 75)));
  const seeds = sample.map((game) => ({ appid: game.appid, name: game.name ?? `App ${game.appid}`, isFree: false, genres: [], categories: [], developers: [], publishers: [], dlcAppids: [], demoAppids: [], platforms: { windows: false, mac: false, linux: false }, earlyAccess: false, storeUrl: `https://store.steampowered.com/app/${game.appid}/`, source: APPDETAILS_SOURCE, asOf: new Date().toISOString() } satisfies StoreAppDetails));
  const details = await enrichStoreApps(config, seeds, seeds.length, fetchImpl);
  const playtimeById = new Map(sample.map((game) => [game.appid, game.playtimeForeverMinutes]));
  const aggregate = (selector: (item: StoreAppDetails) => string[]) => {
    const map = new Map<string, { weight: number; gameCount: number }>();
    for (const item of details) {
      const weight = Math.max(1, Math.log10((playtimeById.get(item.appid) ?? 0) + 10));
      for (const name of selector(item)) {
        const current = map.get(name) ?? { weight: 0, gameCount: 0 };
        current.weight += weight;
        current.gameCount += 1;
        map.set(name, current);
      }
    }
    return [...map.entries()].map(([name, value]) => ({ name, weight: Math.round(value.weight * 100) / 100, gameCount: value.gameCount })).sort((a, b) => b.weight - a.weight || b.gameCount - a.gameCount).slice(0, 20);
  };
  return { sampleSize: sample.length, gamesAnalyzed: details.filter((item) => item.genres.length || item.categories.length).length, topGenres: aggregate((item) => item.genres), topCategories: aggregate((item) => item.categories), source: `${APPDETAILS_SOURCE} + local playtime heuristic`, asOf: new Date().toISOString() };
}

export async function recommendFeaturedGames(config: AppConfig, ownedGames: NormalizedGame[], wishlist: WishlistItem[], profile: TasteProfile, limit = 8, fetchImpl: StoreFetchLike = fetch) {
  const featured = fetchImpl === fetch ? await cachedFeaturedStoreApps(config) : await fetchFeaturedStoreApps(config, fetchImpl);
  const blocked = new Set([...ownedGames.map((game) => game.appid), ...wishlist.map((item) => item.appid)]);
  const candidates = featured.filter((item) => !blocked.has(item.appid)).slice(0, config.discoveryMaxCandidates);
  const enriched = await enrichStoreApps(config, candidates, candidates.length, fetchImpl);
  const genreWeights = new Map(profile.topGenres.map((item) => [item.name.toLowerCase(), item.weight]));
  const categoryWeights = new Map(profile.topCategories.map((item) => [item.name.toLowerCase(), item.weight]));
  return enriched.map((game) => {
    const matchingGenres = game.genres.filter((name) => genreWeights.has(name.toLowerCase()));
    const matchingCategories = game.categories.filter((name) => categoryWeights.has(name.toLowerCase()));
    const score = matchingGenres.reduce((sum, name) => sum + (genreWeights.get(name.toLowerCase()) ?? 0), 0) * 3 + matchingCategories.reduce((sum, name) => sum + (categoryWeights.get(name.toLowerCase()) ?? 0), 0) + (game.demoAppids.length ? 4 : 0);
    return { game, score: Math.round(score * 100) / 100, reasons: [...matchingGenres.slice(0, 3).map((name) => `matches ${name}`), ...matchingCategories.slice(0, 2).map((name) => `supports ${name}`), ...(game.demoAppids.length ? ["demo available"] : [])] };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(limit, 20)));
}

export const storeSources = { appDetails: APPDETAILS_SOURCE, reviews: REVIEWS_SOURCE, featured: FEATURED_SOURCE };
