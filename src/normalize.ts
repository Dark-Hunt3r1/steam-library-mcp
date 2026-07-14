import type { MatchResult, NormalizedGame, SortBy, SortDirection } from "./types.js";

const EDITION_WORDS = new Set([
  "edition",
  "standard",
  "deluxe",
  "ultimate",
  "definitive",
  "complete",
  "remastered",
  "remaster",
  "goty",
  "game",
  "of",
  "the",
  "year"
]);

export function normalizeName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[''`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function tokenizeName(value: string): string[] {
  const normalized = normalizeName(value);
  if (!normalized) return [];
  return normalized.split(" ").filter((token) => token.length > 0 && !EDITION_WORDS.has(token));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  const current = Array.from({ length: b.length + 1 }, () => 0);

  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const substitutionCost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + substitutionCost
      );
    }
    for (let j = 0; j <= b.length; j += 1) previous[j] = current[j]!;
  }
  return previous[b.length]!;
}

export function fuzzyScore(query: string, candidate: string): { score: number; reason: string } {
  const q = normalizeName(query);
  const c = normalizeName(candidate);
  if (!q || !c) return { score: 0, reason: "empty query or candidate" };
  if (q === c) return { score: 1, reason: "exact normalized name match" };
  if (c.includes(q)) return { score: Math.max(0.86, q.length / c.length), reason: "candidate contains query" };
  if (q.includes(c)) return { score: Math.max(0.78, c.length / q.length), reason: "query contains candidate" };

  const qTokens = tokenizeName(q);
  const cTokens = tokenizeName(c);
  const tokenHits = qTokens.filter((token) => cTokens.some((candidateToken) => candidateToken.includes(token) || token.includes(candidateToken)));
  const tokenScore = qTokens.length > 0 ? tokenHits.length / qTokens.length : 0;

  const distance = levenshtein(q, c);
  const editScore = 1 - distance / Math.max(q.length, c.length);
  const bestWordEdit = Math.max(
    0,
    ...qTokens.flatMap((qt) => cTokens.map((ct) => 1 - levenshtein(qt, ct) / Math.max(qt.length, ct.length)))
  );

  const score = Math.max(editScore * 0.75, tokenScore * 0.92, bestWordEdit * 0.72);
  const reason = tokenScore > 0 ? "token/partial match" : "fuzzy edit-distance match";
  return { score: Math.max(0, Math.min(1, score)), reason };
}

export function searchGames(games: NormalizedGame[], query: string, limit = 10): Array<MatchResult<NormalizedGame>> {
  return games
    .filter((game) => game.name)
    .map((game) => {
      const scored = fuzzyScore(query, game.name ?? String(game.appid));
      return { item: game, score: scored.score, reason: scored.reason };
    })
    .filter((match) => match.score >= 0.25)
    .sort((a, b) => b.score - a.score || a.item.appid - b.item.appid)
    .slice(0, Math.max(1, limit));
}

export function findBestGame(games: NormalizedGame[], input: { appid?: number; name?: string }): MatchResult<NormalizedGame> | undefined {
  if (input.appid !== undefined) {
    const found = games.find((game) => game.appid === input.appid);
    return found ? { item: found, score: 1, reason: "appid match" } : undefined;
  }
  if (!input.name) return undefined;
  return searchGames(games, input.name, 1)[0];
}

export function sortGames(
  games: NormalizedGame[],
  sortBy: SortBy = "name",
  sortDirection: SortDirection = "asc"
): NormalizedGame[] {
  const direction = sortDirection === "desc" ? -1 : 1;
  return [...games].sort((a, b) => {
    let comparison = 0;
    if (sortBy === "name") {
      comparison = (a.name ?? "").localeCompare(b.name ?? "", undefined, { sensitivity: "base" });
    } else if (sortBy === "playtime") {
      comparison = a.playtimeForeverMinutes - b.playtimeForeverMinutes;
    } else if (sortBy === "recent") {
      comparison = (a.lastPlayedUnix ?? 0) - (b.lastPlayedUnix ?? 0);
    } else {
      comparison = a.appid - b.appid;
    }
    return comparison * direction || a.appid - b.appid;
  });
}
