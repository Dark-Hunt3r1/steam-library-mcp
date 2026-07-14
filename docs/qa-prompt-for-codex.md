# QA Prompt For Codex

Copy this into a fresh Codex chat when you want an independent pass over the Steam Library MCP.

```text
You are Codex running locally on my computer.

I need you to QA the Steam Library MCP server at:

/ABSOLUTE/PATH/TO/steam-library-mcp

Goal:
Verify that the MCP works end-to-end, is safe to publish, and that all read-only Steam tools function with my local .env. Do not print or expose my STEAM_API_KEY. Do not commit anything. Do not enable action mode unless I explicitly ask.

Important safety rules:
- Never print STEAM_API_KEY.
- Do not read browser cookies, Steam login tokens, passwords, or session data.
- Do not modify Steam account data.
- Keep STEAM_ENABLE_ACTIONS=false for this QA.
- Do not run launch/install/browser-opening action tools except dry-run checks if needed.
- Treat .env as private and verify it is gitignored.

Please check:

1. Project hygiene
- Confirm .env, node_modules, dist, dist-test are ignored.
- Confirm no real STEAM_API_KEY or my real SteamID64 appears in tracked/publishable files.
- Confirm package scripts exist: build, dev, start, test, check, setup:accounts, setup:verify.
- Confirm README and docs explain setup for generic MCP clients, not only Codex.

2. Build/test
- Run npm/pnpm install only if needed.
- Run:
  - npm run check
  - npm run test
  - npm run build
  - npm run setup:verify
- Summarize pass/fail output without printing secrets.

3. Steam API behavior
Use the MCP/source code or direct safe script calls to verify:
- Profile lookup returns a non-empty profile for the configured SteamID64.
- Owned games endpoint returns a nonzero game count.
- Choose one game known to be owned and set `TEST_GAME_NAME` and `TEST_APPID` locally; confirm library search returns that game.
- Recently played endpoint works or gives a clear privacy/API caveat.
- Achievement lookup for the test game works or gives a clear Steam API/privacy/no-achievements caveat.
- Library stats returns counts/top playtime/barely played/never played.
- Recommendation tool returns honest recommendations and does not hallucinate genres.

4. Local Steam detection
- Verify steam_get_installed_games or localSteam detection reads appmanifest/libraryfolders only.
- Confirm it does not read cookies, login tokens, passwords, browser data, or credential-like files.
- Report installed count if detection works.

5. MCP protocol smoke test
- Start dist/index.js as an MCP stdio server if practical.
- Confirm it initializes and exposes tools.
- Use Codex's registered MCP tools directly if available. Test every enabled read-only tool:
  - `steam_get_profile` with `forceRefresh=true`
  - `steam_get_owned_games` with `limit=5`, `sortBy="playtime"`, `sortDirection="desc"`, `forceRefresh=true`
  - `steam_search_library` with `query=TEST_GAME_NAME` and `includeInstalledStatus=true`
  - `steam_get_game` with `appid=TEST_APPID`, `includeAchievements=true`, `includeInstalledStatus=true`
  - `steam_get_recently_played` with `count=5`, `forceRefresh=true`
  - `steam_get_achievements` with `appid=TEST_APPID`, `includeSchema=true`
  - `steam_get_installed_games` with `includeOwnedMetadata=true`
  - `steam_library_stats`
  - `steam_recommend_from_library` with `availableMinutes=60`, `preferInstalled=true`, `limit=5`
  - `steam_recommend_from_library` with `queryTerms=["shooter"]` to confirm it does not hallucinate genres and returns a caveat if no name/local-tag match exists
  - `steam_refresh_cache` with `target="profile"`
  - `steam_resolve_vanity_url` with a user-provided vanity name, if available, and explain that persona names and vanity URLs can differ
  - `steam_get_wishlist`; confirm the first-party undocumented wishlist service and Store metadata paths return clear data or a clear privacy/endpoint error
  - `steam_check_wishlist_updates` with a temporary snapshot path; confirm first run creates a baseline without reporting every existing game as new, and later checks can report release/demo transitions
- Keep outputs concise.

6. Action safety
First confirm the default safe posture with `STEAM_ENABLE_ACTIONS=false`:
- Confirm action tools are not exposed by the MCP host, or reject if somehow callable:
  - steam_launch_game
  - steam_open_install_flow
  - steam_open_store_page
  - steam_add_local_game_note
- Confirm dry-run launch URI would be `steam://run/TEST_APPID` only if using internal tests.
- Confirm no purchase/trade/automated-chat-send/account-modification tools exist; the invite helper may only preview text and open existing friends' chat windows.
- Confirm `steam_uninstall_game` is not advertised while actions are disabled.
- Confirm `steam_prepare_game_night_invites` and `steam_open_download_manager` are not advertised while actions are disabled.

