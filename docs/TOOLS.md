# Agent tools

What Foundry agents can do beyond chat, tasks and files. Every tool is an *action* with a permission level
(Settings → Approvals policy) and every use is in the audit log. Results the agent sees are labelled untrusted data.

| Action | Default | What it does | Setup |
|---|---|---|---|
| `web_search` | 🟢 | Top results (title, link, snippet). Agents must cite links they use. | Integrations → Web tools: Brave (`BRAVE_API_KEY`), Tavily (`TAVILY_API_KEY`) or your own SearXNG URL |
| `fetch_url` | 🟢 | Reads a public web page as plain text (≤ 20k chars), and fetched files: PDFs (text only, ≤ 10 MB, first 40 pages), text / CSV / JSON / Markdown / XML. Any other file is refused with its type and size — nothing fetched is ever opened by another program or run. | On by default; only globally routable addresses are reached (private, loopback, link-local, CGNAT `100.64/10`, reserved, documentation and multicast ranges are refused), on every hop of a redirect. Extra blocked sites in Integrations |
| `research` | 🟢 | `{question, depth: quick\|thorough, urls?}` → searches, reads up to 3 pages (thorough: 8; ≤ 18k / 40k chars of page text in all; 90 s / 240 s), then the **research** model (else work, else default) writes claims that each cite a page it read — `[n]` plus the source list. Citations to pages that weren't fetched are dropped, and so is any claim left uncited. Runs inside the turn like `web_search`; the agent saves it with `write_file` if the task needs a report. Audited with the question and source count; tokens count toward the agent's daily budget | A search provider (as `web_search`); without one, only the `urls` the agent passes are read. `fetch_url` must be on |
| `call_api` | 🟡 | Calls a platform's API with a Vault credential: `{entry, method, path, body}`. GET results go back to the agent inside its turn. Redirects are never followed: the agent gets the 3xx status and `Location` | Vault → an API key/token entry with an **API base URL** (https only) and how the key is sent (Bearer, a header, or a query parameter). Paths are relative to that base URL |
| `deploy` | 🔴 | Deploys a folder of the project repo to Vercel, Netlify or GitHub Pages. The folder can't be the repo root and can't contain `.foundry`; the token is passed as `VERCEL_TOKEN` / `NETLIFY_AUTH_TOKEN` in the environment, never on the command line. GitHub Pages: see below | Vercel/Netlify: the platform's CLI installed (`npm i -g vercel` / `npm i -g netlify-cli`) and a Vault token for it. GitHub Pages: `git`, plus the owner's `gh auth login` or a Vault GitHub token |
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

## Reading fetched files

`fetch_url` (and `research`, which reads pages the same way) decides by the `Content-Type` and, for unlabelled or
`application/octet-stream` bodies, by the bytes:

- **HTML** → text without scripts/styles (as before). **text/\*, CSV, JSON, Markdown, XML, YAML** → as-is, labelled
  (`— CSV`, `— JSON`, …). ≤ 1.5 MB read, ≤ 20k characters shown, `(truncated)` when cut.
