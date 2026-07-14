# Guided Setup With Codex

This file is a playbook for Codex or another local coding agent helping a user set up `steam-library-mcp`.

The goal is to help the user configure a local read-only Steam Library MCP without exposing secrets in chat, commits, screenshots, or logs.

## Hard Boundaries

Do not:

- Ask the user to paste a Steam Web API key into chat.
- Ask the user to paste a Steam Guard recovery code into chat.
- Read browser cookies, browser sessions, Steam login tokens, passwords, or Steam credential files.
- Store Steam credentials.
- Scrape Steam login pages.
- Enable action tools unless the user explicitly asks for action mode.
- Enable uninstall unless the user explicitly asks for it; keep `STEAM_ALLOW_UNINSTALL=false` otherwise.
- Commit `.env`, cache files, local DB files, or action logs.

It is OK to:

- Read Steam `config/loginusers.vdf` to discover benign account metadata such as SteamID64, account name, persona name, and most-recent-login flag.
- Open official Steam pages for the user.
- Create `.env` with `STEAM_ID_64` and a blank `STEAM_API_KEY=`.
- Verify the API key locally without printing the key.

## Human-Friendly Flow

1. Build the project:

   ```bash
   npm install
   npm run build
   ```

2. Find the Steam account:

   ```bash
   npm run setup:accounts
   ```

   Ask the user which account/persona is correct if more than one appears.

3. Create `.env` from `.env.example`.

   Add the selected SteamID64:

   ```env
   STEAM_API_KEY=
   STEAM_ID_64=your_17_digit_steamid64_here
   ```

4. Open the official Steam Web API key page:

   ```text
   https://steamcommunity.com/dev/apikey
   ```

5. If Steam says the account requires Steam Guard Mobile Authenticator:

   - Tell the user to install/open the official Steam Mobile App.
   - Sign in to the correct account.
   - Go to Steam Guard, usually the shield icon.
   - Add the authenticator.
   - Verify SMS/email prompts as Steam requests.
   - Save the Steam Guard recovery code somewhere private.
   - Explicitly say not to paste the recovery code into chat.

6. On the API key page:

   - Domain name: `localhost`
   - Accept the Steam Web API Terms of Use.
   - Approve any Steam Guard confirmation on the phone.
   - The user copies the generated key into `.env` themselves:

     ```env
     STEAM_API_KEY=the_key_steam_shows
     STEAM_ID_64=your_17_digit_steamid64_here
     ```

7. Verify without printing the key:

   ```bash
   npm run setup:verify
   ```

   A good result prints the SteamID64, persona name, and visibility state, but never the API key.

8. Register with Codex in read-only mode.

   Prefer the documented `codex mcp add` flow when available:

   ```bash
   codex mcp add steam-library \
     --env STEAM_API_KEY="$STEAM_API_KEY" \
     --env STEAM_ID_64="$STEAM_ID_64" \
     -- node /ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js
   ```

   If the user keeps secrets in `.env`, set `cwd` to the MCP repo in `config.toml` so the server can load `.env`.

9. Keep action tools disabled by default.

   Use `STEAM_ENABLE_ACTIONS=false` unless the user explicitly asks for action mode. If action mode is enabled, keep `default_tools_approval_mode = "prompt"` and keep confirmation requirements. Uninstall should also require `STEAM_ALLOW_UNINSTALL=true`; the tool previews first, uses MCP user elicitation when supported or exact confirmation text as a fallback, and then opens Steam's native confirmation flow.

## Suggested Codex Prompt For Users

```text
Help me set up steam-library-mcp. Follow docs/setup-with-codex.md exactly.
Do not ask me to paste secrets into chat. Use read-only mode.
```

## Final Smoke Tests

Ask Codex:

```text
Use the Steam MCP. Search my Steam library for Outriders.
```

Then:

```text
Use the Steam MCP. What games have I barely played?
```

If either fails, check:

- `.env` exists in the MCP repo.
- `STEAM_API_KEY` is non-empty.
- `STEAM_ID_64` is a 17-digit SteamID64.
- Codex has been restarted or a new thread has been opened after MCP config changes.
- Steam profile/game details privacy allows the requested data.
