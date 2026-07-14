import type { AchievementProgress, InstalledGame, LocalDb, NormalizedGame } from "./types.js";

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "unknown";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${Math.round(value * 10) / 10} ${units[index]}`;
}

export function analyzeStorage(
  installed: InstalledGame[],
  owned: NormalizedGame[],
  localDb: LocalDb | undefined,
  input: { mode: "audit" | "find_large" | "make_room" | "uninstall_plan"; neededBytes?: number; protectedTags?: string[]; limit?: number }
) {
  const ownedById = new Map(owned.map((game) => [game.appid, game]));
  const protectedTerms = (input.protectedTags ?? ["keep", "favorite", "do not uninstall"]).map((value) => value.toLowerCase());
  const games = installed.map((game) => {
    const metadata = ownedById.get(game.appid);
    const local = localDb?.games[String(game.appid)];
    const isProtected = local?.moodTags.some((tag) => protectedTerms.some((term) => tag.toLowerCase().includes(term))) ?? false;
    const backlogProtected = local?.backlogStatus === "playing" || local?.backlogStatus === "want_to_play";
    const daysSincePlayed = metadata?.lastPlayedUnix ? Math.floor((Date.now() / 1000 - metadata.lastPlayedUnix) / 86400) : undefined;
    let reclaimScore = (game.sizeOnDiskBytes ?? 0) / (1024 ** 3);
    if (metadata?.playtimeForeverMinutes === 0) reclaimScore += 20;
    if (daysSincePlayed !== undefined) reclaimScore += Math.min(daysSincePlayed / 30, 30);
    if (isProtected || backlogProtected) reclaimScore -= 10_000;
    return {
      ...game,
      sizeFormatted: formatBytes(game.sizeOnDiskBytes),
      playtimeHours: metadata?.playtimeForeverHours,
      lastPlayedIso: metadata?.lastPlayedIso,
      daysSincePlayed,
      backlogStatus: local?.backlogStatus,
      localTags: local?.moodTags ?? [],
      protected: isProtected || backlogProtected,
      reclaimScore: Math.round(reclaimScore * 10) / 10
    };
  });
  const sorted = [...games].sort((a, b) => input.mode === "find_large"
    ? (b.sizeOnDiskBytes ?? 0) - (a.sizeOnDiskBytes ?? 0)
    : b.reclaimScore - a.reclaimScore);
  const candidates = sorted.filter((game) => !game.protected).slice(0, Math.max(1, Math.min(input.limit ?? 20, 100)));
  const target = input.neededBytes ?? 0;
  const plan: typeof candidates = [];
  let reclaimableBytes = 0;
  if (input.mode === "make_room" || input.mode === "uninstall_plan") {
    for (const candidate of candidates) {
      plan.push(candidate);
      reclaimableBytes += candidate.sizeOnDiskBytes ?? 0;
      if (target > 0 && reclaimableBytes >= target) break;
    }
  }
  return {
    totalInstalled: games.length,
    totalSizeBytes: games.reduce((sum, game) => sum + (game.sizeOnDiskBytes ?? 0), 0),
    totalSizeFormatted: formatBytes(games.reduce((sum, game) => sum + (game.sizeOnDiskBytes ?? 0), 0)),
    protectedCount: games.filter((game) => game.protected).length,
    games: input.mode === "audit" || input.mode === "find_large" ? sorted.slice(0, Math.max(1, Math.min(input.limit ?? 20, 100))) : undefined,
    plan: input.mode === "make_room" || input.mode === "uninstall_plan" ? plan : undefined,
    reclaimableBytes,
    reclaimableFormatted: formatBytes(reclaimableBytes),
    targetMet: target <= 0 ? undefined : reclaimableBytes >= target
  };
}

export function analyzeUpdates(installed: InstalledGame[]) {
  const now = Math.floor(Date.now() / 1000);
  const games = installed.map((game) => {
    const remainingDownloadBytes = Math.max(0, (game.bytesToDownload ?? 0) - (game.bytesDownloaded ?? 0));
    const remainingStageBytes = Math.max(0, (game.bytesToStage ?? 0) - (game.bytesStaged ?? 0));
    const scheduled = Boolean(game.scheduledAutoUpdateUnix && game.scheduledAutoUpdateUnix > now);
    const evidence = [
      ...(remainingDownloadBytes > 0 ? [`${formatBytes(remainingDownloadBytes)} download remaining`] : []),
      ...(remainingStageBytes > 0 ? [`${formatBytes(remainingStageBytes)} staging remaining`] : []),
      ...(scheduled ? [`scheduled ${game.scheduledAutoUpdateIso}`] : []),
      ...(game.stateFlags && game.stateFlags !== "4" ? [`stateFlags=${game.stateFlags}`] : [])
    ];
    return { ...game, remainingDownloadBytes, remainingStageBytes, scheduled, needsAttention: evidence.length > 0, evidence };
  });
  return {
    totalInstalled: games.length,
    needsAttention: games.filter((game) => game.needsAttention).sort((a, b) => b.remainingDownloadBytes - a.remainingDownloadBytes),
    scheduled: games.filter((game) => game.scheduled).sort((a, b) => (a.scheduledAutoUpdateUnix ?? 0) - (b.scheduledAutoUpdateUnix ?? 0)),
    caveat: "Local appmanifest fields are Steam client state evidence, not a supported queue-control API. This MCP does not edit Steam queue or schedule files."
  };
}

export function achievementObjectives(progress: AchievementProgress, rarity: Map<string, number>, revealHiddenTitles: boolean) {
  return progress.locked.map((achievement) => {
    const hidden = achievement.hidden === true;
    const description = achievement.description?.trim() || undefined;
    return {
      apiName: achievement.apiName,
      title: hidden && !revealHiddenTitles ? "Hidden achievement" : achievement.displayName ?? achievement.apiName,
      hidden,
      objective: hidden && !revealHiddenTitles ? undefined : description,
      objectiveAvailable: Boolean(description) && (!hidden || revealHiddenTitles),
      globalUnlockPercent: rarity.get(achievement.apiName),
      rarityLabel: rarity.has(achievement.apiName) && (rarity.get(achievement.apiName) ?? 100) < 10 ? "rare" : undefined
    };
  }).sort((a, b) => (a.globalUnlockPercent ?? 101) - (b.globalUnlockPercent ?? 101));
}

function listLines(items: Array<{ name?: string; gameName?: string; title?: string }>, empty: string): string[] {
  if (items.length === 0) return [`- ${empty}`];
  return items.map((item) => `- ${item.name ?? item.gameName ?? item.title ?? "Unknown game"}`);
}

export function renderWeeklyBrief(input: {
  generatedAt: string;
  wishlist: {
    baselineCreated: boolean;
    changes: {
      newlyReleased: Array<{ name: string }>;
      newDemos: Array<{ name: string }>;
      priceDrops: Array<{ name: string; discountPercent?: number }>;
      releaseDateChanges: Array<{ name: string }>;
    };
    newNewsSignals: Array<{ gameName: string; title: string }>;
  };
  recommendations: Array<{ game: { name: string; storeUrl: string }; reasons: string[] }>;
  rediscover: Array<{ game: { name?: string; appid: number }; reasons: string[] }>;
  discoveryEnabled: boolean;
}): string {
  const lines = [
    "# Steam Weekly Brief",
    "",
    `Generated: ${input.generatedAt}`,
    "",
    "## Wishlist watchtower",
    "",
    ...listLines(input.wishlist.changes.newlyReleased, "No newly released wishlist games."),
    ...listLines(input.wishlist.changes.newDemos, "No new demos detected."),
    ...input.wishlist.changes.priceDrops.map((item) => `- ${item.name}: price dropped${item.discountPercent ? ` (${item.discountPercent}% off)` : ""}.`),
    ...input.wishlist.newNewsSignals.map((item) => `- ${item.gameName}: ${item.title}`),
    "",
    "## Games you already own worth rediscovering",
    "",
    ...(input.rediscover.length ? input.rediscover.map((item) => `- ${item.game.name ?? `App ${item.game.appid}`}: ${item.reasons.join(", ")}.`) : ["- No strong rediscovery pick this run."]),
    "",
    "## New-game discovery",
    "",
    ...(input.discoveryEnabled
      ? input.recommendations.length ? input.recommendations.map((item) => `- [${item.game.name}](${item.game.storeUrl}): ${item.reasons.join(", ")}.`) : ["- No strong store match this run."]
      : ["- Disabled by STEAM_WEEKLY_DISCOVERY=false."]),
    "",
    "> Discovery is a transparent local tag/playtime heuristic, not Steam's private Discovery Queue or Interactive Recommender.",
    ""
  ];
  return lines.join("\n");
}
