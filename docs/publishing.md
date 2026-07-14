# Publishing And Versions

No repository, package, registry entry, commit, or push is created by these instructions alone.

## How Versions Work

Versions such as `0.3.0`, `1.0.0`, and `1.1.0` are cumulative releases, not separate editions. After registry publication, `npm install steam-library-mcp` or `npx steam-library-mcp` uses the version tagged `latest`. npm normally retains older published versions, so a user can deliberately install one with `steam-library-mcp@0.3.0`. GitHub tags/releases also show the history and release notes.

If intermediate builds are never published/tagged, users will only see the versions that are actually released. `1.0.0` means the documented tool interface and safety model are considered stable; it does not erase the earlier `0.3.0` GitHub release.

## Prepared Discovery Metadata

- npm package name: `steam-library-mcp`
- MCP Registry name: `io.github.dark-hunt3r1/steam-library-mcp`
- prospective repository: `https://github.com/Dark-Hunt3r1/steam-library-mcp`
- local registry manifest: `server.json`

The official MCP Registry hosts metadata, not package files. Its current flow requires the package to be published to npm first, with `package.json.mcpName` exactly matching `server.json.name`.

## Release Checklist

1. Run `npm ci`, `npm run check`, `npm test`, and `npm run build`.
2. Run `npm pack --dry-run` and inspect the allowlisted package contents.
3. Run a production dependency audit and a secret/personal-path scan.
4. Initialize the sanitized public folder as its own Git repository.
5. Commit intentionally, create the GitHub repository, and push only after explicit approval.
6. Verify the final package name is available and authenticate to npm.
7. Publish the npm package.
8. Install the official `mcp-publisher`, validate `server.json`, authenticate with GitHub, publish the Registry entry, and verify it via Registry search.

The MCP Registry is still described as preview in its official documentation, so revalidate its schema and publisher workflow immediately before release.
