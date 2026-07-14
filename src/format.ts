import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface ToolPayload {
  summary: string;
  data: Record<string, unknown>;
}

export function toolResult(summary: string, data: Record<string, unknown>, isError = false): CallToolResult {
  return {
    content: [{ type: "text", text: summary }],
    structuredContent: { summary, data },
    isError
  };
}

export function caveatText(caveats: string[] | undefined): string {
  if (!caveats || caveats.length === 0) return "";
  return `\n\nCaveats: ${caveats.join(" ")}`;
}

export function isoFromUnix(unixSeconds: number | undefined): string | undefined {
  if (!unixSeconds || unixSeconds <= 0) return undefined;
  return new Date(unixSeconds * 1000).toISOString();
}

export function hours(minutes: number): number {
  return Math.round((minutes / 60) * 10) / 10;
}

export const commonCaveats = {
  library:
    "Steam Web API library data can omit games hidden by profile privacy, private games, family sharing, or unavailable app metadata.",
  achievements:
    "Achievement data may be unavailable for games without public achievements or when profile/game privacy blocks access.",
  local:
    "Local install detection only reads Steam library manifest files on this computer and does not prove account ownership."
};
