"""Freelancer.com through its official REST API (personal use; every outward write approved by the founder).

  * search active projects and place bids (bids are sent only from an approved proposal, see server.py);
  * sync: read the founder's own bids, the projects' status and the project message threads for leads that are
    out (`sent` / `conversation`) — awarded bids become an `award` approval ("You won X — start the project?"),
    rejected bids / closed projects close the lead as `lost`, new client messages land in the lead's thread and
    auto-draft a reply (an Inbox approval, `client_reply`);
  * post an approved reply to the project thread (server.py, exactly once with an execution record).

Every read uses the Vault entry with READ access (`write=False`), so it never spends a grant given for a bid or a
message. Endpoints and parameters follow the official API/SDK (freelancer-sdk-python): `projects[]`, `bidders[]`,
`threads[]`, `contexts[]` + `context_type=project`; a reply is form-encoded `message=` on
`POST /messages/0.1/threads/<id>/messages/`.
"""
from __future__ import annotations

import asyncio
import json
import time
import urllib.parse
import urllib.request

FL_API = "https://www.freelancer.com/api"
urlopen = urllib.request.urlopen          # looked up at call time: tests swap in a fake opener (no network)

SYNC_MAX_REQUESTS = 20                    # per sync, all endpoints together
SYNC_MIN_GAP = 15 * 60                    # a lead is re-synced at most every 15 minutes
SYNC_BATCH = 20                           # leads per sync (ids are batched into one request per endpoint)
THREAD_KEEP = 100                         # messages kept per lead
SEEN_KEEP = 500                           # message ids remembered for dedupe
SYNCABLE = ("sent", "conversation")
AWARDED = ("awarded", "pending")          # pending = awarded, waiting for the freelancer to accept
LOST_BID = {"rejected": "the client rejected the bid", "revoked": "the award was revoked",
            "canceled": "the award was cancelled", "cancelled": "the award was cancelled"}


def _ua() -> str:
    from ..opportunities import UA
    return UA


def _get(token: str, path: str, params: list[tuple[str, str]] | dict | None = None, opener=None,
         timeout: float = 30) -> dict:
    q = urllib.parse.urlencode(params or {}, doseq=True)
    req = urllib.request.Request(f"{FL_API}{path}{'?' + q if q else ''}",
                                 headers={"freelancer-oauth-v1": token, "User-Agent": _ua(),
                                          "Accept": "application/json"})
    return json.loads((opener or urlopen)(req, timeout=timeout).read(4_000_000))


# -- search / bid (moved from opportunities.py; re-exported there) -----------------------------------------
def freelancer_search(token: str, keywords: list[str], limit: int = 30, opener=None) -> list[dict]:
    from ..opportunities import clean, oid, safe_url
    data = _get(token, "/projects/0.1/projects/active/", {
        "query": " ".join(keywords[:5]), "limit": limit, "full_description": "true", "job_details": "true",
        "compact": "true"}, opener=opener)
    rows = []
    for p in (data.get("result") or {}).get("projects", []):
        b = p.get("budget") or {}
        cur = (p.get("currency") or {}).get("code", "")
        rows.append({"platform": "freelancer", "ext": str(p.get("id")), "id": oid("freelancer", str(p.get("id"))),
                     "title": clean(p.get("title", ""), 200), "client": "",
                     "url": safe_url(f"https://www.freelancer.com/projects/{p.get('seo_url', p.get('id'))}"),
                     "description": clean(p.get("description") or p.get("preview_description") or ""),
                     "tags": [j.get("name", "") for j in p.get("jobs") or []],
                     "budget": f"{b.get('minimum', '')}–{b.get('maximum', '')} {cur}".strip("– "),
                     "posted": str(p.get("time_submitted", "")), "type": p.get("type", "")})
    return rows


def freelancer_bid(token: str, project_id: str, bidder_id: int, amount: float, days: int, text: str,
                   opener=None) -> dict:
    body = json.dumps({"project_id": int(project_id), "bidder_id": int(bidder_id), "amount": float(amount),
                       "period": int(days), "milestone_percentage": 100, "description": text[:1500]}).encode()
    req = urllib.request.Request(f"{FL_API}/projects/0.1/bids/", data=body, method="POST",
                                 headers={"freelancer-oauth-v1": token, "Content-Type": "application/json",
                                          "User-Agent": _ua()})
    return json.loads((opener or urlopen)(req, timeout=30).read())


