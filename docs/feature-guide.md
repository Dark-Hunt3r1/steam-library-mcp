# Feature Guide

This guide explains the compound features added in v0.3. They are intentionally broad tools that return a useful brief instead of forcing an MCP host to stitch together dozens of tiny calls.

## Store, Reviews, DLC, And Deals

`steam_game_brief` combines base-game Store metadata, the documented Store review summary, optional bounded review samples, DLC IDs/details, demos, platforms, controller support, multiplayer/co-op category signals, ownership, and local install status.

`steam_find_deals` puts discounted wishlist games first, then adds discounted featured games that Steam did not return as owned. Prices are compared only inside the same currency. Store `appdetails` and featured categories are first-party but undocumented, so the tool reports that limitation instead of pretending they are stable supported APIs.

## Taste Profile And Discovery

`steam_discover_games` samples the most-played part of the visible library, loads Store genres/categories for those games, and weights recurring traits by playtime. It returns:

- A transparent taste profile with the most common weighted genres and capabilities.
- New featured games whose Store metadata overlaps that profile.
- Forgotten or barely played games already owned, with install/backlog context.

It excludes owned and wishlisted games from new-game recommendations. This is a local heuristic, not Steam's private Discovery Queue or Interactive Recommender. Disable new-game discovery globally with `STEAM_WEEKLY_DISCOVERY=false` or per call with `includeNewGames=false`/`includeDiscovery=false`.

## Wishlist Watchtower And Weekly Brief

`steam_check_wishlist_updates` tracks additions, removals, releases, demos, release-date changes, same-currency price drops, and new beta/playtest/demo news signals. The first run establishes a baseline and suppresses false “everything is new” alerts.

`steam_weekly_brief` adds the taste profile, owned-game rediscovery picks, and optional new-game recommendations, then returns a complete Markdown report. The MCP itself does not wake on a schedule. `scripts/steam-weekly-watch.py` acts as a small MCP client, calls the brief, and atomically writes the returned Markdown so Codex, another host, or Task Scheduler can consume it.

## Storage Commander

`steam_storage_commander` has four modes:

- `audit`: summarize installed count/size and show ranked local data.
- `find_large`: sort by manifest `SizeOnDisk`.
- `make_room`: assemble candidates until a requested space target is met.
- `uninstall_plan`: produce the same kind of candidate plan for review.

Ranking uses local size, Steam playtime/last-played data, backlog status, and local protected tags. Games marked `playing` or `want_to_play`, or matching protected tags such as `favorite`, are kept out of the plan. This tool never uninstalls; each real uninstall still goes through `steam_uninstall_game` and its layered confirmations.

## Update Center

`steam_update_center` reads build, last-update, scheduled-auto-update, byte-progress, and state-flag evidence from local `appmanifest_*.acf` files. It does not edit Steam queue/configuration files because Steam has no supported personal Web API for reordering or rescheduling the desktop client's downloads. `steam_open_download_manager` can preview and then open Steam's Downloads page after exact confirmation.

## Achievement Objectives

`steam_achievement_objectives` merges the user's unlock state, Steam's game schema, and global rarity. Locked hidden titles/objectives remain masked unless `revealHiddenTitles=true`. Even with spoilers enabled, Steam often leaves hidden descriptions blank; those are returned as unavailable rather than invented. Optional Community Guide research belongs in the MCP host, not in scraped authenticated Steam data.

## Friends And Co-op Planning

`steam_plan_game_night` reads the visible friend list or accepts explicit SteamID64 values, batches profile summaries, performs a bounded number of per-friend owned-library reads, and ranks shared games. Explicit IDs keep planning usable when Steam hides the caller's friend list. It enriches the top candidates with Store co-op/multiplayer category signals. Private/unavailable libraries are reported separately and never treated as proof that a friend owns nothing.

`steam_prepare_game_night_invites` accepts a user-written message, previews recipients, and—only after exact confirmation—opens up to four Steam chat windows. It verifies recipients against the friend list when Steam exposes it. If the friend list is private, exact SteamID64 recipients require the explicit `allowUnverifiedRecipients=true` opt-in and are labeled unverified. The user reviews/pastes the message and presses Send. The supported Steam Web API has no personal-chat send method, so the MCP does not handle cookies/session tokens or automate the Send button.

## Packaging And Discovery

Packaging means the server is installable as a normal versioned npm package: compiled `dist`, an executable `bin` entry, `prepack`, files allowlist, license, repository metadata, and reproducible tests.

Discovery means people can find and understand it: GitHub topics/releases, npm keywords, a useful README, and `server.json` plus `mcpName` metadata for the official MCP Registry. The registry metadata is prepared, but publishing must wait until the GitHub repository and npm package actually exist.
