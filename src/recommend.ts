import type { InstalledGame, LocalGameRecord, NormalizedGame, Recommendation } from "./types.js";
import { normalizeName, tokenizeName } from "./normalize.js";

export interface RecommendationOptions {
  mood?: string;
  availableMinutes?: number;
  preferUnplayed?: boolean;
  preferInstalled?: boolean;
  queryTerms?: string[];
  excludeTerms?: string[];
  limit?: number;
  installedGames?: InstalledGame[];
  localRecords?: Record<string, LocalGameRecord>;
}

function matchesTerms(name: string | undefined, terms: string[] | undefined): boolean {
  if (!terms || terms.length === 0) return true;
  const normalizedName = normalizeName(name ?? "");
  return terms.some((term) => normalizedName.includes(normalizeName(term)));
}

function excludesTerms(name: string | undefined, terms: string[] | undefined): boolean {
  if (!terms || terms.length === 0) return false;
  const normalizedName = normalizeName(name ?? "");
  return terms.some((term) => normalizedName.includes(normalizeName(term)));
}

export function recommendFromLibrary(games: NormalizedGame[], options: RecommendationOptions = {}): Recommendation[] {
  const installed = new Set((options.installedGames ?? []).map((game) => game.appid));
  const moodTokens = tokenizeName(options.mood ?? "");
  const availableMinutes = options.availableMinutes ?? 60;
  const limit = Math.max(1, Math.min(options.limit ?? 10, 50));

  return games
    .filter((game) => matchesTerms(game.name, options.queryTerms))
    .filter((game) => !excludesTerms(game.name, options.excludeTerms))
    .map((game) => {
      const reasons: string[] = [];
      let score = 0;
      const isInstalled = installed.has(game.appid);
      const local = options.localRecords?.[String(game.appid)];
      const name = normalizeName(game.name ?? "");

      if (isInstalled) {
        score += options.preferInstalled ? 35 : 12;
        reasons.push("installed locally");
      }

      if (options.preferUnplayed) {
        if (game.playtimeForeverMinutes === 0) {
          score += 35;
          reasons.push("unplayed");
        } else if (game.playtimeForeverMinutes < 120) {
          score += 18;
          reasons.push("barely played");
        }
      } else {
        if (game.playtimeForeverMinutes > 0) {
          score += Math.min(30, Math.log10(game.playtimeForeverMinutes + 1) * 10);
          reasons.push("has prior playtime");
        }
        if ((game.playtimeTwoWeeksMinutes ?? 0) > 0) {
          score += 16;
          reasons.push("played recently");
        }
      }

      if (availableMinutes <= 60) {
        if (isInstalled) {
          score += 10;
          reasons.push("good fit for a short session because it is already installed");
        }
        if (game.playtimeForeverMinutes > 0 && game.playtimeForeverMinutes < 600) {
          score += 6;
          reasons.push("some familiarity without huge prior investment");
        }
      }

      if (moodTokens.length > 0) {
        const matchingMood = moodTokens.filter((token) => name.includes(token));
        if (matchingMood.length > 0) {
          score += matchingMood.length * 18;
          reasons.push("name matches requested mood/terms");
        }
      }

      if (local?.backlogStatus === "want_to_play" || local?.backlogStatus === "revisit_later") {
        score += 14;
        reasons.push(`local backlog status is ${local.backlogStatus}`);
      } else if (local?.backlogStatus === "finished" || local?.backlogStatus === "dropped") {
        score -= 20;
        reasons.push(`local backlog status is ${local.backlogStatus}`);
      }

      if (local?.moodTags?.length) {
        const requested = [...moodTokens, ...(options.queryTerms ?? []).map(normalizeName)];
        const tagHits = local.moodTags.filter((tag) => requested.some((request) => normalizeName(tag).includes(request) || request.includes(normalizeName(tag))));
        if (tagHits.length > 0) {
          score += tagHits.length * 20;
          reasons.push("local mood tags match");
        }
      }

      if (reasons.length === 0) reasons.push("baseline library match");
      return { game, score, reasons, installed: isInstalled, local };
    })
    .sort((a, b) => b.score - a.score || (a.game.name ?? "").localeCompare(b.game.name ?? ""))
    .slice(0, limit);
}
