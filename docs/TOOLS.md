# Agent tools

What Foundry agents can do beyond chat, tasks and files. Every tool is an *action* with a permission level
(Settings → Approvals policy) and every use is in the audit log. Results the agent sees are labelled untrusted data.

| Action | Default | What it does | Setup |
|---|---|---|---|
| `web_search` | 🟢 | Top results (title, link, snippet). Agents must cite links they use. | Integrations → Web tools: Brave (`BRAVE_API_KEY`), Tavily (`TAVILY_API_KEY`) or your own SearXNG URL |
| `fetch_url` | 🟢 | Reads a public web page as plain text (≤ 20k chars). | On by default; only globally routable addresses are reached (private, loopback, link-local, CGNAT `100.64/10`, reserved, documentation and multicast ranges are refused), on every hop of a redirect. Extra blocked sites in Integrations |
| `research` | 🟢 | `{question, depth: quick\|thorough, urls?}` → searches, reads up to 3 pages (thorough: 8; ≤ 18k / 40k chars of page text in all; 90 s / 240 s), then the **research** model (else work, else default) writes claims that each cite a page it read — `[n]` plus the source list. Citations to pages that weren't fetched are dropped, and so is any claim left uncited. Runs inside the turn like `web_search`; the agent saves it with `write_file` if the task needs a report. Audited with the question and source count; tokens count toward the agent's daily budget | A search provider (as `web_search`); without one, only the `urls` the agent passes are read. `fetch_url` must be on |
| `call_api` | 🟡 | Calls a platform's API with a Vault credential: `{entry, method, path, body}`. GET results go back to the agent inside its turn. Redirects are never followed: the agent gets the 3xx status and `Location` | Vault → an API key/token entry with an **API base URL** (https only) and how the key is sent (Bearer, a header, or a query parameter). Paths are relative to that base URL |
| `deploy` | 🔴 | Deploys a folder of the project repo to Vercel or Netlify. The folder can't be the repo root and can't contain `.foundry`; the token is passed as `VERCEL_TOKEN` / `NETLIFY_AUTH_TOKEN` in the environment, never on the command line | The platform's CLI installed (`npm i -g vercel` / `npm i -g netlify-cli`) and a Vault token for it |
| `browser_*` | 🟢/🟡/🔴 | Isolated browser per integration — see [BROWSER.md](BROWSER.md). | `browser.integrations` in config.yaml; you log in yourself once |

## Per-agent tool grants (least privilege)

Give each agent only the tools it needs. The company switches a tool on (Integrations → Web tools, the Vault, the
browser config); a **grant** says which of those each person may use:

```yaml
team:
  - id: rita
    tools: [web_search, fetch_url]        # omitted = everything the company enabled; [] = no outside tools
projects:
  shop:
    agents:
      rita: { tools: [fetch_url] }        # on this project only (overrides their own grant)
```

Tool names: `web_search`, `fetch_url`, `call_api`, `deploy`, `browser` (all `browser_*` actions). `research` reads
pages, so it needs `fetch_url`; it searches only with `web_search` too (otherwise it reads the URLs it was given). The most
specific grant wins: person-on-project → person → everything the company enabled.

- The agent's prompt describes **only** granted tools.
- An ungranted tool is refused wherever it would run — when the action is applied (before any approval card is
  filed), in the tool and browser runners, and again before an approved request runs (a grant removed after the
  request was filed means it is not run). The refusal says who can grant it; nothing is done. An action type the
  model invented is refused as an unknown action.
- Agent Studio: the hire form has a Tools picker. Template defaults — researcher: search + fetch; engineer:
  fetch + call_api; bizdev: search + fetch; every other template: none. Hiring through the API with a `template`
  and no `tools` uses the same defaults; with neither, the grant is left unset.
- People → profile → **Tools** (admins): per tool, whether the company has it on and whether this person is
  granted it, plus "everything the company enabled". `GET /api/member` returns `tools` (the grant, `null` = unset),
  `tools_effective` (granted *and* enabled) and `tools_available`; `POST /api/member {id, tools}` sets it
  (`null` clears it). Project overrides: `POST /api/project/settings {id, agents: {<id>: {tools: […]}}}`.

## Credentials never reach the model

`call_api` and `deploy` get their secret only through the Vault (`Runtime.vault_use`): the entry must be scoped to
the project (and agent, if limited), "read-only" entries refuse non-GET calls, and the entry's approval rule applies
(first use per project, or every use). The secret is put in the request's auth header/query only; any echo of it in a
response is replaced with `[secret]` before the agent sees it, and the audit log records the use without the value.
An every-use approval is spent only when the secret was actually read. Changing an entry's access (read → act) or
its approval rule clears every approval given so far. Vault approvals are decided in the console only, never from a
chat channel.

## Network safety

Every connection resolves the host, checks that **every** address is globally routable, and connects to that checked
IP (TLS still verifies the real host name), so a DNS answer that changes after the check (rebinding) can't reach the
local network. Environment proxies are not used for agent fetches.

## Untrusted content in a turn

Once a turn has read untrusted content (`web_search`, `fetch_url`, `research`, `call_api`, any browser step), these actions wait
for the owner in that turn whatever the policy says: `call_api` writes (non-GET), `deploy`, `message_agent`,
`post_group`, `post_room`. `remember` is refused in that turn. The approval card says why it waits.

**Taint carries forward through tasks.** When a tainted turn writes a file for a task (`write_file`), changes a task
(`update_task`: log, output, status, …) or creates one (`create_task`), that task is marked tainted for 24 hours
(task meta `tainted_until`, `tainted_source`). Any later turn working on a tainted task starts tainted, so its outward
writes wait for the owner too — injected text can't be laundered through a file or a task note into the next turn.

**Red actions that need a Vault credential.** When an action is red (taint, policy, `deploy`) and its Vault entry also
needs the owner's approval, both requests are filed: the credential request first, and the action itself queued
behind it (`after_vault`, with why it waits). The action can't be approved until the credential request is ("approve
the credential request first"); approving the credential runs nothing by itself, and rejecting it rejects the queued
action. Once both are approved the action runs exactly once. The agent is told not to ask again — a re-ask from a later
turn would no longer know why the action was red.

**Founder-only approvals.** Credential use (`vault_use`), bids (`proposal`), client replies, project starts and
deliveries can be approved only by the founder; admins can reject them. A credential approval records the entry's
approval rule and access at filing time: if either changed before it is approved, nothing is granted and a fresh
request is filed under the current rule.

## Google Sheets / Docs

No dedicated connector yet: store a Google access token (or one minted for a service account) in the Vault with base
URL `https://sheets.googleapis.com` or `https://docs.googleapis.com` and Bearer auth, then agents use `call_api`
(e.g. `GET /v4/spreadsheets/<id>/values/A1:D20`). Tokens expire; an OAuth "Connect Google" button is not built yet.

## Not built yet

OAuth connect buttons (Google, Notion, Slack-as-a-tool), GitHub Pages deploys, file/PDF reading of fetched binaries,
and per-tool spend caps. Search results are only as good as the provider you choose.