- **PDF** (`application/pdf`, or a body starting `%PDF-`) → text of the first 40 pages via
  [pypdf](https://pypi.org/project/pypdf/) (optional: `pip install 'james-monitoring[pdf]'`, also in `[all]`).
  Without pypdf the agent is told exactly that. PDFs over 10 MB are refused (by `Content-Length` before reading,
  and again after). Password-protected or malformed PDFs are refused with a reason. Only text is extracted: no
  JavaScript, forms, attachments or links in the file are acted on.
- **Anything else** (zip, images, executables, office files, unlabelled binary) → refused with its type and size.

The result is the same untrusted, tainting tool result as a page (see *Untrusted content in a turn*).

## Daily caps per tool

```yaml
tools:
  caps:                 # uses per agent per day; missing or 0 = no cap
    web_search: 50
    fetch_url: 100
    call_api: 30
    deploy: 3
    research: 10
    browser_steps: 200  # every browser_* action
team:
  - id: rita
    tool_caps: { fetch_url: 300, deploy: 0 }   # overrides for one person (0 lifts the company cap)
```

Counted per agent per calendar day (company timezone) in the runtime state (`tool_uses`, 31 days kept). The check
and the count are one state update, so two turns can't both take the last use. `call_api` and `deploy` are counted
only once their Vault credential was actually obtained (a use that waits for approval doesn't count); everything
else counts when it starts. Over the cap the tool is refused — the agent sees e.g. *"Rita has used today's cap of
100 fetch url uses (tools.caps.fetch_url) — no more until tomorrow…"* — and the audit log records `tool cap reached`.
Edit the company caps in **Integrations → Web tools → Daily caps** (`POST /api/tools {caps: {...}}`), which also
shows today's uses per agent; the People drawer → Tools shows that person's uses against their caps
(`GET /api/member` → `tool_caps`, `tool_uses_today`). Per-person overrides are config-only for now.

## GitHub Pages deploys

`{"type":"deploy","target":"github-pages","dir":"dist","repo":"owner/name"?,"entry":"<vault id>"?}` publishes the
built folder as the next commit of the **`gh-pages`** branch of the project repo's `origin` (or of `repo` on
github.com). Like every deploy it is 🔴 — it always waits for the owner.

- The commit is built in a throwaway git directory from exactly that folder; the project's checkout, index and
  branches are not touched. The folder can't be the repo root, can't contain `.foundry`, and can't contain `.git`.
- Its parent is the current `gh-pages` tip and the push names only `refs/heads/gh-pages`, without `+` or
  `--force`: if someone pushed meanwhile, the push fails rather than overwriting their work. No other branch is
  ever pushed. An unchanged folder is reported as "already up to date" and nothing is pushed.
- Credentials: a Vault token (`entry`, kind token, approval rule applies) is handed to git by a credential helper
  through the environment (never argv); without an entry, the owner's `gh` login (`gh auth git-credential`) is used.
  Hooks and commit signing are off for the throwaway repo.
- The result names the pushed commit and, for github.com remotes, the expected `https://<owner>.github.io/<repo>/`
  URL. Turning Pages on for the `gh-pages` branch in the repo settings is a one-time manual step.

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

## Google Sheets / Docs / Drive — "Connect Google"

> **Not verified against live Google.** The flow follows Google's documented OAuth 2.0 installed-app flow
> (loopback redirect + PKCE) and is unit-tested against a fake token endpoint only.

Owner-only (Integrations → Web tools → **Connect Google**, `GET/POST /api/oauth/google`):

1. Create an OAuth client of type **Desktop app** in Google Cloud Console (APIs & Services → Credentials) and enable
   the APIs you want. Paste its client id and secret (`action: client`; stored in the secret store as
   `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`, never shown again).
2. Pick the APIs (Sheets, Docs, Drive), read-only or read/write, and the projects; **Connect Google**
   (`action: start`) returns Google's consent URL, which the console shows as a link that opens in a **new tab of
   your own browser** — nothing is automated. Scopes: `spreadsheets(.readonly)`, `documents(.readonly)`,
   `drive.readonly` or `drive.file` (write = only files Foundry creates/opens). `access_type=offline`,
   `prompt=consent`, PKCE `S256`.
3. Google redirects to Foundry's own `http://127.0.0.1:<port>/oauth/google/callback` (the console must be opened on
   127.0.0.1 / localhost / [::1]; other hosts are refused). That route needs no console key; it accepts only a
   `state` this process issued in the last 10 minutes, once, and the code is exchanged together with the PKCE
   verifier only this process knows. Tokens are exchanged through the pinned opener (public addresses only, no
   redirects followed).
4. The Vault gets a **system-managed** entry `google_oauth` (agents can't use it) whose secret is the token bundle
   (access + refresh token, expiry, granted scopes), and one agent-facing entry per granted API —
   `google_sheets` (`https://sheets.googleapis.com`), `google_docs` (`https://docs.googleapis.com`),
   `google_drive` (`https://www.googleapis.com`, paths `/drive/v3/...`) — read or act to match, approval
   "first use" per project, scoped to the chosen projects. Only scopes Google actually granted become entries.
5. Agents use `call_api` as usual (e.g. `GET /v4/spreadsheets/<id>/values/A1:D20` on `google_sheets`). When the
   access token is within 60 s of expiry, `vault_use` refreshes it at the token endpoint first (a rotated refresh
   token is kept). Approvals, read-only rules, redaction and audit are the normal Vault ones.
6. **Disconnect** revokes the refresh token at Google (best effort; if that fails you're told to remove access at
   myaccount.google.com/permissions), deletes the stored token and removes every Google entry. Reconnecting with
   other APIs replaces the entries.

You can still store a token you got yourself in a normal Vault entry instead.

## Not built yet

OAuth connect buttons for other platforms (Notion, Slack-as-a-tool); editing per-person tool caps in the console
(config-only); OCR for scanned PDFs and reading office files. Connect Google has not been tried against live Google
yet. Search results are only as good as the provider you choose.
