# Agent tools

What Foundry agents can do beyond chat, tasks and files. Every tool is an *action* with a permission level
(Settings → Approvals policy) and every use is in the audit log. Results the agent sees are labelled untrusted data.

| Action | Default | What it does | Setup |
|---|---|---|---|
| `web_search` | 🟢 | Top results (title, link, snippet). Agents must cite links they use. | Integrations → Web tools: Brave (`BRAVE_API_KEY`), Tavily (`TAVILY_API_KEY`) or your own SearXNG URL |
| `fetch_url` | 🟢 | Reads a public web page as plain text (≤ 20k chars). | On by default; private, loopback and link-local addresses are always refused, including after redirects. Extra blocked sites in Integrations |
| `call_api` | 🟡 | Calls a platform's API with a Vault credential: `{entry, method, path, body}`. GET results go back to the agent inside its turn. | Vault → an API key/token entry with an **API base URL** (https only) and how the key is sent (Bearer, a header, or a query parameter). Paths are relative to that base URL |
| `deploy` | 🔴 | Deploys a folder of the project repo to Vercel or Netlify. | The platform's CLI installed (`npm i -g vercel` / `npm i -g netlify-cli`) and a Vault token for it |
| `browser_*` | 🟢/🟡/🔴 | Isolated browser per integration — see [BROWSER.md](BROWSER.md). | `browser.integrations` in config.yaml; you log in yourself once |

## Credentials never reach the model

`call_api` and `deploy` get their secret only through the Vault (`Runtime.vault_use`): the entry must be scoped to
the project (and agent, if limited), "read-only" entries refuse non-GET calls, and the entry's approval rule applies
(first use per project, or every use). The secret is put in the request's auth header/query only; any echo of it in a
response is replaced with `[secret]` before the agent sees it, and the audit log records the use without the value.

## Google Sheets / Docs

No dedicated connector yet: store a Google access token (or one minted for a service account) in the Vault with base
URL `https://sheets.googleapis.com` or `https://docs.googleapis.com` and Bearer auth, then agents use `call_api`
(e.g. `GET /v4/spreadsheets/<id>/values/A1:D20`). Tokens expire; an OAuth "Connect Google" button is not built yet.

## Not built yet

OAuth connect buttons (Google, Notion, Slack-as-a-tool), GitHub Pages deploys, file/PDF reading of fetched binaries,
and per-tool spend caps. Search results are only as good as the provider you choose.
