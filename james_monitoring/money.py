"""Money: what a freelancer/founder needs to get paid — time, invoices and an earnings ledger.

Rules:
  * Financial data lives in the private runtime folder (.jm/money.json, mode 0600), never in git.
  * Amounts are Decimal, stored as strings with two decimals; invoice totals are always computed, never stored.
  * Foundry never emails a client or charges anyone: marking an invoice `sent` or `paid` is the founder's record of
    what they did. A paid invoice adds exactly one payout to the ledger.
  * Agent time is read from the tasks' measured run time (`spent_sec`) per project — shown separately, and billed only
    when the founder includes it in an invoice.
  * Time lines carry their minutes, so the billed amount is minutes x rate / 60 exactly, rounded to cents once.
  * One invoice, one currency: a line that knows its currency (the agreed price of a won lead) must match it.
  * Sent invoices never go back to draft (the number is what the client saw) — void and reissue instead.
    "Undo paid" (paid → sent) removes exactly the payout that marking it paid added.
  * Archive note: financial records are never deleted automatically. money.json keeps every row; the console
    shows the latest rows (totals always count all of them). To archive, copy .jm/money.json somewhere safe —
    trimming it by hand would change all-time earnings.
"""
from __future__ import annotations

import html
import json
import re
import threading
import time
import uuid
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

from .fileio import atomic_write, path_lock

CENT = Decimal("0.01")
Q4 = Decimal("0.0001")
INVOICE_STATUSES = ("draft", "sent", "paid", "void")
# which status may follow which. sent → draft is not allowed (void and reissue); paid → sent is "undo paid";
# void is final.
TRANSITIONS = {"draft": {"sent", "paid", "void"}, "sent": {"paid", "void"}, "paid": {"sent"}, "void": set()}
LEDGER_KINDS = ("payout", "fee", "refund")
MAX_ITEMS = 100


class MoneyError(ValueError):
    pass


# -- validation ------------------------------------------------------------------------------
def money(v, what: str = "Amount", places: Decimal = CENT) -> Decimal:
    """A non-negative amount, rounded half-up to cents (or `places`)."""
    try:
        d = Decimal(str(v if v not in (None, "") else "0").strip())
    except (InvalidOperation, ValueError):
        raise MoneyError(f"{what} must be a number.") from None
    if not d.is_finite() or d < 0:
        raise MoneyError(f"{what} can't be negative.")
    if d > Decimal("1000000000"):
        raise MoneyError(f"{what} is too large.")
    return d.quantize(places, rounding=ROUND_HALF_UP)


def qty(v) -> Decimal:
    """Quantities keep 4 decimals (50 minutes = 0.8333 h); amounts still round to cents."""
    return money(v, "Quantity", Q4)


def pct(v) -> Decimal:
    d = money(v, "Tax %")
    if d > 100:
        raise MoneyError("Tax % is between 0 and 100.")
    return d


def currency(v) -> str:
    c = str(v or "").strip().upper()
    if not re.fullmatch(r"[A-Z]{3}", c):
        raise MoneyError("Currency is a 3-letter code like USD or EUR.")
    return c


def iso_date(v, what: str = "Date", required: bool = True) -> str:
    s = str(v or "").strip()
    if not s:
        if required:
            raise MoneyError(f"{what} is required (YYYY-MM-DD).")
        return ""
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
            return date.fromisoformat(s).isoformat()
    except ValueError:
        pass
    raise MoneyError(f"{what} must be a date like 2026-12-01.")


def https_url(v) -> str:
    s = str(v or "").strip()[:500]
    if s and not re.fullmatch(r"https://[^\s<>\"']+", s):
        raise MoneyError("The payment link must start with https://.")
    return s


def text(v, limit: int = 300) -> str:
    return str(v or "").replace("\x00", "").strip()[:limit]


def ident(v) -> str:
    s = str(v or "").strip()[:80]
    if s and not re.fullmatch(r"[A-Za-z0-9_.:-]+", s):
        raise MoneyError("That id isn't valid.")
    return s


