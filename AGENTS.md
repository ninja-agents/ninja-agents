# Agents

## Project Overview

Ninja Agents is a shared playground for AI agents that help engineering teams with recurring workflows -- weekly status reports, sprint retrospectives, and repository documentation audits. Each agent is a self-contained directory under `agents/` with its own scripts, configuration, and data. Agents run inside Claude Code, Cursor, or Codex, using GitHub as the sole project MCP server and direct APIs for Jira and GitLab.

The repo follows a "data collector + deterministic script" pattern: existing agent-owned collectors read APIs directly; other workflows invoke standalone root API commands and adapt their JSON results to existing CSV/JSON caches. GitHub MCP remains available for workflow reads. TypeScript scripts generate structured output, and the agent writes prose requiring synthesis.

## Available Agents

| Agent                                                                        | Description                                                                                                    | Docs                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [weekly-team-update](agents/weekly-team-update/)                             | Generates a leadership-ready weekly status report from GitHub, GitLab, and Jira                                | [README](agents/weekly-team-update/README.md)               |
| [sprint-review](agents/sprint-review/)                                       | Sprint retrospective analysis from active Jira sprint                                                          | [README](agents/sprint-review/README.md)                    |
| [sprint-planning-analysis](agents/sprint-planning-analysis/)                 | Sprint planning health-check against velocity baseline                                                         | [README](agents/sprint-planning-analysis/README.md)         |
| [repo-contextification](agents/repo-contextification/)                       | Audit repo docs and AI-readiness, interactively scaffold missing files                                         | [README](agents/repo-contextification/README.md)            |
| [jira-qe-story](agents/jira-qe-story/)                                       | Generate QE story from dev Jira story with acceptance criteria and test scenarios                              | [README](agents/jira-qe-story/README.md)                    |
| [jira-sprint-tickets-updater](agents/jira-sprint-tickets-updater/)           | Transition Jira sprint tickets based on linked GitHub PR status                                                | [README](agents/jira-sprint-tickets-updater/README.md)      |
| [slack-channels-analyzer](agents/slack-channels-analyzer/)                   | Analyze Slack channels to identify UI-related topics and trends                                                | [README](agents/slack-channels-analyzer/README.md)          |
| [jira-add-missing-activity-type](agents/jira-add-missing-activity-type/)     | Add missing Activity Type to completed Jira tickets via classification rules                                   | [README](agents/jira-add-missing-activity-type/README.md)   |
| [jira-story-points](agents/jira-story-points/)                               | Estimate story points for unpointed Jira tickets using historical team data                                    | [README](agents/jira-story-points/README.md)                |
| [jira-bugs-missing-qe](agents/jira-bugs-missing-qe/)                         | Find resolved bugs missing QA Contact, identify verifiers, and set the field                                   | [README](agents/jira-bugs-missing-qe/README.md)             |
| [jira-move-cnv2networking](agents/jira-move-cnv2networking/)                 | Move CNV networking tickets to OCPBUGS (bugs) or the RFE project (feature requests)                            | [README](agents/jira-move-cnv2networking/README.md)         |
| [jira-fix-version](agents/jira-fix-version/)                                 | Set fixVersions on resolved tickets by tracing merged PR branches                                              | [README](agents/jira-fix-version/README.md)                 |
| [cve-verification-console-plugins](agents/cve-verification-console-plugins/) | NMState/networking plugin ART public-source assessment; optional pre-GA image metadata/source-label assessment | [README](agents/cve-verification-console-plugins/README.md) |
| [cnv-ui-epic-refine](agents/cnv-ui-epic-refine/)                             | Create or refine CNV UI Epic with DEV/AUTOMATION/DOC stories to standard                                       | [README](agents/cnv-ui-epic-refine/README.md)               |

## IDE Support

This repo works with multiple AI-powered IDEs:

- **Claude Code** -- agent specs in [`.claude/agents/`](.claude/agents/), skill shortcuts in [`.claude/skills/`](.claude/skills/), project context in [`CLAUDE.md`](CLAUDE.md). Invoke agents with `/skill-name` commands.
- **Cursor** -- project rules in [`.cursor/rules/`](.cursor/rules/), MCP config in [`.cursor/mcp.json`](.cursor/mcp.json). Invoke agents by mentioning `@agent-name` in chat or describing what you need.
- **Codex** -- skills in [`.agents/skills/`](.agents/skills/) link to the detailed Claude agent specs; MCP config is [`.codex/config.toml`](.codex/config.toml). Select a skill with `$` or `/skills` and choose a model per session, for example `codex -m gpt-6-luna`.

## Conventions and Patterns

### Agent Directory Structure

Every agent follows the layout defined in [agents/\_template/](agents/_template/):

```text
agents/{name}/
  README.md           # prerequisites, usage, how it works
  scripts/            # TypeScript scripts for deterministic output
  data/
    config.json       # agent-specific configuration
    cache/            # temporary CSV data (gitignored)
    output/           # generated reports (gitignored)
```

### Data Flow Pattern

1. Agent spec (`.claude/agents/{name}.md`) defines the step-by-step workflow
2. Existing agent-owned direct collectors, GitHub MCP reads, or standalone root `jira-rest`/optional QE `gitlab-read` commands collect data; the model adapts command output to the workflow's existing CSV/JSON cache schema in `data/cache/`. Root tools paginate internally and are invoked, never imported between agents.
3. A TypeScript script reads the CSV cache and generates the structured report in `data/output/`
4. The AI agent writes prose sections that require synthesis (highlights, takeaways)
5. A validation script checks the output for correctness (links, format, data quality)