def freelancer_self_id(token: str, opener=None) -> int:
    return int(_get(token, "/users/0.1/self/", opener=opener, timeout=20)["result"]["id"])


# -- conversations / awards (reads) --------------------------------------------------------------------------
def freelancer_bids(token: str, bidder_id: int, project_ids: list[str], opener=None) -> dict[str, dict]:
    """The founder's own bids on these projects, by project id."""
    params = [("bidders[]", str(bidder_id))] + [("projects[]", str(p)) for p in project_ids] + [
        ("limit", str(max(10, len(project_ids) * 2)))]
    out: dict[str, dict] = {}
    for b in (_get(token, "/projects/0.1/bids/", params, opener=opener).get("result") or {}).get("bids") or []:
        if str(b.get("bidder_id", bidder_id)) == str(bidder_id):
            out[str(b.get("project_id"))] = b
    return out


def freelancer_projects(token: str, project_ids: list[str], opener=None) -> dict[str, dict]:
    params = [("projects[]", str(p)) for p in project_ids] + [("limit", str(len(project_ids)))]
    res = _get(token, "/projects/0.1/projects/", params, opener=opener).get("result") or {}
    projects = res.get("projects") or []
    if isinstance(projects, dict):                      # some endpoints key results by id
        projects = list(projects.values())
    return {str(p.get("id")): p for p in projects if isinstance(p, dict)}


def freelancer_threads(token: str, project_ids: list[str], opener=None) -> dict[str, list[str]]:
    """Message thread ids per project (threads whose context is the project)."""
    params = [("contexts[]", str(p)) for p in project_ids] + [("context_type", "project"),
                                                              ("limit", str(max(10, len(project_ids) * 3)))]
    out: dict[str, list[str]] = {}
    for t in (_get(token, "/messages/0.1/threads/", params, opener=opener).get("result") or {}).get("threads") or []:
        ctx = t.get("context") or {}
        if ctx.get("type", "project") == "project" and str(ctx.get("id")) in project_ids:
            out.setdefault(str(ctx.get("id")), []).append(str(t.get("id")))
    return out


def freelancer_messages(token: str, thread_ids: list[str], opener=None) -> list[dict]:
    params = [("threads[]", str(t)) for t in thread_ids] + [("limit", "100")]
    msgs = (_get(token, "/messages/0.1/messages/", params, opener=opener).get("result") or {}).get("messages") or []
    return sorted((m for m in msgs if isinstance(m, dict)), key=lambda m: (m.get("time_created") or 0, m.get("id") or 0))


def freelancer_post_message(token: str, thread_id: str, text: str, opener=None) -> dict:
    """The one write of the sync family: post an approved reply to a project thread (form-encoded, as the SDK)."""
    body = urllib.parse.urlencode({"message": text[:4000]}).encode()
    req = urllib.request.Request(f"{FL_API}/messages/0.1/threads/{int(thread_id)}/messages/", data=body,
                                 method="POST",
                                 headers={"freelancer-oauth-v1": token, "User-Agent": _ua(),
                                          "Content-Type": "application/x-www-form-urlencoded"})
    return json.loads((opener or urlopen)(req, timeout=30).read())


def bid_outcome(bid: dict | None, project: dict | None) -> tuple[str, str]:
    """('award' | 'lost' | '', reason) for one lead from its bid and project."""
    bid, project = bid or {}, project or {}
    award = str(bid.get("award_status") or "").lower()
    if award in AWARDED:
        return "award", "awarded — accept it on Freelancer.com" if award == "pending" else "awarded"
    if award in LOST_BID:
        return "lost", LOST_BID[award]
    if bid.get("retracted"):
        return "lost", "the bid was retracted"
    status = str(project.get("status") or "").lower()
    sub = str(project.get("sub_status") or "").lower()
    front = str(project.get("frontend_project_status") or "").lower()
    if front in ("work_in_progress", "complete") or "awarded" in sub:
        return "lost", "the project was awarded to someone else"
    if status in ("closed", "frozen", "cancelled", "canceled", "deleted", "rejected") or front == "closed":
        return "lost", f"the project is {(sub or status).replace('_', ' ')}"
    return "", ""


