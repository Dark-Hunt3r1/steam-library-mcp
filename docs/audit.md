# Steam Library MCP Audit

Audit date: 2026-07-13

## Result

No release-blocking defect was found. The server is read-only against the Steam account by default, its local action surface is allowlisted, and destructive uninstall behavior has layered confirmation. The automated suite passes 38 tests, the TypeScript checks and production build pass, and the MCP protocol advertises 21 tools in read-only mode and all 34 when actions are explicitly enabled. Store/review, price-transition, storage/update, hidden-achievement, Markdown, URI-allowlist, wishlist, friends/rarity API normalization, and MCP registration paths have offline contract coverage. The production dependency audit reports no known vulnerabilities.

The public package contains placeholders only. It does not include a `.env`, Steam Web API key, SteamID64, personal Windows path, or persona/account name.

`npm run qa:full` provides an exhaustive live harness that calls every advertised tool against the configured account while forcing all external action tools into dry-run mode and isolating cache, wishlist, notes, and audit state in a temporary directory.

## Tool-by-tool Behavior

| Tool | What it does | Side effects and safeguards |
| --- | --- | --- |
| `steam_get_profile` | Reads the configured or supplied Steam profile summary. | Steam Web API read; may update the MCP cache. |
| `steam_resolve_vanity_url` | Resolves a vanity URL name to a SteamID64. | Steam Web API read only. |
| `steam_get_owned_games` | Returns the visible owned-game library with playtime metadata. | Steam Web API read; visibility can make results incomplete. |
| `steam_search_library` | Fuzzy-searches the owned library by name. | Reads cached/API library data only. |
| `steam_get_game` | Resolves one owned game and returns its library details. | Reads cached/API library data only. |
| `steam_get_recently_played` | Returns recently played games. | Steam Web API read; may update cache. |
| `steam_get_achievements` | Combines a game's achievement schema with the user's unlock state. | Steam Web API read; locked hidden details are masked unless explicitly revealed. |
| `steam_get_installed_games` | Parses local Steam library folders and app manifests. | Local file read only; install status is not treated as proof of ownership. |
| `steam_library_stats` | Summarizes library size, playtime, unplayed games, and related totals. | Reads owned-game data only. |
| `steam_recommend_from_library` | Ranks owned games using time, mood/query, discovery preference, playtime, and optional local install state. | Local computation; it does not buy, install, or launch anything. |
| `steam_get_wishlist` | Reads wishlist app IDs, then enriches them with names, release state, dates, genres, and demo availability. | Uses first-party but undocumented wishlist and Store metadata endpoints; no cookies or browser scraping. |
| `steam_check_wishlist_updates` | Compares the current wishlist with a local snapshot for additions, removals, releases, demos, price drops, date changes, and new keyword-matched news. | Writes only the MCP wishlist snapshot when `saveSnapshot=true`; first run creates a baseline without false alerts. |
| `steam_game_brief` | Combines Store price/release/platform/capability data, documented review totals/samples, DLC, demo, ownership, and install status. | Store appdetails is first-party but undocumented; DLC enrichment and review samples are bounded. |
| `steam_find_deals` | Prioritizes discounted wishlist games, then featured discounted games not returned as owned. | Read-only Store/API calls; same-currency price caveat is preserved. |
| `steam_discover_games` | Builds a playtime-weighted local taste profile, new-game matches, and forgotten-owned-game picks. | Transparent heuristic; no authenticated Discovery Queue scraping. |
| `steam_storage_commander` | Audits size or produces make-room/uninstall candidate plans. | Read-only plan; protects active/tagged games and never calls uninstall. |
| `steam_update_center` | Reads manifest update/schedule/byte-progress evidence. | Never edits Steam queue/configuration files. |
| `steam_achievement_objectives` | Lists locked objectives with global rarity. | Hidden details are opt-in; missing official descriptions are never invented. |
| `steam_plan_game_night` | Finds shared libraries and co-op/multiplayer candidates through the visible friend list or explicit IDs. | Per-friend reads are bounded; private/unavailable results are kept distinct; explicit IDs work when the friend list is hidden. |
| `steam_weekly_brief` | Returns Markdown combining Watchtower changes, rediscovery, and optional discovery. | May update the MCP wishlist snapshot; companion output is a separate local file. |
| `steam_refresh_cache` | Clears selected or all MCP-owned API cache entries so later reads refetch data. | Deletes only files inside the configured MCP cache target. |
| `steam_launch_game` | Opens `steam://run/<appid>`. | Disabled unless actions are enabled; dry-run by default; exact `LAUNCH <appid>` required for a real open. |
| `steam_open_store_page` | Opens the Steam Store HTTPS page for a resolved app. | Steam-owned HTTPS domains only; optional exact confirmation. |
| `steam_open_community_hub` | Opens the Steam Community Hub HTTPS page. | Steam-owned HTTPS domains only; optional exact confirmation. |
| `steam_open_achievements_page` | Opens the user's Steam Community achievements page for a game. | Steam-owned HTTPS domain only; optional exact confirmation. |
| `steam_open_install_flow` | Opens `steam://install/<appid>` so the Steam client can present its install flow. | Dry-run by default; exact `INSTALL FLOW <appid>` required; the MCP never performs a silent install. |
| `steam_uninstall_game` | Verifies a local manifest, previews the target, and can open `steam://uninstall/<appid>`. | Requires global actions plus the separate uninstall flag. A real call uses MCP user elicitation where supported or exact `UNINSTALL <appid>` fallback, then Steam asks again. The MCP never deletes files directly. |
| `steam_prepare_game_night_invites` | Previews a user-authored message and opens up to four chat windows. | Dry-run by default, exact confirmation for real opens, never presses Send, and requires explicit opt-in when friend-list privacy prevents recipient verification. |
| `steam_open_download_manager` | Opens Steam's Downloads page. | Dry-run by default and exact `OPEN DOWNLOADS`; never changes queue order or schedule. |
| `steam_add_local_game_note` | Appends a private note to the MCP-owned local database. | Local write only; confirmation applies when configured; per-note, per-game, and total database limits are enforced. |
| `steam_set_local_backlog_status` | Sets a local status such as playing, paused, finished, or dropped. | Local write only; does not change Steam collections. |
| `steam_set_local_mood_tags` | Replaces local personal tags used by the MCP. | Local write only; tags are deduplicated and capped at 50. |
| `steam_get_local_game_notes` | Reads local notes, backlog status, and mood tags for a game. | Reads only the MCP-owned local database. |
| `steam_action_history` | Reads recent entries from the local JSONL action audit log and its bounded rotated backups. | Local read only; returned count, active file size, and backup count are capped. |

