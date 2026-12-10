# CoinGecko AI Tooling — Mandatory Agent Setup

## Purpose

All coding agents (Kiro, Antigravity, Codex) must use the official CoinGecko AI development resources when planning or implementing CoinGecko API integrations, where the agent environment supports them.

These resources have different roles:
1. **CoinGecko MCP Server:** provides live CoinGecko data to an agent during development.
2. **CoinGecko Docs MCP:** helps an agent search official CoinGecko documentation.
3. **CoinGecko Agent Skill:** provides reusable CoinGecko API knowledge and guidance.
4. **Build with AI overview:** central official setup guide.

## Official links

- Build with AI overview: https://docs.coingecko.com/ai-integration
- MCP server: https://docs.coingecko.com/ai-integration/mcp-server
- Docs MCP: https://docs.coingecko.com/ai-integration/docs-mcp
- Agent Skill: https://docs.coingecko.com/ai-integration/agent-skill

## Required setup procedure

For each agent:
1. Open the official overview and the specific setup guide.
2. Follow the current installation instructions for that agent and environment.
3. Configure credentials only as documented and only where required.
4. Confirm the MCP server can be reached and the Docs MCP can retrieve official docs.
5. Confirm the Agent Skill is loaded/available if the agent supports skills.
6. Record setup status, date, agent version, and any limitation in `HANDOFF.md`.
7. If the agent cannot support one of these resources, record that limitation and use the official documentation directly. Do not claim setup succeeded.

Do not copy guessed JSON or stale configuration examples. Use the live official guide because agent configuration formats may change.

## Agent-specific checklist

### Kiro
- Follow current official CoinGecko MCP and Docs MCP instructions for Kiro's supported MCP configuration.
- Load the Agent Skill using the currently supported Kiro skill workflow.
- Test a simple official-doc lookup and a live-data lookup.

### Antigravity
- Follow current official setup instructions for Antigravity.
- Verify the tools are available in the workspace used for this repository.
- Test official-doc lookup and live-data lookup.

### Codex
- Follow current official MCP and skill installation instructions for Codex.
- Verify tool availability in the Codex desktop/CLI environment actually used for this project.
- Test official-doc lookup and live-data lookup.

## Anti-hallucination rules

- Read current official CoinGecko docs before writing endpoint code.
- Verify endpoint path, method, authentication header, parameters, response shape, rate limit, cache rules, and plan access.
- Never invent an endpoint or response field.
- Never assume an endpoint is included in a free plan.
- Do not copy examples without checking that they match the current API version.
- Record the official source and date checked.
- If the required API access is unavailable under the user's free-only constraint, stop and report the blocker. Do not silently introduce a paid plan or another market-data provider.

## Development tooling is not production infrastructure

MCP and Agent Skill are used by agents during development only. The running application must call official CoinGecko API endpoints directly from its own server-side integration.

Production must not depend on:
- an AI coding agent being online,
- an MCP server,
- an Agent Skill,
- a developer's local MCP credentials.

MCP live-data calls may consume the user's API rate limits/credits. Keyless/shared MCP access may have shared limits. Verify current terms and plan behavior.

## Completion evidence

Record for each agent:
- setup completed or blocked,
- date,
- official instructions followed,
- successful documentation lookup,
- successful live-data lookup (if access permits),
- any API key/plan limitation,
- any unsupported agent feature.