# -- the sync ----------------------------------------------------------------------------------------------
class _Budget:
    def __init__(self, n: int):
        self.left = n

    def take(self) -> bool:
        if self.left <= 0:
            return False
        self.left -= 1
        return True


async def sync(rt, store, profile, manual: bool = False, opener=None, now: float | None = None) -> dict:
    """Read bids, project status and messages for Freelancer.com leads that are out. Read-only on the platform.
    Scheduled runs only with the `freelancer_auto` opt-in (ToS §33); "Sync now" may run any time."""
    from ..opportunities import OppError, _vault_read, hunter_of
    from ..vault import NeedsApproval
    out = {"checked": 0, "awards": 0, "lost": 0, "messages": 0, "drafts": 0, "requests": 0, "errors": {}}
    if not profile.freelancer_entry:
        out["skipped"] = "no Freelancer.com token in Opportunities setup"
        return out
    if not manual and not profile.freelancer_auto:
        out["skipped"] = "scheduled sync needs the freelancer_auto opt-in"
        return out
    if hunter_of(rt, profile) is None:
        out["errors"]["hunter"] = "no hunter"
        return out
    now = time.time() if now is None else now
    leads = [o for o in store.all() if o.get("platform") == "freelancer" and o["status"] in SYNCABLE
             and str(o.get("ext") or "").isdigit() and now - float(o.get("fl_synced_at") or 0) >= SYNC_MIN_GAP]
    leads.sort(key=lambda o: float(o.get("fl_synced_at") or 0))      # the stalest first
    leads = leads[:SYNC_BATCH]
    if not leads:
        return out
    try:
        token = _vault_read(rt, profile, purpose="sync Freelancer.com bids and messages")
    except NeedsApproval as e:
        out["errors"]["vault"] = f"needs your approval ({getattr(e, 'ask_id', '') or 'see the Inbox'})"
        return out
    except Exception as e:  # noqa: BLE001
        out["errors"]["vault"] = str(e)[:200]
        return out
    budget = _Budget(SYNC_MAX_REQUESTS)

    def call(fn, *a):
        if not budget.take():
            raise _OutOfBudget()
        out["requests"] += 1
        return fn(token, *a, opener=opener)

    ids = [str(o["ext"]) for o in leads]
    bids, projects, threads, msgs, me = {}, {}, {}, [], None
    try:
        me = await asyncio.to_thread(call, freelancer_self_id)
        bids = await asyncio.to_thread(call, freelancer_bids, me, ids)
        projects = await asyncio.to_thread(call, freelancer_projects, ids)
        threads = await asyncio.to_thread(call, freelancer_threads, ids)
        tids = [t for p in ids for t in threads.get(p, [])]
        for i in range(0, len(tids), 20):
            msgs += await asyncio.to_thread(call, freelancer_messages, tids[i:i + 20])
    except _OutOfBudget:
        out["errors"]["rate"] = f"stopped at {SYNC_MAX_REQUESTS} requests; the rest syncs next time"
    except Exception as e:  # noqa: BLE001 — nothing is written for a sync that couldn't read
        out["errors"]["api"] = f"{type(e).__name__}: {str(e)[:160]}"
        if me is None or not bids and not projects:
            return out
    by_thread: dict[str, list[dict]] = {}
    for m in msgs:
        by_thread.setdefault(str(m.get("thread_id")), []).append(m)

    for o in leads:
        pid = str(o["ext"])
        try:
            await _sync_lead(rt, store, profile, o, me, bids.get(pid), projects.get(pid),
                             [m for t in threads.get(pid, []) for m in by_thread.get(t, [])],
                             (threads.get(pid) or [""])[0], out, now)
        except OppError as e:
            out["errors"][o["id"]] = str(e)[:160]
        out["checked"] += 1
    rt._audit("system", hunter_of(rt, profile).id, "freelancer sync", "",
              {k: out[k] for k in ("checked", "awards", "lost", "messages", "drafts", "requests")})
    return out


class _OutOfBudget(Exception):
    pass


