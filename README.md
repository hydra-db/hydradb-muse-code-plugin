# HydraDB for Muse Code

Persistent, cross-session memory for [Muse Code](https://dev.meta.ai/docs/muse-code)
(Meta's terminal coding agent), powered by [HydraDB](https://hydradb.com).

Muse Code exposes **MCP**, **skills**, and **hooks**. The skills and hooks in
this repo use the plugin engine (`scripts/plugin.mjs`). The remote HydraDB MCP
server runs separately.

## How recall works on Muse Code

In a trusted Muse Code workspace, `UserPromptSubmit` can supply HydraDB recall
as model context. The `query` and `auto-recall` skills can also run a search.

| Extension point | Role | HydraDB use |
|---|---|---|
| **MCP** (`mcp_servers`) | tools the agent may call | recall (`hydradb_query`) + ingest |
| **Skills** (`.claude/skills/`) | slash commands or model-invoked skills | recall, remember, and sync |
| **Hooks** (`.muse/hooks.json`) | run commands on lifecycle events | prompt-time recall, capture, and doc sync |

The plugin passes HydraDB's sanitized `llm_prompt` in `<hydradb-context>`, not
a summary built from shortened chunks. If the server does not return that
field, the plugin falls back to its own formatter. `query --json` still
returns the structured results and adds the full block as `additionalContext`.
The skills use plain `query` so the block has more room in Muse's command
output.

Muse Code 1.5.5 limits hook stdout to **16 KiB**, including the hook JSON.
Its default command-tool output budget is **32 KiB**, including the tool
wrapper. For long recall, the plugin fits whole results in the preview and
points to a private file in `.hydradb-plugin-data/recall/`. The model can use
`muse.read_file` in line ranges to see the complete text. An oversized
`query --json` stays machine-readable and may include `additionalContextPath`
for the same reason. If a single line is too long for Read, a separate
`additionalContextReadPath` provides a soft-wrapped view without changing the
exact text in `additionalContextPath`. Later overflow writes clean up files
older than a week.
Custom Muse tool-output limits can further restrict what the host shows.

There is no plugin-wide default cap on server text. Set `maxContextChars`
(or `HYDRADB_MAX_CONTEXT_CHARS` where the hook environment permits it) to
limit the prompt-time preview. Remove that setting if you want to use the
full available hook budget.

## Setup

### 1. MCP (recall)

Add HydraDB to your Muse settings `mcp_servers` block (see `settings.snippet.json`):

```json
{
  "mcp_servers": {
    "hydradb": {
      "transport": "streamable_http",
      "url": "https://mcp.hydradb.com/mcp",
      "headers": {
        "Authorization": "Bearer ${HYDRADB_API_KEY}",
        "X-HydraDB-Database": "${HYDRADB_DATABASE}"
      },
      "enabled": true,
      "mode": "optional"
    }
  }
}
```

The MCP server needs the `/mcp` path and the `X-HydraDB-Database` header. Without the
header, it rejects every request with `400 Missing Hydra DB database`. Muse Code replaces
`${HYDRADB_API_KEY}` and `${HYDRADB_DATABASE}` with the values of the environment
variables that you set below. To use one collection, also add
`"X-HydraDB-Collection": "your-collection"`.

### 2. Skills (slash commands)

Muse Code auto-discovers skills from `.claude/skills/` (and `.codex/skills`,
`.agents/skills`). This repo ships the HydraDB skills there, so `/hydradb …`
commands are available once the workspace is trusted. Manage with
`muse skills list` / `muse skills enable <id> --scope project`.

### 3. Hooks (automatic recall, capture, and sync)

`.muse/hooks.json` wires [lifecycle events](https://dev.meta.ai/docs/muse-code/extending#hooks) to the engine:

| Event | Engine action |
|---|---|
| `SessionStart` | sync workspace docs into HydraDB |
| `UserPromptSubmit` | recall relevant context and record the prompt for `Stop` |
| `PostToolUse` (file writes) | incremental sync |
| `Stop` | capture the completed turn |

Configure the plugin from the example files. Muse clears most environment
variables for hook commands, so use an ignored `.hydradb-plugin.local.json`
with settings that can be resolved from the hook, or explicitly configure the
hook environment. Do not commit credentials. For commands that inherit your
shell environment you can also use:

```bash
export HYDRADB_API_KEY="your-api-key"
export HYDRADB_DATABASE="your-database"
```

## Running

Muse gates project skills and hooks behind workspace trust. Skill commands
also need permission to run `node`. For example, when a profile permits it:

```bash
muse exec --trust-workspace "what did we decide about X?"
```

Use `node scripts/plugin.mjs last-recall --json` to inspect what the hook
emitted. This does not confirm that the host forwarded it to the model.

## HydraDB API

The plugin calls the HydraDB v2 API. For the API reference, see
[docs.hydradb.com/api-reference/v2](https://docs.hydradb.com/api-reference/v2).

## License

Apache-2.0 - Copyright (c) 2026 HydraDB

## Offline behavioral tests

Run the query and metadata regression tests with Node.js:

```bash
node --test tests/openapi-query.test.mjs
```
