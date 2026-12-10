# paydeck

## CoinGecko setup for Kiro

- MCP servers: `.kiro/settings/mcp.json` configures `coingecko` (keyless, `https://mcp.api.coingecko.com/mcp`) and `coingecko-docs` (`https://docs.coingecko.com/mcp`).
- Agent Skill: `.kiro/skills/coingecko/SKILL.md`, from [coingecko/skills](https://github.com/coingecko/skills).
- Pro API: to use `https://mcp.pro-api.coingecko.com/mcp`, supply the key through environment variables or your user-level Kiro config. Never commit API keys.
