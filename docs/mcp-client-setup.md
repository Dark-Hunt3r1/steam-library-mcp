# MCP Client Setup

`steam-library-mcp` is model-agnostic. It is a local MCP server that speaks the standard Model Context Protocol over stdio.

That means it can work with any MCP host/client that can launch a local command and pass environment variables, including coding agents, desktop chat apps, IDEs, and custom MCP clients. The LLM brand is not the important part; MCP client support is.

## Compatibility Rule

This server works when the client supports:

- Local MCP servers over stdio.
- Running a command like `node /path/to/dist/index.js`.
- Passing environment variables or setting a working directory containing `.env`.

This server is not currently a hosted remote MCP server. Web-only products that only accept remote Streamable HTTP MCP URLs will need a separate hosted wrapper. For this Steam library use case, local stdio is the safer default because it can read local Steam install manifests and keep the user's Steam API key on their machine.

## Build Once

```bash
npm install
npm run build
```

Create `.env`:

```env
STEAM_API_KEY=your_steam_web_api_key_here
STEAM_ID_64=your_17_digit_steamid64_here
STEAM_ENABLE_ACTIONS=false
```

The server loads `.env` from its current working directory. Most MCP clients let you set either `cwd` or explicit environment variables. Prefer explicit env vars for production-ish setups; use `cwd` plus `.env` for local personal use.

## Generic Local Stdio Config

Many MCP clients use some variation of this shape:

```json
{
  "mcpServers": {
    "steam-library": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js"],
      "cwd": "/ABSOLUTE/PATH/TO/steam-library-mcp",
      "env": {
        "STEAM_ENABLE_ACTIONS": "false"
      }
    }
  }
}
```

If your client does not support `cwd`, put the secrets directly in the client-managed environment instead:

```json
{
  "mcpServers": {
    "steam-library": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js"],
      "env": {
        "STEAM_API_KEY": "your_steam_web_api_key_here",
        "STEAM_ID_64": "your_17_digit_steamid64_here",
        "STEAM_ENABLE_ACTIONS": "false"
      }
    }
  }
}
```

Do not commit either version if it contains your real API key.

## Claude Desktop

Claude Desktop supports local MCP servers. Newer Claude Desktop builds also support Desktop Extensions for easier installs, but manual local MCP configuration is still useful for development and custom servers.

Open Claude Desktop's developer settings and edit the MCP config. Add:

```json
{
  "mcpServers": {
    "steam-library": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js"],
      "cwd": "/ABSOLUTE/PATH/TO/steam-library-mcp",
      "env": {
        "STEAM_ENABLE_ACTIONS": "false"
      }
    }
  }
}
```

On Windows, use escaped backslashes:

```json
{
  "mcpServers": {
    "steam-library": {
      "command": "node",
      "args": ["C:\\Users\\you\\path\\to\\steam-library-mcp\\dist\\index.js"],
      "cwd": "C:\\Users\\you\\path\\to\\steam-library-mcp",
      "env": {
        "STEAM_ENABLE_ACTIONS": "false"
      }
    }
  }
}
```

Fully quit and reopen Claude Desktop after changing MCP config.

## Claude Code

Claude Code has MCP commands for adding local servers. Use the command form from the current Claude Code docs for your install, with this server command:

```bash
node /ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js
```

Pass `STEAM_API_KEY`, `STEAM_ID_64`, and `STEAM_ENABLE_ACTIONS=false` through Claude Code's MCP environment mechanism, or start it from the repo directory where `.env` lives.

## Codex

Codex supports local MCP stdio servers through `codex mcp add` or `config.toml`.

```bash
codex mcp add steam-library \
  --env STEAM_API_KEY="$STEAM_API_KEY" \
  --env STEAM_ID_64="$STEAM_ID_64" \
  --env STEAM_ENABLE_ACTIONS=false \
  -- node /ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js
```

For a fuller Codex-specific walkthrough, see [setup-with-codex.md](setup-with-codex.md).

## Gemini, Grok, IDEs, And Other Hosts

Use the generic local stdio pattern if the host supports MCP:

```text
Command: node
Args: /ABSOLUTE/PATH/TO/steam-library-mcp/dist/index.js
Working directory: /ABSOLUTE/PATH/TO/steam-library-mcp
Environment:
  STEAM_API_KEY=...
  STEAM_ID_64=...
  STEAM_ENABLE_ACTIONS=false
```

If a product only supports remote MCP URLs, this local stdio server will not connect directly. A remote wrapper would need different security design because it would handle per-user Steam API keys and could not detect local installed Steam games.

## Recommended Client Instructions

Add these instructions to any MCP client that lets you describe the server:

```text
Steam-account-read-only library intelligence MCP. Use steam_search_library before answering ownership questions, steam_game_brief for Store/review/DLC context, steam_weekly_brief for recurring wishlist/discovery reports, and steam_storage_commander only for non-destructive planning. Never claim a game is not owned unless the Steam API result was successfully fetched and visibility caveats were considered. Action/local-write tools are not registered unless STEAM_ENABLE_ACTIONS=true. Opening friend chat windows never sends a message. Uninstall additionally requires STEAM_ALLOW_UNINSTALL=true, explicit user confirmation, local-install verification, and Steam's native confirmation. Never buy, trade, auto-send chat, scrape credentials, handle cookies/sessions, modify account settings, edit Steam queue/config files, delete game files directly, or silently uninstall.
```

The server also sends these instructions during MCP initialization, but adding them to the host/client notes can help tools be used more predictably.

## Setup Prompt For Any MCP-Aware Agent

```text
Help me set up steam-library-mcp as a local read-only MCP server.
Follow docs/setup-with-codex.md for the safe Steam API key flow, even if you are not Codex.
Do not ask me to paste secrets, Steam Guard recovery codes, browser cookies, or Steam credentials into chat.
Keep STEAM_ENABLE_ACTIONS=false unless I explicitly ask for action mode.
```

## Smoke Test

After your MCP client reloads:

```text
Use the Steam Library MCP. Search my Steam library for Outriders.
```

Then:

```text
Use the Steam Library MCP. What games have I barely played?
```

For a weekly wishlist-monitoring prompt and the limitations of Steam's undocumented wishlist and Store metadata endpoints, see [wishlist-monitoring.md](wishlist-monitoring.md).