## Wishlist Monitoring Design

The MCP intentionally does not contain an always-running scheduler. A Codex automation can call `steam_weekly_brief`; the Python companion can call the same MCP tool and atomically write its Markdown for Task Scheduler or another host. This keeps scheduling/notification permissions in a visible host and avoids duplicated API logic or credentials in source.

Release and demo transitions come from Store metadata. Beta, alpha, Playtest, technical-test, and free-weekend notices are keyword matches from recent Steam news. Those news matches are useful leads, not proof that enrollment or access is currently open; Steam does not expose a supported consumer API for that state.

## Safety Review

- Steam account credentials are never written to source. API errors redact the configured API key.
- Browser actions accept HTTPS on Steam-owned domains only.
- Steam protocol actions accept only numeric run/install/uninstall app IDs, the Downloads page, and friend-message windows for 17-digit IDs.
- Purchase, trading, automated chat sending, cookie handling, account settings, arbitrary URLs, arbitrary launch arguments, queue-file editing, and direct game-file deletion are outside the tool surface.
- Action/local-write tools are absent from MCP discovery by default. Enabling them requires a restart; uninstall has its own second feature flag and is marked destructive in MCP annotations.
- Wishlist state and the local notes database use temporary-file replacement. Wishlist state stores only a one-way hash of the SteamID64.
- Local notes enforce per-note, per-game, and total database limits. The action log rotates by configured size and retains a bounded number of backups.

## Completed Hardening Follow-ups

The optional audit follow-ups were implemented:

1. **Conditional action registration.** Read-only mode exposes 21 tools. Restarting with `STEAM_ENABLE_ACTIONS=true` exposes the complete 34-tool surface.
2. **Atomic, bounded local notes.** Writes use a temporary file and rename. Individual note length, notes per game, and total database bytes have configurable limits.
3. **Bounded action-log rotation.** The active JSONL log rotates at a configurable byte limit, keeps a configurable number of backups, and history reads across those backups.
4. **Mocked wishlist HTTP contracts.** Offline tests now cover the wishlist-service shape, Store release/demo enrichment, partial metadata failure, news keyword filtering, and malformed responses.

Also added during the audit: GitHub Actions CI, in-memory MCP protocol tests for both registration modes, a build-before-package hook, atomic wishlist snapshots, and a fix that waits for the OS opener process to spawn before reporting success.
