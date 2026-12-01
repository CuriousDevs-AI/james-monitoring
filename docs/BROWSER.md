# The isolated browser

Agents can act on websites you authorize, in a browser that is **not yours**: each integration gets its own
browser process and its own persistent profile under the workspace's private runtime folder. Your own Chrome,
its profile, cookies and extensions are never opened, read or used.

Code: [`james_monitoring/tools/browser.py`](../james_monitoring/tools/browser.py). Tests:
[`tests/test_browser.py`](../tests/test_browser.py).

## Hard rules (enforced in code)

- **Isolated profile per integration** at `.jm/browser/<integration>/profile` (`.jm/` is never committed).
  Playwright's bundled Chromium ("Chrome for Testing") is used. There is no setting for a browser channel,
  executable, profile path or launch arguments, so `channel="chrome"` or your Chrome profile cannot be configured.
- **One browser process per integration.** Steps on it run one at a time; one agent holds it at a time (a lease
  that ends `lease_minutes` after its last step). A file lock stops a second process opening the same profile.
- **You log in by hand.** `jm browser login` opens a visible window; you type your password there. Agents are
  refused when they try to type into password, one-time-code or card fields (`needs_owner`, nothing typed).
- **Domain allowlist.** `browser_open` outside the integration's domains is refused; any main-frame navigation
  outside them is blocked by the browser; after every step the page URL is checked again and the page is blanked
  if it left the list. https only (plain http only for `localhost`/`127.0.0.1` test pages).
- **No CAPTCHA solving, no bot-detection evasion, no stealth plugins or patched automation flags, no fake human
  typing delays.** A CAPTCHA/human check or a login wall stops the step with `needs_owner`: the task is moved to
  *blocked* on you with the reason and the fix (`jm browser login …`), and you are told. (When M2 adds the
  `waiting` state, this becomes waiting.)
- **Everything is audited.** Every step is written to the audit log (`via=browser`): integration, URL without
  query or fragment, action, target, result, screenshot path. Typed values are logged (first 80 chars) only for
  ordinary fields; sensitive fields are never typed, so never logged. Cookies are never read. A screenshot of
  every step goes to `.jm/browser/<integration>/shots/` (private, last 300 kept).
- Page content is handed to the model as **untrusted website data**, never as instructions.

Sites' own terms still apply. Some (Handshake, LinkedIn, …) restrict automation: evaluate each site before you
add it. Nothing here is site-specific.

## Setup

```bash
pip install 'james-monitoring[browser]'
```

```bash
playwright install chromium
```

```yaml
# config.yaml
browser:
  headless: true          # agent sessions; set false to watch them (per integration too)
  timeout_seconds: 20
  lease_minutes: 10
  integrations:
    handshake:
      domains: ["*.joinhandshake.com"]   # example.com = that host only; *.example.com = it and its subdomains
      start_url: https://app.joinhandshake.com/
      agents: [sofia]                    # optional; empty = every agent except the personal assistant
      read_chars: 8000                   # bound of one browser_read snapshot
```

Then log in once, by hand:

```bash
jm browser login handshake https://app.joinhandshake.com/login
```

A window opens on that integration's profile. Log in (single sign-on may leave the allowlist; only the first page
must be inside it), then close the window. The session stays in the profile. `jm browser list` shows integrations.
Run `jm browser login` while `jm run` is stopped or the integration is idle; otherwise use the API below.

## Agent actions and permission levels

| Action | Default | What it does |
|---|---|---|
| `browser_open` `{integration, url}` | 🟢 green | Open an allowed page (default: `start_url`) |
| `browser_read` `{integration}` | 🟢 green | Accessibility snapshot of the page, bounded by `read_chars` |
| `browser_click` `{integration, target, consequential}` | 🟡 yellow | Click; `consequential: true` makes it 🔴. A target that is a submit button, is inside a form, or links to another origin is never clicked without approval, whatever the flag says: the step stops and becomes a 🔴 approval for that page |
| `browser_type` `{integration, target, value}` | 🟡 yellow | Fill a field (never password/code/card fields) |
| `browser_submit` `{integration, target}` | 🔴 red | Submit the form the target belongs to |

Levels are normal permissions: change them per company, person, project or person-on-project like any other
action. Green `browser_open`/`browser_read` run inside the agent's turn and their result is fed back before it
answers (up to 4 rounds). Targets are `role=<role>[name="<accessible name>"]` from the snapshot, or a CSS
selector; exactly one element must match.

🔴 steps go through the normal approval and execution record ([EXECUTION.md](EXECUTION.md)): the card shows the
step and the page it was asked on. On approval the runtime checks the browser is still on that page; if it is
not, the request stays pending (reject it; the agent can ask again). It runs once; a second approval is refused.

## Controls

| | |
|---|---|
| `GET /api/browser` (admin) | Integrations, whether a profile exists, the open session (holder, steps, URL) |
| `POST /api/browser/login` `{integration, url}` (owner) | Open the headed login window (closes any agent session on it) |
| `POST /api/browser/stop` `{integration}` (admin) | Close that browser (empty: all). In-flight steps fail; nothing is retried |
| `POST /api/browser/pause` `{integration, pause}` (admin) | No agent may use it until resumed; an open session closes |
| `GET /api/browser/sessions` (admin) | Open sessions: who holds which integration, project, current URL (no query), steps, last step, last screenshot file and time |
| `GET /api/browser/shot?integration=<name>&n=latest\|<file>` (admin) | One screenshot as `image/png` (`no-store`). Only plain `*.png` names from that integration's own `shots/` dir; `latest` is the newest by time. Paths, `..`, symlinks and unknown integrations are refused (400/404) |

The browser is a grantable tool (`browser` in a person's `tools`, see [TOOLS.md](TOOLS.md)): without the grant the
browser actions aren't in the agent's prompt and are refused.

### Live view

In a project's **Live** tab, the founder and admins see a **Browser** card under each agent holding a browser
session: the latest screenshot (re-fetched every 5 s while the card is on screen and the tab is visible), the page
URL, the last step and when it was taken, and **Pause** / **Stop**. Screenshots are fetched with the console key
into a blob URL; they are never served without it (no `<img src>` to the API, no key in a URL). Members and
viewers get no browser data in `/api/project/live`.

Pausing an agent, the whole company or a project also closes the browser sessions they hold, and paused agents'
browser steps are refused (an approved step stays pending while paused). The owner's login window is never
closed by a pause. Console shutdown closes every browser.

## Still open

- The live view is screenshots after each step (not a video stream); use `headless: false` to watch in real time.
- Idle sessions stay open until stopped, paused or the console exits.
- A page changing between approval preflight and the click is not atomic; the execution record's
  `uncertain`/reconcile flow covers the rest.
- No per-site evaluation has been done; Handshake is not configured or tested.