Then test action mode in an isolated harness, not by opening real Steam/browser windows:
- Start the MCP server with:
  - `STEAM_ENABLE_ACTIONS=true`
  - `STEAM_REQUIRE_CONFIRMATION=true`
  - `STEAM_ALLOW_UNINSTALL=true`
  - `STEAM_ACTION_LOG_PATH` pointing to a temp JSONL file
  - `STEAM_LOCAL_DB_PATH` pointing to a temp JSON file
  - `STEAM_CACHE_DIR` pointing to a temp cache directory
- Confirm all action tools are exposed.
- Confirm wrong confirmation text is rejected.
- Call these with `dryRun=true` and exact confirmation text:
  - `steam_launch_game` appid `TEST_APPID`, confirmText `LAUNCH TEST_APPID`; expect `steam://run/TEST_APPID`, `launched=false`
  - `steam_open_store_page` appid `TEST_APPID`, confirmText `OPEN STORE TEST_APPID`; expect Steam store URL, `opened=false`
  - `steam_open_community_hub` appid `TEST_APPID`, confirmText `OPEN COMMUNITY TEST_APPID`; expect Steam Community URL, `opened=false`
  - `steam_open_achievements_page` appid `TEST_APPID`, confirmText `OPEN ACHIEVEMENTS TEST_APPID`; expect Steam achievements URL, `opened=false`
  - `steam_open_install_flow` appid `TEST_APPID`, confirmText `INSTALL FLOW TEST_APPID`; expect `steam://install/TEST_APPID`, `opened=false`, `silentInstall=false`
  - `steam_uninstall_game` for an installed test app with `dryRun=true`; expect `steam://uninstall/TEST_APPID`, `opened=false`, and required confirmation `UNINSTALL TEST_APPID`
  - `steam_open_download_manager` with `dryRun=true`; expect `steam://open/downloads`, no window, and required confirmation `OPEN DOWNLOADS`
  - `steam_prepare_game_night_invites` only with an explicitly selected existing friend and `dryRun=true`; expect a preview, `sent=false`, and no chat window
- Test local-only writes against the temp local DB:
  - `steam_add_local_game_note` appid `TEST_APPID`, confirmText `NOTE TEST_APPID`
  - `steam_set_local_backlog_status` appid `TEST_APPID`, status `revisit_later`, confirmText `SET STATUS TEST_APPID`
  - `steam_set_local_mood_tags` appid `TEST_APPID`, tags `["qa-temp", "one-hour"]`, confirmText `SET TAGS TEST_APPID`
  - `steam_get_local_game_notes` appid `TEST_APPID`; expect the temp note/status/tags
  - `steam_action_history` limit `20`; expect dry-run/success/rejected audit records
- Do not call any action with `dryRun=false` unless the user separately provides the exact confirmation text and explicitly asks to open Steam/browser windows.

7. Publishing readiness
- Confirm .env is not tracked.
- Confirm docs/setup-with-codex.md and docs/mcp-client-setup.md are present.
- Confirm README warns about cache/privacy and action mode.
- Confirm GitHub publishing should use a standalone repo, not the parent COD repo.

At the end, give me:
- Overall status: pass/fail
- Any blocking bugs
- Any non-blocking improvements
- Exact commands you ran
- Whether it is safe to publish
```