def s2(d: Decimal) -> str:
    return str(d.quantize(CENT, rounding=ROUND_HALF_UP))


def s4(d: Decimal) -> str:
    return str(d.quantize(Q4, rounding=ROUND_HALF_UP))


def hours_of(minutes: int) -> str:
    return s4(Decimal(minutes) / 60)


def fmt_qty(q: str) -> str:
    """2.5000 → 2.50, 0.8333 → 0.8333 (two decimals unless more are needed)."""
    d = Decimal(str(q or "0"))
    return s2(d) if d == d.quantize(CENT) else format(d.normalize(), "f")


ISO_CODES = frozenset("USD EUR GBP INR CAD AUD NZD JPY CHF SEK NOK DKK PLN CZK SGD HKD AED ZAR BRL MXN".split())
_SYMBOLS = (("AU$", "AUD"), ("CA$", "CAD"), ("US$", "USD"), ("NZ$", "NZD"), ("A$", "AUD"), ("C$", "CAD"),
            ("€", "EUR"), ("£", "GBP"), ("₹", "INR"), ("¥", "JPY"))


def lead_currency(o: dict) -> str:
    """The currency of a lead's agreed price when it is unambiguous: an explicit `currency`, else an ISO code or an
    unambiguous symbol in its price/budget text. A bare "$" is ambiguous (USD, CAD, AUD…) → "" (ask the founder)."""
    c = str(o.get("currency") or "").strip().upper()
    if re.fullmatch(r"[A-Z]{3}", c):
        return c
    found: set[str] = set()
    for field in ("price", "budget"):
        t = str(o.get(field) or "")
        found |= {m for m in re.findall(r"(?<![A-Za-z])([A-Za-z]{3})(?![A-Za-z])", t) if m.upper() == m
                  and m in ISO_CODES}
        for sym, code in _SYMBOLS:
            if sym in t:
                found.add(code)
                t = t.replace(sym, " ")
        if "$" in t:                                  # a bare "$" could be any dollar
            found.add("$")
    return found.pop() if len(found) == 1 and "$" not in found else ""


# -- totals ----------------------------------------------------------------------------------
def clean_items(items) -> list[dict]:
    if not isinstance(items, list):
        raise MoneyError("Line items must be a list.")
    if len(items) > MAX_ITEMS:
        raise MoneyError(f"At most {MAX_ITEMS} line items.")
    out = []
    for it in items:
        if not isinstance(it, dict):
            raise MoneyError("Each line item needs a description, quantity and unit price.")
        desc = text(it.get("description"), 500)
        if not desc:
            raise MoneyError("Each line item needs a description.")
        row = {"description": desc, "qty": s4(qty(it.get("qty", 1))),
               "unit_price": s2(money(it.get("unit_price"), "Unit price"))}
        mins = it.get("minutes")
        if mins not in (None, "", 0):             # a time line: kept only while its qty still matches the minutes
            try:
                mins = int(mins)
            except (TypeError, ValueError):
                raise MoneyError("Minutes must be a whole number.") from None
            if 0 < mins <= 1_000_000 and hours_of(mins) == row["qty"]:
                row["minutes"] = mins
        if it.get("currency"):
            row["currency"] = currency(it["currency"])
        out.append(row)
    return out


def check_currency(inv: dict) -> None:
    """One invoice, one currency."""
    other = sorted({i["currency"] for i in inv.get("items") or [] if i.get("currency")} - {inv["currency"]})
    if other:
        raise MoneyError(f"This invoice is in {inv['currency']} but a line is in {', '.join(other)} — one invoice "
                         f"has one currency. Set the invoice currency to {other[0]}, or remove that line.")


def item_amount(i: dict) -> Decimal:
    """A line's amount in cents: minutes × rate / 60 for time lines (exact), else qty × unit price."""
    if i.get("minutes"):
        raw = Decimal(int(i["minutes"])) * Decimal(i["unit_price"]) / 60
    else:
        raw = Decimal(i["qty"]) * Decimal(i["unit_price"])
    return raw.quantize(CENT, rounding=ROUND_HALF_UP)