async def _sync_lead(rt, store, profile, o: dict, me, bid, project, msgs: list[dict], thread_id: str,
                     out: dict, now: float) -> None:
    from ..opportunities import REPLYABLE, OppError, _ask_pending, draft_reply
    oid_ = o["id"]
    # 1) messages: append new ones (dedupe by id, keep the last THREAD_KEEP)
    seen = set(str(x) for x in o.get("fl_seen") or [])
    thread = list(o.get("thread") or [])
    seen |= {str(m["id"]) for m in thread if m.get("id")}
    new_client: list[str] = []
    for m in msgs:
        mid = str(m.get("id") or "")
        if not mid or mid in seen:
            continue
        seen.add(mid)
        mine = me is not None and str(m.get("from_user")) == str(me)
        text = str(m.get("message") or "").strip()[:4000]
        if not text:
            continue
        thread.append({"id": mid, "from": "you" if mine else "client", "text": text,
                       "at": int(m.get("time_created") or now)})
        if not mine:
            new_client.append(text)
    thread = thread[-THREAD_KEEP:]
    fields = {"fl_synced_at": int(now), "fl_seen": sorted(seen, key=lambda s: (len(s), s))[-SEEN_KEEP:],
              "thread": thread}
    if thread_id:
        fields["fl_thread"] = thread_id
    note = f"{len(new_client)} new client message(s) on Freelancer.com" if new_client else ""
    if new_client and o["status"] == "sent":
        fields["status"] = "conversation"
    store.update(oid_, note=note, when=lambda x: None if x["status"] in SYNCABLE else "moved on", **fields)
    out["messages"] += len(new_client)

    # 2) award / lost
    kind, why = bid_outcome(bid, project)
    if kind == "award":
        cur = store.get(oid_)
        if not cur.get("award_ask"):
            ask = rt.asks.create(requester=_hunter_id(rt, profile), level="red", kind="award", default="wait",
                                 summary=f"You won {o['title'][:90]} — start the project?",
                                 details=f"Freelancer.com: {why}.\nLead: {o.get('url', '')}\n\n"
                                         "Approving drafts a project brief and team from the job and the "
                                         "conversation and files the usual project start request.",
                                 payload={"opp": oid_})
            store.update(oid_, note=f"awarded on Freelancer.com ({ask.id})", awarded=why, award_ask=ask.id)
            out["awards"] += 1
        return
    if kind == "lost":
        cur = store.get(oid_)
        for key in ("reply_ask", "award_ask"):
            _retire(rt, cur.get(key) or "", f"lead lost: {why}")
        try:
            store.update(oid_, note=f"lost — {why}", status="lost", lost_reason=why,
                         when=lambda x: None if x["status"] in SYNCABLE else "moved on")
            out["lost"] += 1
        except OppError:
            pass
        return

    # 3) a new client message, still waiting for our answer → draft a reply (cap + lead lock respected)
    cur = store.get(oid_)
    if not new_client or not thread or thread[-1]["from"] != "client" or cur["status"] not in REPLYABLE:
        return
    if cur.get("reply_ask") and _ask_pending(rt, cur["reply_ask"]):
        return                                           # the founder hasn't decided the previous draft yet
    if store.replies_drafted_today() >= profile.daily_proposals:
        out["errors"].setdefault("cap", f"daily draft limit ({profile.daily_proposals}) reached — reply "
                                        "drafts wait for tomorrow or a manual draft")
        return
    try:
        await draft_reply(rt, store, profile, oid_, "\n\n".join(new_client), append=False)
        store.note_reply_draft()
        out["drafts"] += 1
    except OppError as e:
        out["errors"][oid_] = str(e)[:160]
    except Exception as e:  # noqa: BLE001 — a failed draft never stops the sync; the founder can draft by hand
        out["errors"][oid_] = f"reply draft failed: {type(e).__name__}"


def _hunter_id(rt, profile) -> str:
    from ..opportunities import need_hunter
    return need_hunter(rt, profile).id


def _retire(rt, ask_id: str, note: str) -> None:
    """Reject a still-pending approval for a lead that closed; never one with a send attempt on record."""
    if not ask_id:
        return
    try:
        with rt.asks.decision_guard(ask_id):
            a = rt.asks.get(ask_id)
            if a.status == "pending" and not a.execution:
                rt.asks.decide(a.id, "rejected", by="foundry", note=note)
    except Exception:  # noqa: BLE001 — archived / unknown / busy: nothing to retire
        pass
