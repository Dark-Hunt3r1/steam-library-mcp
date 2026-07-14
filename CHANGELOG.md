# Changelog

All notable changes to Steam Library MCP are documented here.

The project follows [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-07-14

The first stable release. Version 1.0.0 establishes the documented MCP tool interface and safety model as the public compatibility contract.

### Stable interface

- 21 read-only tools by default and 34 tools when optional actions are explicitly enabled.
- Steam library search, ownership and install inspection, achievements, Store/review/DLC briefs, deals, wishlist monitoring, taste-based discovery, co-op planning, storage analysis, update inspection, and weekly Markdown briefs.
- Optional confirmed flows for launch, install, uninstall, Steam pages, download management, friend-chat preparation, and MCP-local notes and backlog metadata.

### Safety and quality

- Read-only Steam-account behavior by default.
- Layered confirmation and separate feature flags for optional actions, including uninstall.
- Sanitized public configuration with environment-only credentials and redacted API errors.
- Automated type checks, 38 tests, production build, package allowlist, CI, dependency audit, and exhaustive dry-run QA support.
- Cross-platform setup, client configuration, feature, wishlist-monitoring, publishing, and security-audit documentation.

### Credits

- Conceived, directed, and maintained by [@Dark-Hunt3r1](https://github.com/Dark-Hunt3r1).
- Developed with substantial implementation, testing, documentation, security-review, sanitization, and release-preparation assistance from OpenAI Codex.

This is an independent project and is not affiliated with or endorsed by Valve or OpenAI.

## [0.3.0] - 2026-07-14

- Initial public GitHub release.
- Published the complete pre-1.0 feature set for final public-interface and release validation.

[1.0.0]: https://github.com/Dark-Hunt3r1/steam-library-mcp/compare/v0.3.0...v1.0.0
[0.3.0]: https://github.com/Dark-Hunt3r1/steam-library-mcp/releases/tag/v0.3.0