def totals(inv: dict) -> dict:
    """Subtotal = Σ round(line amount); tax = round(subtotal × tax%); all half-up to cents."""
    sub = sum((item_amount(i) for i in inv.get("items") or []), Decimal("0"))
    tax = (sub * Decimal(str(inv.get("tax_pct") or "0")) / 100).quantize(CENT, rounding=ROUND_HALF_UP)
    return {"subtotal": s2(sub), "tax": s2(tax), "total": s2(sub + tax)}


def line_amount(i: dict) -> str:
    return s2(item_amount(i))


# -- agent time ------------------------------------------------------------------------------
def agent_time(tasks) -> dict[str, dict]:
    """Measured agent run time per project from the tasks (read-only)."""
    out: dict[str, dict] = {}
    for t in tasks:
        pid = getattr(t, "project", "")
        if not pid:
            continue
        sec = int(t.doc.meta.get("spent_sec") or 0)
        row = out.setdefault(pid, {"seconds": 0, "tasks": 0, "done": 0, "estimate_min": 0})
        row["seconds"] += max(0, sec)
        row["tasks"] += 1
        row["done"] += 1 if t.status == "done" else 0
        row["estimate_min"] += int(t.doc.meta.get("estimate_min") or 0)
    return out


# -- store -----------------------------------------------------------------------------------
def _empty() -> dict:
    return {"time": [], "invoices": [], "ledger": [], "seq": {}}