`cve-verification-console-plugins` assesses ART-reported public source for the configured `nmstate-console-plugin` or `networking-console-plugin` profile, a current Jira technical identity, and requested numeric OCP minor, using an explicit or previously approved platform. Each profile owns its Jira component mapping, ART identity, approved source repositories, and lockfile path. Without an explicit selection, exactly one profile must match current Jira for the requested minor; ambiguous matches require a choice and no match blocks assessment. Explicit selections are still checked against refreshed Jira. Source assessment runs first and supports mapped GA and pre-GA numeric minors without lifecycle admission; no cluster or kubeconfig is needed. The optional, separately requested image assessment is limited to the selected profile's configured pre-GA ART streams and uses `skopeo` with borrowed Quay Basic authentication to inspect image metadata and source labels, not image layers or runtime dependencies. Neither assessment establishes shipped-release remediation. Prerequisites for source are Jira read access, ART/public source and advisory access, and private storage; image assessment additionally needs `skopeo` and a borrowed Quay Basic-auth file. Stored reports are sealed and independently replay-validated before summary generation. Jira is read-only.

### Naming Conventions

- Agent directories: lowercase with hyphens (`weekly-team-update`, `sprint-review`)
- Agent specs: `.claude/agents/{agent-name}.md`
- Skill shortcuts: `.claude/skills/{skill-name}/SKILL.md`
- Codex skills: `.agents/skills/{skill-name}/SKILL.md`; link `references/agent-workflow.md` to the agent spec when one exists
- Cursor rules: `.cursor/rules/{agent-name}.mdc`
- Config files: `data/{descriptive-name}.json` (e.g., `team-config.json`, `sprint-config.json`)
- Cache files: `data/cache/{source}-{type}.csv` (e.g., `github-prs.csv`, `jira-tickets.csv`)

### MCP Tool Requirements

- GitLab queries MUST include `scope: "all"` -- without it, results may be empty
- Jira `cloudId` uses the site URL (e.g., `your-site.atlassian.net`), not a UUID
- Only `resolution = "Done"` counts as a completed Jira deliverable
- CSV fields containing commas must be wrapped in double quotes

### Jira Write Operations

The Rovo MCP server is read-only for issue fields and comments. All Jira writes (setting fields, adding comments) MUST use the REST API via TypeScript scripts with Basic Auth (`JIRA_API_TOKEN` env var + `jira.user_email` from config). Never use `editJiraIssue` or `addCommentToJiraIssue` MCP tools for writes.

Scripts that add comments MUST check for existing comments with a matching prefix/marker before posting, to prevent duplicates when re-running an agent on the same tickets.

### TypeScript Conventions

- Target ES2022, `NodeNext` module resolution
- Use `import.meta.dirname` instead of `dirname(fileURLToPath(import.meta.url))`
- Add type assertions to `JSON.parse` calls
- Use `String(e)` for caught errors in template literals
- All agent dependencies are managed in the root `package.json`

## Review Guidelines

When reviewing changes to this repo, check for:

- **Agent isolation** -- each agent is self-contained; no cross-agent imports (shared team config is the exception, accessed via a config path)
- **Deterministic output** -- scripts produce the same output for the same input; non-deterministic prose is clearly separated (Key Takeaways, product summaries)
- **No hardcoded data** -- team members, project keys, and board IDs come from config files, not source code
- **No committed secrets** -- tokens resolve from environment variables via `${VAR_NAME}` in `.mcp.json`
- **CSV quoting** -- fields with commas are double-quoted; internal quotes are escaped by doubling
- **Link hygiene** -- all report links use markdown hyperlinks with descriptive text, not bare URLs
- **Lint/format compliance** -- `npm run lint` and `npm run format:check` pass at the repo root

## Shared Agent Conventions

These conventions are referenced by agent specs to avoid duplicating boilerplate. When a spec says "follow the X convention from AGENTS.md", look here.

### Jira Constants

- **cloudId**: `"redhat.atlassian.net"` (all Jira queries)
- **Custom fields**: sprint = `customfield_10020`, story points = `customfield_10028`, QA contact = `customfield_10470`, activity type = `customfield_10464`
- **Completed deliverable**: only `resolution = "Done"` counts

### Script Exit Codes

All agent TypeScript scripts follow this contract:

- **Exit 0**: Success. Proceed to next step.
- **Exit 1**: Fatal error. Display the error message. STOP.
- **Exit 2**: Data quality problem. Display the error. Ask user to retry or proceed.
- **Exit 3**: Warnings present. Output was generated. Note warnings and proceed.

### Jira Pagination

When querying Jira REST API with paginated results, use `startAt` parameter:

1. Start with `startAt=0`, `maxResults=100`
2. If the response contains `total > startAt + maxResults`, increment `startAt` by 100 and repeat
3. Combine all pages before proceeding

### User Approval Flow

When an agent modifies Jira tickets, display a preview table and prompt:

```
Ready to [apply/set] [these N items]?

- **yes** — apply all updates
- **select** — let me pick which ones to apply
- **abort** — cancel, no tickets will be modified
```

Wait for the user's response. NEVER proceed without explicit approval. This is non-negotiable.

### CSV Quoting

- Wrap any field containing a comma in double quotes
- Escape internal double quotes by doubling them (`""`)
- Do NOT quote fields that don't contain commas

### Progress Communication

Before starting work, display a numbered step overview. Prefix every status line with `[N/X]` where N is the current step. Keep updates to one line each.

### Sequential Processing

Process Jira write operations sequentially to avoid rate limits. Do not fire parallel update calls.

### Validation Checkpoints

After data collection, verify:

- The query succeeded (no errors). If it returned 0 tickets, display a message and STOP.
- If the MCP/API call returned an error, display it, STOP, and ask user how to proceed.

## Contributing a New Agent

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full contribution workflow. In Claude Code, run `/create-agent` to scaffold everything automatically. In Cursor, copy `agents/_template/` and follow the wiring guide in the template README.
