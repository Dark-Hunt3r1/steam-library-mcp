# Wishlist Monitoring

The MCP can establish a local wishlist baseline and report changes on later checks. It does not run its own scheduler. A Codex automation, cron job, Task Scheduler entry, or another MCP host can call the check tool weekly.

## Important API Limitation

Steam does not document a supported consumer Web API method for reading a user's wishlist. `steam_get_wishlist` and `steam_check_wishlist_updates` use Steam's first-party but undocumented wishlist service:

```text
https://api.steampowered.com/IWishlistService/GetWishlist/v1/?steamid=<steamid64>
```

Names, release status, dates, and demos are enriched through Steam's first-party but undocumented Store `api/appdetails` endpoint. Neither endpoint requires a cookie or browser session, but both are unsupported interfaces that may change or stop working, and availability can depend on Steam privacy settings. The MCP will not scrape an authenticated browser session.

## What The Weekly Check Detects

`steam_check_wishlist_updates` compares the current wishlist with a local snapshot and reports:

- Newly released games, based on a saved unreleased-to-released transition.
- Newly available demos, based on a saved no-demo-to-demo transition in Store metadata.
- Same-currency price drops based on the previous successful metadata snapshot.
- Release-date or release-label changes.
- Games added to or removed from the wishlist.
- New Steam news posts containing playtest, beta, demo, alpha, technical-test, or free-weekend terms.

The news matches are signals, not guarantees that access is currently available. Steam has no documented consumer API for checking whether a Playtest signup, beta branch, or test build is currently open. News scanning uses the documented public `ISteamNews/GetNewsForApp/v2` endpoint and can still miss announcements.

## First Run

The first call creates a baseline and deliberately does not report every existing wishlist game as newly added. By default, the snapshot is stored in the OS user cache directory as `wishlist-state.json`. Override it with `STEAM_WISHLIST_STATE_PATH`.

```text
Use steam_check_wishlist_updates with includeNewsSignals=true and saveSnapshot=true. This is the initial baseline; summarize whether the wishlist was readable, but do not treat existing items as new releases.
```

## Weekly Automation Prompt

Use a prompt like this in a weekly automation:

```text
Use the Steam Library MCP and call steam_check_wishlist_updates with:
- includeNewsSignals=true
- sinceDays=8
- saveSnapshot=true

If there are newly released games, release-date changes, wishlist additions/removals, or new playtest/beta/demo news signals, give me a concise alert with game names, dates, matched signal terms, and Steam links. Clearly label news keyword matches as best-effort signals rather than confirmed access. If there are no changes, say only that there are no new wishlist updates this week.
```

The automation should run in the same user account and with the same cache/state path each time. Otherwise every run will look like a new baseline.

For the combined wishlist, rediscovery, and optional new-game recommendation report, call `steam_weekly_brief`. It returns the report as Markdown. New-game discovery is enabled by default and can be disabled per call with `includeDiscovery=false` or globally with `STEAM_WEEKLY_DISCOVERY=false`.

## Python Companion And Markdown Output

After `npm run build`, the included companion can call the MCP and write the returned Markdown without duplicating Steam API logic:

```powershell
python scripts\steam-weekly-watch.py
```

Choose a destination or disable discovery for one run:

```powershell
python scripts\steam-weekly-watch.py --output "$env:USERPROFILE\Documents\steam-weekly-brief.md" --no-discovery
```

The script uses the same `.env`/environment and snapshot path as the MCP, writes via temporary-file replacement, and prints only the destination or a redacted MCP error. It does not contain a Steam key/ID and does not create a scheduled task automatically. If Task Scheduler runs it, use the current logged-in user, limited privileges, an absolute Python path, the project as the working directory, network availability, and “start when available.” Do not put the API key or SteamID in task arguments or exported XML.

## Tuning

| Input or variable | Default | Purpose |
| --- | --- | --- |
| `sinceDays` | `8` | How far back recent Steam news signals are considered. |
| `maxNewsApps` | `25` | Maximum wishlist games whose recent news is checked per call. Increase carefully for large wishlists. |
| `STEAM_WISHLIST_METADATA_MAX_APPS` | `100` | Maximum wishlist apps enriched with release/demo metadata per check. |
| `STEAM_WISHLIST_STATE_PATH` | OS cache directory | Persistent local comparison state. |
| `STEAM_STORE_COUNTRY` | `US` | Store country used for wishlist metadata. |
| `STEAM_STORE_LANGUAGE` | `english` | Store language used for names and release labels. |
| `STEAM_WEEKLY_DISCOVERY` | `true` | Include new-game recommendations in the combined weekly brief. |
| `STEAM_TASTE_SAMPLE_SIZE` | `30` | Number of top-played games analyzed for taste. |
| `STEAM_WEEKLY_REPORT_PATH` | OS cache directory | Suggested Markdown destination used by the companion. |

Wishlist state contains app IDs, names, last-seen release/demo/price metadata, seen news IDs, a one-way hash of the configured SteamID64, and timestamps. Treat it as private local preference data and do not commit it.

## Steam References

- [Supported Steamworks Web API interfaces](https://partner.steamgames.com/doc/webapi?language=english) — there is currently no consumer wishlist method.
- [ISteamNews/GetNewsForApp](https://partner.steamgames.com/doc/webapi/ISteamNews?language=english) — supported public news source used for best-effort signals.
- [Steam Playtest](https://partner.steamgames.com/doc/features/playtest?language=english) — explains how playtests attach to a base game's store page and how access notifications work.
- [Steam release dates](https://partner.steamgames.com/doc/store/release_dates?language=english) — explains why dates can remain broad or change.
- [Steam wishlists](https://partner.steamgames.com/doc/marketing/wishlist?language=english) — documents Steam's own release, discount, and demo notifications.