class MoneyStore:
    def __init__(self, root: Path):
        self.path = Path(root) / ".jm" / "money.json"
        self._lock = threading.RLock()

    def _read(self) -> dict:
        try:
            d = json.loads(self.path.read_text())
        except FileNotFoundError:
            return _empty()
        if not isinstance(d, dict):
            return _empty()
        for k, v in _empty().items():
            d.setdefault(k, v)
        return d

    def _write(self, d: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(self.path, json.dumps(d, ensure_ascii=False, indent=1), mode=0o600)

    def _txn(self):
        return _Txn(self)

    def data(self) -> dict:
        return self._read()

    # time ----------------------------------------------------------------------------------
    def time_add(self, *, project: str, minutes, day: str, note: str = "", billable: bool = True,
                 rate=None) -> dict:
        try:
            mins = int(minutes)
        except (TypeError, ValueError):
            raise MoneyError("Minutes must be a whole number.") from None
        if not 0 < mins <= 24 * 60:
            raise MoneyError("Log between 1 minute and 24 hours per entry.")
        e = {"id": "T-" + uuid.uuid4().hex[:8], "project": ident(project), "source": "human", "minutes": mins,
             "date": iso_date(day), "note": text(note), "billable": bool(billable),
             "rate": s2(money(rate, "Rate")) if rate not in (None, "") else "", "invoice": "",
             "created": int(time.time())}
        with self._txn() as d:
            d["time"].append(e)
        return e

    def time_update(self, tid: str, **fields) -> dict:
        with self._txn() as d:
            e = _find(d["time"], tid, "time entry")
            if "billable" in fields:
                e["billable"] = bool(fields["billable"])
            if "note" in fields:
                e["note"] = text(fields["note"])
            if "rate" in fields:
                e["rate"] = s2(money(fields["rate"], "Rate")) if fields["rate"] not in (None, "") else ""
            return e

    def time_delete(self, tid: str) -> None:
        with self._txn() as d:
            e = _find(d["time"], tid, "time entry")
            if e.get("invoice"):
                raise MoneyError(f"That time is on {e['invoice']} — void the invoice first.")
            d["time"].remove(e)

    # invoices --------------------------------------------------------------------------------
    def invoice_create(self, fields: dict, time_ids: list[str] | None = None) -> dict:
        issued = iso_date(fields.get("issued") or date.today().isoformat(), "Issue date")
        due = iso_date(fields.get("due") or (date.fromisoformat(issued) + timedelta(days=14)).isoformat(), "Due date")
        if due < issued:
            raise MoneyError("The due date can't be before the issue date.")
        inv = {"project": ident(fields.get("project")), "opportunity": ident(fields.get("opportunity")),
               "bill_to": _bill_to(fields.get("bill_to")), "currency": currency(fields.get("currency") or "USD"),
               "items": clean_items(fields.get("items") or []), "tax_pct": s2(pct(fields.get("tax_pct"))),
               "notes": text(fields.get("notes"), 2000), "status": "draft", "issued": issued, "due": due,
               "paid_on": "", "payment_link": https_url(fields.get("payment_link")), "ledger_id": "",
               "created": int(time.time()), "updated": int(time.time())}
        check_currency(inv)
        with self._txn() as d:
            inv["id"] = _next_id(d, issued[:4])
            for tid in time_ids or []:
                e = _find(d["time"], tid, "time entry")
                if e.get("invoice"):
                    raise MoneyError(f"{tid} is already on {e['invoice']}.")
                e["invoice"] = inv["id"]
            inv["time_ids"] = list(time_ids or [])
            d["invoices"].append(inv)
        return inv

    def invoice_update(self, iid: str, fields: dict) -> dict:
        with self._txn() as d:
            inv = _find(d["invoices"], iid, "invoice")
            if inv["status"] != "draft":                       # sent/paid/void: the numbers are what the client saw
                allowed = {"notes", "payment_link"} | ({"due"} if inv["status"] == "sent" else set())
                if set(fields) - allowed:
                    raise MoneyError(f"{iid} is {inv['status']} — only notes and the payment link can change. "
                                     "To change the numbers, void it and reissue a new invoice.")
            if "bill_to" in fields:
                inv["bill_to"] = _bill_to(fields["bill_to"])
            if "currency" in fields:
                inv["currency"] = currency(fields["currency"])
            if "items" in fields:
                inv["items"] = clean_items(fields["items"])
            if "tax_pct" in fields:
                inv["tax_pct"] = s2(pct(fields["tax_pct"]))
            if "notes" in fields:
                inv["notes"] = text(fields["notes"], 2000)
            if "payment_link" in fields:
                inv["payment_link"] = https_url(fields["payment_link"])
            if "issued" in fields:
                inv["issued"] = iso_date(fields["issued"], "Issue date")
            if "due" in fields:
                inv["due"] = iso_date(fields["due"], "Due date")
            if "project" in fields:
                inv["project"] = ident(fields["project"])
            if "opportunity" in fields:
                inv["opportunity"] = ident(fields["opportunity"])
            if inv["due"] < inv["issued"]:
                raise MoneyError("The due date can't be before the issue date.")
            check_currency(inv)
            inv["updated"] = int(time.time())
            return inv

    def invoice_reissue(self, iid: str, issued: str) -> tuple[dict, dict]:
        """Void a sent invoice and copy its lines into a new draft (a new number). Its logged time moves to the new
        draft, so it stays billed exactly once."""
        issued = iso_date(issued, "Issue date")
        with self._txn() as d:
            old = _find(d["invoices"], iid, "invoice")
            if old["status"] != "sent":
                raise MoneyError(f"{iid} is {old['status']} — only a sent invoice is voided and reissued.")
            due = max(old["due"], issued)
            new = {k: json.loads(json.dumps(old[k])) for k in
                   ("project", "opportunity", "bill_to", "currency", "items", "tax_pct", "notes", "payment_link")}
            new.update({"status": "draft", "issued": issued, "due": due, "paid_on": "", "ledger_id": "",
                        "replaces": iid, "created": int(time.time()), "updated": int(time.time()),
                        "id": _next_id(d, issued[:4])})
            new["time_ids"] = [e["id"] for e in d["time"] if e.get("invoice") == iid]
            for e in d["time"]:
                if e.get("invoice") == iid:
                    e["invoice"] = new["id"]
            old["status"], old["replaced_by"], old["updated"] = "void", new["id"], int(time.time())
            d["invoices"].append(new)
            return old, new

    def invoice_status(self, iid: str, status: str, paid_on: str = "", platform: str = "direct") -> dict:
        """draft → sent → paid (or void). Paid adds one payout to the ledger; void frees its logged time;
        paid → sent ("undo paid") removes exactly that payout. The removed ledger id is kept in `undone_ledger_id`."""
        if status not in INVOICE_STATUSES:
            raise MoneyError("Unknown invoice status.")
        with self._txn() as d:
            inv = _find(d["invoices"], iid, "invoice")
            if status == inv["status"]:
                return inv
            if status not in TRANSITIONS[inv["status"]]:
                raise MoneyError(f"{iid} is {inv['status']} — it can't become {status}.")
            if status == "paid":
                if not inv["items"]:
                    raise MoneyError("Add at least one line item before marking it paid.")
                inv["paid_on"] = iso_date(paid_on or date.today().isoformat(), "Paid on")
                if not inv.get("ledger_id") and not any(e.get("invoice") == iid for e in d["ledger"]):
                    e = {"id": "L-" + uuid.uuid4().hex[:8], "platform": platform or "direct",
                         "project": inv["project"], "opportunity": inv["opportunity"],
                         "amount": totals(inv)["total"], "currency": inv["currency"], "date": inv["paid_on"],
                         "kind": "payout", "note": f"Invoice {iid} paid", "invoice": iid, "created": int(time.time())}
                    d["ledger"].append(e)
                    inv["ledger_id"] = e["id"]
            if inv["status"] == "paid" and status == "sent":        # undo paid
                lid = inv.get("ledger_id") or ""
                linked = [e for e in d["ledger"] if lid and e.get("id") == lid and e.get("invoice") == iid]
                for e in linked:
                    d["ledger"].remove(e)
                inv["undone_ledger_id"] = linked[0]["id"] if linked else ""
                inv["ledger_id"], inv["paid_on"] = "", ""
            if status == "void":
                for e in d["time"]:
                    if e.get("invoice") == iid:
                        e["invoice"] = ""
            inv["status"] = status
            inv["updated"] = int(time.time())
            return inv

    def invoice(self, iid: str) -> dict:
        return _find(self._read()["invoices"], iid, "invoice")

    # ledger ----------------------------------------------------------------------------------
    def ledger_add(self, fields: dict, platforms) -> dict:
        e = _ledger_fields(fields, platforms)
        e.update({"id": "L-" + uuid.uuid4().hex[:8], "invoice": "", "created": int(time.time())})
        with self._txn() as d:
            d["ledger"].append(e)
        return e

    def ledger_update(self, lid: str, fields: dict, platforms) -> dict:
        with self._txn() as d:
            e = _find(d["ledger"], lid, "ledger entry")
            merged = {**e, **{k: v for k, v in fields.items() if k in _LEDGER_KEYS}}
            e.update(_ledger_fields(merged, platforms))
            return e

    def ledger_delete(self, lid: str) -> None:
        with self._txn() as d:
            e = _find(d["ledger"], lid, "ledger entry")
            if e.get("invoice"):
                raise MoneyError(f"That payout belongs to {e['invoice']}, which is paid — edit the entry instead.")
            d["ledger"].remove(e)

    # summary ---------------------------------------------------------------------------------
    def summary(self, today: date, agents: dict[str, dict]) -> dict:
        d = self._read()
        month, last30 = today.isoformat()[:7], (today - timedelta(days=30)).isoformat()
        earned: dict[str, dict] = {}
        by_platform: dict[str, dict] = {}
        for e in d["ledger"]:
            amt = Decimal(e["amount"]) * (1 if e["kind"] == "payout" else -1)
            c = earned.setdefault(e["currency"], {"month": Decimal(0), "last30": Decimal(0), "all": Decimal(0)})
            c["all"] += amt
            if e["date"][:7] == month:
                c["month"] += amt
            if last30 <= e["date"] <= today.isoformat():
                c["last30"] += amt
            p = by_platform.setdefault(e["platform"], {})
            p[e["currency"]] = p.get(e["currency"], Decimal(0)) + amt
        unpaid: dict[str, Decimal] = {}
        overdue: dict[str, Decimal] = {}
        n_unpaid = n_overdue = 0
        for inv in d["invoices"]:
            if inv["status"] != "sent":
                continue
            tot = Decimal(totals(inv)["total"])
            unpaid[inv["currency"]] = unpaid.get(inv["currency"], Decimal(0)) + tot
            n_unpaid += 1
            if inv["due"] < today.isoformat():
                overdue[inv["currency"]] = overdue.get(inv["currency"], Decimal(0)) + tot
                n_overdue += 1
        hours: dict[str, dict] = {}
        month_min = 0
        for e in d["time"]:
            h = hours.setdefault(e["project"] or "-", {"human_min": 0, "billable_min": 0, "agent_sec": 0})
            h["human_min"] += e["minutes"]
            h["billable_min"] += e["minutes"] if e["billable"] else 0
            month_min += e["minutes"] if e["date"][:7] == month else 0
        for pid, a in agents.items():
            hours.setdefault(pid, {"human_min": 0, "billable_min": 0, "agent_sec": 0})["agent_sec"] = a["seconds"]
        str_map = lambda m: {k: s2(v) for k, v in sorted(m.items())}  # noqa: E731
        return {"earned": {c: {k: s2(v) for k, v in row.items()} for c, row in sorted(earned.items())},
                "unpaid": str_map(unpaid), "overdue": str_map(overdue),
                "unpaid_count": n_unpaid, "overdue_count": n_overdue,
                "by_platform": {p: str_map(m) for p, m in sorted(by_platform.items())},
                "hours": hours, "hours_this_month_min": month_min}


_LEDGER_KEYS = ("platform", "project", "opportunity", "amount", "currency", "date", "kind", "note")


def _ledger_fields(f: dict, platforms) -> dict:
    platform = str(f.get("platform") or "direct")
    if platform != "direct" and platform not in platforms:
        raise MoneyError("Unknown platform.")
    kind = str(f.get("kind") or "payout")
    if kind not in LEDGER_KINDS:
        raise MoneyError("Kind is payout, fee or refund.")
    return {"platform": platform, "project": ident(f.get("project")), "opportunity": ident(f.get("opportunity")),
            "amount": s2(money(f.get("amount"))), "currency": currency(f.get("currency")),
            "date": iso_date(f.get("date")), "kind": kind, "note": text(f.get("note"))}


def _bill_to(b) -> dict:
    b = b if isinstance(b, dict) else {}
    email = text(b.get("email"), 200)
    if email and not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", email):
        raise MoneyError("The client email doesn't look right.")
    return {"name": text(b.get("name"), 200), "email": email, "address": text(b.get("address"), 1000)}


def _next_id(d: dict, year: str) -> str:
    n = max(int(d["seq"].get(year, 0)),
            max((int(i["id"].rsplit("-", 1)[1]) for i in d["invoices"] if i["id"].startswith(f"INV-{year}-")),
                default=0)) + 1
    d["seq"][year] = n
    return f"INV-{year}-{n:03d}"


def _find(rows: list[dict], i: str, what: str) -> dict:
    for r in rows:
        if r.get("id") == i:
            return r
    raise MoneyError(f"No {what} {i}.")


class _Txn:
    def __init__(self, store: MoneyStore):
        self.s = store

    def __enter__(self) -> dict:
        self.s._lock.acquire()
        self._pl = path_lock(self.s.path)
        self._pl.__enter__()
        self.d = self.s._read()
        return self.d

    def __exit__(self, et, ev, tb):
        try:
            if et is None:
                self.s._write(self.d)
        finally:
            self._pl.__exit__(et, ev, tb)
            self.s._lock.release()
        return False


# -- prefill ---------------------------------------------------------------------------------
def prefill_items(data: dict, tasks, project: str, *, use_time: bool = True, rate=None, include_agents: bool = False,
                  agent_rate=None, done_tasks: bool = False, fixed: tuple | None = None,
                  limit: int = MAX_ITEMS) -> tuple[list[dict], list[str], int]:
    """Line items for a project invoice, the human time entries they bill (so they aren't billed twice), and how
    many uninvoiced time entries didn't fit. Time is grouped per day and rate (one line each), carries its minutes
    (exact amount), and only the entries on lines that were actually included are returned for marking.
    `fixed` is (description, amount[, currency])."""
    rows: list[tuple[dict, list[str]]] = []
    if fixed and fixed[1] not in (None, "", 0):
        row = {"description": fixed[0], "qty": "1.0000", "unit_price": s2(money(fixed[1]))}
        if len(fixed) > 2 and fixed[2]:
            row["currency"] = currency(fixed[2])
        rows.append((row, []))
    if use_time:
        default = money(rate, "Rate") if rate not in (None, "") else Decimal(0)
        groups: dict[tuple[str, str], dict] = {}
        for e in sorted(data["time"], key=lambda x: (x["date"], x.get("created", 0))):
            if e["project"] != project or not e["billable"] or e.get("invoice"):
                continue
            r = s2(Decimal(e["rate"]) if e.get("rate") else default)
            g = groups.setdefault((e["date"], r), {"minutes": 0, "notes": [], "ids": []})
            g["minutes"] += int(e["minutes"])
            note = e["note"] or "Work"
            if note not in g["notes"]:
                g["notes"].append(note)
            g["ids"].append(e["id"])
        for (day, r), g in groups.items():
            rows.append(({"description": f"{day} — {'; '.join(g['notes'])}"[:500], "qty": hours_of(g["minutes"]),
                          "unit_price": r, "minutes": g["minutes"]}, g["ids"]))
    if include_agents:
        sec = agent_time([t for t in tasks if t.project == project]).get(project, {}).get("seconds", 0)
        if sec:
            rows.append(({"description": "AI teammates' run time (measured)", "qty": s4(Decimal(sec) / 3600),
                          "unit_price": s2(money(agent_rate, "Agent rate"))}, []))
    if done_tasks:
        for t in tasks:
            if t.project == project and t.status == "done":
                rows.append(({"description": f"Delivered: {t.title}"[:500], "qty": "1.0000", "unit_price": "0.00"},
                             []))
    kept = rows[:max(0, limit)]
    left_out = sum(len(ids) for _, ids in rows[len(kept):])
    return [r for r, _ in kept], [i for _, ids in kept for i in ids], left_out


# -- rendering -------------------------------------------------------------------------------
def to_markdown(inv: dict, company: str) -> str:
    t, c = totals(inv), inv["currency"]
    b = inv["bill_to"]
    lines = [f"# Invoice {inv['id']}", "", f"**From:** {company}  ", f"**Issued:** {inv['issued']}  ",
             f"**Due:** {inv['due']}  ", f"**Status:** {inv['status']}", "", "## Bill to", "",
             b["name"] or "-"]
    lines += [x for x in (b["email"], b["address"]) if x]
    lines += ["", "| Description | Qty | Unit price | Amount |", "|---|---:|---:|---:|"]
    for i in inv["items"]:
        desc = i["description"].replace("|", "\\|").replace("\n", " ")
        lines.append(f"| {desc} | {fmt_qty(i['qty'])} | {i['unit_price']} {c} | {line_amount(i)} {c} |")
    lines += ["", f"Subtotal: {t['subtotal']} {c}  ", f"Tax ({inv['tax_pct']}%): {t['tax']} {c}  ",
              f"**Total: {t['total']} {c}**"]
    if inv.get("payment_link"):
        lines += ["", f"Pay online: {inv['payment_link']}"]
    if inv.get("notes"):
        lines += ["", inv["notes"]]
    return "\n".join(lines) + "\n"


def to_html(inv: dict, company: str) -> str:
    e = lambda s: html.escape(str(s or ""), quote=True)  # noqa: E731
    t, c = totals(inv), e(inv["currency"])
    b = inv["bill_to"]
    rows = "".join(f"<tr><td>{e(i['description'])}</td><td class=n>{e(fmt_qty(i['qty']))}</td>"
                   f"<td class=n>{e(i['unit_price'])}</td><td class=n>{e(line_amount(i))}</td></tr>"
                   for i in inv["items"])
    pay = (f'<p class=pay>Pay online: <a href="{e(inv["payment_link"])}" rel="noopener noreferrer">'
           f'{e(inv["payment_link"])}</a></p>') if inv.get("payment_link") else ""
    notes = f'<div class=notes>{e(inv["notes"])}</div>' if inv.get("notes") else ""
    stamp = f'<span class="st st-{e(inv["status"])}">{e(inv["status"])}</span>' if inv["status"] != "sent" else ""
    return f"""<!doctype html>
<html lang=en><head><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name=viewport content="width=device-width,initial-scale=1">
<title>Invoice {e(inv['id'])}</title>
<style>
body{{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#1a1a1a;
background:#fff;margin:0}}
.page{{max-width:760px;margin:32px auto;padding:0 24px}}
header{{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1a1a1a;
padding-bottom:16px;margin-bottom:24px}}
h1{{font-size:26px;margin:0;letter-spacing:.02em}} .from{{font-weight:600;font-size:16px}}
.meta{{text-align:right;color:#444}} .meta b{{color:#1a1a1a}}
h2{{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#666;margin:0 0 4px}}
.billto{{white-space:pre-line;margin-bottom:24px}}
table{{width:100%;border-collapse:collapse}} th,td{{padding:8px 6px;border-bottom:1px solid #ddd;text-align:left;
vertical-align:top}} th{{font-size:12px;color:#666;text-transform:uppercase;letter-spacing:.05em}}
.n{{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}}
.tot{{margin-left:auto;margin-top:12px;width:280px}} .tot td{{border:0;padding:3px 6px}}
.tot .grand td{{border-top:2px solid #1a1a1a;font-weight:700;font-size:16px;padding-top:8px}}
.notes{{white-space:pre-wrap;margin-top:24px;color:#333}} .pay{{margin-top:16px}} a{{color:#1a4fb5}}
.st{{display:inline-block;margin-top:6px;padding:2px 8px;border:1px solid #999;border-radius:4px;
font-size:12px;text-transform:uppercase}} .st-paid{{border-color:#1b7f3b;color:#1b7f3b}}
.st-void{{border-color:#b42318;color:#b42318}}
@media print{{.page{{margin:0 auto}} a{{color:#1a1a1a}}}}
</style></head><body><div class=page>
<header><div><h1>Invoice</h1><div class=from>{e(company)}</div></div>
<div class=meta><div><b>{e(inv['id'])}</b></div><div>Issued {e(inv['issued'])}</div><div>Due {e(inv['due'])}</div>
{stamp}</div></header>
<h2>Bill to</h2>
<div class=billto><strong>{e(b['name'])}</strong>
{e(b['email'])}
{e(b['address'])}</div>
<table><thead><tr><th>Description</th><th class=n>Qty</th><th class=n>Unit price ({c})</th>
<th class=n>Amount ({c})</th></tr></thead><tbody>{rows}</tbody></table>
<table class=tot><tr><td>Subtotal</td><td class=n>{e(t['subtotal'])} {c}</td></tr>
<tr><td>Tax ({e(inv['tax_pct'])}%)</td><td class=n>{e(t['tax'])} {c}</td></tr>
<tr class=grand><td>Total</td><td class=n>{e(t['total'])} {c}</td></tr></table>
{pay}{notes}
</div></body></html>"""
