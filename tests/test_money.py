"""Money: time, invoices (Decimal totals, numbering, status transitions), the earnings ledger, owner-only API,
escaped printable invoices, agent time from tasks, and the "create the invoice" notice after an accepted delivery."""
import json
import stat
import threading
import urllib.error
import urllib.request
from datetime import date
from http.server import ThreadingHTTPServer

import pytest

from james_monitoring import money as mn
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.opportunities import PLATFORMS, OppStore
from james_monitoring.server import GET_PERMS, POST_PERMS, App, make_handler


@pytest.fixture
def store(tmp_path):
    return mn.MoneyStore(tmp_path)


@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.scheduler.due_jobs", lambda cfg, state, at: [])
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme <Studio>", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Frontend engineer", token="")
    a.load()
    a.project_save({"name": "Site", "lead": "riya", "members": ["riya"]})
    yield a
    a.close()


def test_totals_round_half_up_with_decimal():
    inv = {"items": [{"description": "a", "qty": "1.00", "unit_price": "0.10"},
                     {"description": "b", "qty": "3.00", "unit_price": "0.20"},
                     {"description": "c", "qty": "1.50", "unit_price": "33.33"}],     # 49.995 → 50.00
           "tax_pct": "7.25"}
    t = mn.totals(inv)
    assert t == {"subtotal": "50.70", "tax": "3.68", "total": "54.38"}          # 50.70 × 7.25% = 3.67575 → 3.68
    assert mn.totals({"items": [], "tax_pct": "0"}) == {"subtotal": "0.00", "tax": "0.00", "total": "0.00"}
    assert mn.money("0.005") == mn.money("0.01")


def test_validation(store):
    for bad in ("-1", "abc", "nan", "inf"):
        with pytest.raises(mn.MoneyError):
            mn.money(bad)
    with pytest.raises(mn.MoneyError):
        mn.currency("usdollars")
    assert mn.currency("eur") == "EUR"
    for bad in ("2026-13-01", "01/12/2026", "2026-12-1"):
        with pytest.raises(mn.MoneyError):
            mn.iso_date(bad)
    with pytest.raises(mn.MoneyError, match="https"):
        store.invoice_create({"currency": "USD", "payment_link": "javascript:alert(1)"})
    with pytest.raises(mn.MoneyError, match="https"):
        store.invoice_create({"currency": "USD", "payment_link": "http://pay.example.com"})
    with pytest.raises(mn.MoneyError, match="negative"):
        store.invoice_create({"currency": "USD", "items": [{"description": "x", "qty": 1, "unit_price": -5}]})
    with pytest.raises(mn.MoneyError, match="due date"):
        store.invoice_create({"currency": "USD", "issued": "2026-12-10", "due": "2026-12-01"})
    with pytest.raises(mn.MoneyError, match="platform"):
        store.ledger_add({"platform": "nowhere", "amount": 1, "currency": "USD", "date": "2026-12-01"}, PLATFORMS)


def test_numbering_per_year_and_private_file(store):
    a = store.invoice_create({"currency": "USD", "issued": "2026-03-01"})
    b = store.invoice_create({"currency": "USD", "issued": "2026-11-01"})
    c = store.invoice_create({"currency": "USD", "issued": "2027-01-02"})
    assert (a["id"], b["id"], c["id"]) == ("INV-2026-001", "INV-2026-002", "INV-2027-001")
    assert store.invoice_create({"currency": "USD", "issued": "2026-12-01"})["id"] == "INV-2026-003"
    assert stat.S_IMODE(store.path.stat().st_mode) == 0o600
    assert store.path.parent.name == ".jm"


def test_status_transitions_and_single_payout(store):
    inv = store.invoice_create({"currency": "EUR", "issued": "2026-12-01", "due": "2026-12-15",
                                "items": [{"description": "Build", "qty": 2, "unit_price": "100.005"}],
                                "tax_pct": 10, "bill_to": {"name": "Client"}})
    assert inv["status"] == "draft" and inv["items"][0]["unit_price"] == "100.01"
    store.invoice_status(inv["id"], "sent")
    with pytest.raises(mn.MoneyError, match="only notes"):
        store.invoice_update(inv["id"], {"items": []})
    store.invoice_update(inv["id"], {"notes": "Thanks!", "payment_link": "https://pay.example.com/x"})
    store.invoice_status(inv["id"], "paid", paid_on="2026-12-05")
    store.invoice_status(inv["id"], "paid", paid_on="2026-12-06")              # same status: a no-op
    payouts = [e for e in store.data()["ledger"] if e.get("invoice") == inv["id"]]
    assert len(payouts) == 1
    assert payouts[0]["amount"] == "220.02" and payouts[0]["kind"] == "payout" and payouts[0]["date"] == "2026-12-05"
    for st in ("draft", "void"):
        with pytest.raises(mn.MoneyError, match="can't become"):
            store.invoice_status(inv["id"], st)
    with pytest.raises(mn.MoneyError, match="belongs to"):
        store.ledger_delete(payouts[0]["id"])
    v = store.invoice_create({"currency": "EUR"})
    store.invoice_status(v["id"], "void")
    with pytest.raises(mn.MoneyError):
        store.invoice_status(v["id"], "paid")


def test_summary(store):
    store.ledger_add({"platform": "outlier", "amount": "120", "currency": "USD", "date": "2026-12-01",
                      "kind": "payout"}, PLATFORMS)
    store.ledger_add({"platform": "upwork", "amount": "500", "currency": "USD", "date": "2026-10-01"}, PLATFORMS)
    store.ledger_add({"platform": "upwork", "amount": "50", "currency": "USD", "date": "2026-10-01",
                      "kind": "fee"}, PLATFORMS)
    late = store.invoice_create({"currency": "EUR", "issued": "2026-11-01", "due": "2026-11-15",
                                 "items": [{"description": "x", "qty": 1, "unit_price": 300}]})
    store.invoice_status(late["id"], "sent")
    store.time_add(project="site", minutes=90, day="2026-12-01", note="call")
    s = store.summary(date(2026, 12, 2), {"site": {"seconds": 7200, "tasks": 2, "done": 1, "estimate_min": 0}})
    assert s["earned"]["USD"] == {"month": "120.00", "last30": "120.00", "all": "570.00"}
    assert s["by_platform"]["upwork"] == {"USD": "450.00"} and s["by_platform"]["outlier"] == {"USD": "120.00"}
    assert s["unpaid"] == {"EUR": "300.00"} and s["overdue"] == {"EUR": "300.00"} and s["overdue_count"] == 1
    assert s["hours"]["site"] == {"human_min": 90, "billable_min": 90, "agent_sec": 7200}
    assert s["hours_this_month_min"] == 90


def test_agent_time_from_tasks_and_project_prefill(app):
    rt = app.rt
    t1 = rt.tasks.create(title="Hero section", owner="riya", created_by="maria", project="site", estimate_min=30)
    t2 = rt.tasks.create(title="Footer", owner="riya", created_by="maria", project="site")
    rt.tasks.create(title="Unrelated", owner="riya", created_by="maria")
    rt.tasks.add_spent(t1.id, 1800)
    rt.tasks.add_spent(t2.id, 1800.4)
    rt.tasks.set_status(t1.id, "done", by=rt.tasks.owner_id)
    agents = mn.agent_time(rt.tasks.all())
    assert agents == {"site": {"seconds": 3600, "tasks": 2, "done": 1, "estimate_min": 30}}
    st = app.money_state()
    assert st["agent_time"]["site"]["seconds"] == 3600 and st["summary"]["hours"]["site"]["agent_sec"] == 3600

    e = app.money_post({"action": "time_add", "project": "site", "minutes": 150, "date": "2026-12-01",
                        "note": "Design review", "rate": "80"})
    app.money_post({"action": "time_add", "project": "site", "minutes": 60, "billable": False, "note": "admin"})
    inv = app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD"},
                          "prefill": {"time": True, "agents": True, "agent_rate": "20", "done_tasks": True}})
    descs = [i["description"] for i in inv["items"]]
    assert descs == ["2026-12-01 — Design review", "AI teammates' run time (measured)", "Delivered: Hero section"]
    assert inv["items"][0]["qty"] == "2.5000" and inv["items"][0]["unit_price"] == "80.00"
    assert inv["items"][0]["minutes"] == 150
    assert inv["items"][1]["qty"] == "1.0000" and mn.totals(inv)["total"] == "220.00"
    # billed time isn't billed twice, and can't be deleted while on an invoice
    again = app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD"},
                            "prefill": {"time": True}})
    assert again["items"] == []
    with pytest.raises(ValueError, match="void the invoice"):
        app.money_post({"action": "time_delete", "id": e["id"]})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "void"})
    app.money_post({"action": "time_delete", "id": e["id"]})                 # freed by the void
    with pytest.raises(ValueError, match="No project"):
        app.money_post({"action": "time_add", "project": "nope", "minutes": 5})


def test_html_escapes_user_text_and_markdown(store):
    evil = '<script>alert(1)</script>"><img src=x onerror=alert(2)>'
    inv = store.invoice_create({"currency": "USD", "bill_to": {"name": evil, "address": "<b>1 Main</b>"},
                                "items": [{"description": evil, "qty": 1, "unit_price": 5}], "notes": evil,
                                "payment_link": "https://pay.example.com/?a=1&b=\"2\""[:30]})
    page = mn.to_html(inv, "Acme <Studio>")
    assert "<script>" not in page and "<img" not in page and "<b>1 Main" not in page
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in page and "Acme &lt;Studio&gt;" in page
    assert "default-src 'none'" in page
    md = mn.to_markdown(inv, "Acme")
    assert inv["id"] in md and "5.00 USD" in md


def test_owner_only_over_http_and_audit_has_no_amounts(app):
    assert GET_PERMS["/api/money"] == GET_PERMS["/api/money/invoice"] == POST_PERMS["/api/money"] == "owner"
    admin_key = app.users_save({"action": "add", "name": "Ada", "role": "admin"})["key"]
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(app, "k"))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}"

    def call(path, body=None, key="k"):
        req = urllib.request.Request(url + path, data=json.dumps(body).encode() if body is not None else None,
                                     method="POST" if body is not None else "GET",
                                     headers={"X-JM-Key": key, "Content-Type": "application/json"})
        try:
            r = urllib.request.urlopen(req)
            return r.status, r.headers, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read().decode()
    try:
        assert call("/api/money", key=admin_key)[0] == 403
        assert call("/api/money", {"action": "ledger_add"}, key=admin_key)[0] == 403
        code, _, body = call("/api/money", {"action": "invoice_create", "invoice": {
            "currency": "USD", "bill_to": {"name": "Secret Client", "email": "c@client.com"},
            "items": [{"description": "<i>Work</i>", "qty": 1, "unit_price": "999.99"}]}})
        assert code == 200
        iid = json.loads(body)["id"]
        code, headers, page = call(f"/api/money/invoice?id={iid}&format=html")
        assert code == 200 and headers["Content-Type"].startswith("text/html")
        assert "default-src 'none'" in headers["Content-Security-Policy"] and "<i>Work" not in page
        assert call(f"/api/money/invoice?id={iid}&format=html", key=admin_key)[0] == 403
        assert call(f"/api/money/invoice?id={iid}&format=md")[1]["Content-Type"].startswith("text/markdown")
        assert call("/api/money", {"action": "ledger_add", "entry": {"amount": "-3", "currency": "USD"}})[0] == 400
        assert call("/api/money", {"action": "ledger_add", "entry": {"amount": "3", "currency": "US"}})[0] == 400
        assert call("/api/money", {"action": "time_add", "minutes": 30, "date": "yesterday"})[0] == 400
        text = json.dumps(app.rt.audit.entries(limit=500))
        assert "money invoice_create" in text and iid in text
        assert "999.99" not in text and "Secret Client" not in text and "c@client.com" not in text
    finally:
        srv.shutdown()


def test_paid_via_api_creates_one_ledger_payout(app):
    inv = app.money_post({"action": "invoice_create", "invoice": {
        "currency": "USD", "items": [{"description": "x", "qty": 1, "unit_price": 40}]}})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "sent"})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "paid", "platform": "contra"})
    with pytest.raises(ValueError):
        app.money_post({"action": "invoice_status", "id": inv["id"], "status": "draft"})
    st = app.money_state()
    assert [(e["platform"], e["amount"]) for e in st["ledger"]] == [("contra", "40.00")]
    assert st["invoices"][0]["totals"]["total"] == "40.00"
    with pytest.raises(PermissionError):
        app.money_post({"action": "ledger_add"}, {"id": "ada", "name": "Ada", "role": "admin"})


def test_delivery_of_won_project_suggests_invoice(app):
    store = OppStore(app.rt.ws.root)
    store.upsert_many([{"id": "O-1", "platform": "upwork", "title": "Landing page", "ext": "x"}])
    store.update("O-1", status="won", project="site")
    app.rt.asks.create(requester="riya", level="red", kind="project_delivery", summary="Deliver Site",
                       payload={"project": "site"})
    ask = next(a for a in app.rt.asks.pending() if a.kind == "project_delivery")
    out = app.decide(ask.id, "approved")["result"]
    assert "Create the invoice" in out and "O-1" in out
    assert app.money_state()["invoices"] == []                    # suggested, never created


# -- third pass: H4, M1, M8, L1, L7 -----------------------------------------------------------
def _won_lead(app, **extra):
    store = OppStore(app.rt.ws.root)
    store.upsert_many([{"id": "O-9", "platform": "upwork", "title": "Landing page", "ext": "y"}])
    store.update("O-9", status="won", project="site", amount=1200, **extra)
    return store


def test_prefill_groups_time_by_day_and_marks_only_included_entries(app):
    for day in range(1, 31):                                   # 30 days × 4 entries = 120 entries
        for k in range(4):
            app.money_post({"action": "time_add", "project": "site", "minutes": 15, "date": f"2026-11-{day:02d}",
                            "note": f"task {k}", "rate": "60"})
    inv = app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD"},
                          "prefill": {"time": True}})
    assert len(inv["items"]) == 30 and len(inv["time_ids"]) == 120 and "prefill_left_out" not in inv
    assert inv["items"][0]["description"] == "2026-11-01 — task 0; task 1; task 2; task 3"
    assert inv["items"][0]["minutes"] == 60 and mn.totals(inv)["total"] == "1800.00"

    # when lines don't fit, only the entries on included lines are marked invoiced
    data = {"time": [{"id": f"T-{i}", "project": "p", "billable": True, "invoice": "", "minutes": 30,
                      "date": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", "note": "", "rate": "10"}
                     for i in range(150)]}
    items, ids, left = mn.prefill_items(data, [], "p", limit=100)
    assert len(items) == 100 and len(ids) == 100 and left == 50 and ids == [f"T-{i}" for i in range(100)]


def test_agreed_price_and_time_dont_double_bill_by_default(app):
    _won_lead(app, budget="€1,000 - €1,500")
    app.money_post({"action": "time_add", "project": "site", "minutes": 120, "date": "2026-12-01", "rate": "50"})
    inv = app.money_post({"action": "invoice_create", "invoice": {"project": "site"},
                          "prefill": {"opportunity_amount": True}})            # time defaults OFF with a price
    assert [i["description"] for i in inv["items"]] == ["Landing page — agreed price"]
    assert inv["currency"] == "EUR" and inv["items"][0]["currency"] == "EUR" and inv["time_ids"] == []
    with pytest.raises(ValueError, match="bill it twice"):
        app.money_post({"action": "invoice_create", "invoice": {"project": "site"},
                        "prefill": {"opportunity_amount": True, "time": True}})
    both = app.money_post({"action": "invoice_create", "invoice": {"project": "site"},
                           "prefill": {"opportunity_amount": True, "time": True, "allow_both": True}})
    assert len(both["items"]) == 2 and len(both["time_ids"]) == 1


def test_agreed_price_currency(app):
    store = _won_lead(app, price="$1,200 fixed")            # bare "$" is ambiguous → ask
    assert next(o for o in app.money_state()["opportunities"] if o["id"] == "O-9")["currency"] == ""
    with pytest.raises(ValueError, match="Which currency"):
        app.money_post({"action": "invoice_create", "invoice": {"project": "site"},
                        "prefill": {"opportunity_amount": True}})
    with pytest.raises(ValueError, match="one currency"):
        app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD"},
                        "prefill": {"opportunity_amount": True, "opportunity_currency": "CAD"}})
    inv = app.money_post({"action": "invoice_create", "invoice": {"project": "site"},
                          "prefill": {"opportunity_amount": True, "opportunity_currency": "cad"}})
    assert inv["currency"] == "CAD" and store.get("O-9")["currency"] == "CAD"      # remembered on the lead
    with pytest.raises(ValueError, match="one currency"):                         # can't switch the draft away
        app.money_post({"action": "invoice_update", "id": inv["id"], "invoice": {"currency": "USD"}})
    assert mn.lead_currency({"budget": "1000 USD"}) == "USD" and mn.lead_currency({"budget": "£500"}) == "GBP"
    assert mn.lead_currency({"budget": "CA$900"}) == "CAD" and mn.lead_currency({"budget": "$5 or €5"}) == ""
    assert mn.lead_currency({"budget": "USD 5 or EUR 5"}) == "" and mn.lead_currency({"currency": "inr"}) == "INR"


def test_sent_cant_go_back_to_draft_void_and_reissue(app):
    e = app.money_post({"action": "time_add", "project": "site", "minutes": 50, "date": "2026-12-01", "rate": "80"})
    inv = app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD",
                                                                  "bill_to": {"name": "Client"}},
                          "prefill": {"time": True}})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "sent"})
    with pytest.raises(ValueError, match="can't become draft"):
        app.money_post({"action": "invoice_status", "id": inv["id"], "status": "draft"})
    with pytest.raises(ValueError, match="void it and reissue"):
        app.money_post({"action": "invoice_update", "id": inv["id"], "invoice": {"items": []}})
    new = app.money_post({"action": "invoice_reissue", "id": inv["id"]})
    assert new["id"] != inv["id"] and new["status"] == "draft" and new["replaces"] == inv["id"]
    assert new["items"] == inv["items"] and new["bill_to"]["name"] == "Client"
    st = app.money_state()
    old = next(i for i in st["invoices"] if i["id"] == inv["id"])
    assert old["status"] == "void" and old["replaced_by"] == new["id"]
    assert next(t for t in st["time"] if t["id"] == e["id"])["invoice"] == new["id"]     # still billed once
    with pytest.raises(ValueError, match="only a sent invoice"):
        app.money_post({"action": "invoice_reissue", "id": new["id"]})
    text = json.dumps(app.rt.audit.entries(limit=50))
    assert "money void and reissue" in text and new["id"] in text


def test_undo_paid_removes_exactly_its_payout(app):
    other = app.money_post({"action": "ledger_add", "entry": {"platform": "upwork", "amount": "40",
                                                               "currency": "USD", "date": "2026-12-01"}})
    inv = app.money_post({"action": "invoice_create", "invoice": {
        "currency": "USD", "items": [{"description": "x", "qty": 1, "unit_price": 40}]}})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "sent"})
    paid = app.money_post({"action": "invoice_status", "id": inv["id"], "status": "paid", "paid_on": "2026-12-01"})
    lid = paid["ledger_id"]
    back = app.money_post({"action": "invoice_status", "id": inv["id"], "status": "sent"})
    assert back["status"] == "sent" and back["ledger_id"] == "" and back["paid_on"] == ""
    assert back["undone_ledger_id"] == lid
    assert [e["id"] for e in app.money_state()["ledger"]] == [other["id"]]
    again = app.money_post({"action": "invoice_status", "id": inv["id"], "status": "paid"})
    assert again["ledger_id"] and again["ledger_id"] != lid and len(app.money_state()["ledger"]) == 2
    text = json.dumps(app.rt.audit.entries(limit=50))
    assert "money undo paid" in text and lid in text and "40.00" not in text


def test_time_lines_bill_minutes_exactly():
    inv = {"items": mn.clean_items([{"description": "t", "qty": mn.hours_of(50), "unit_price": "80",
                                     "minutes": 50}]), "tax_pct": "0"}
    assert inv["items"][0]["qty"] == "0.8333" and mn.totals(inv)["total"] == "66.67"     # 50/60 × 80 = 66.666…
    edited = mn.clean_items([{"description": "t", "qty": "1", "unit_price": "80", "minutes": 50}])
    assert "minutes" not in edited[0] and mn.totals({"items": edited})["total"] == "80.00"   # qty edited: qty wins
    assert mn.fmt_qty("2.5000") == "2.50" and mn.fmt_qty("0.8333") == "0.8333"


def test_money_state_caps_rows_but_totals_count_all(app):
    store = mn.MoneyStore(app.rt.ws.root)
    with store._txn() as d:
        for i in range(250):
            d["ledger"].append({"id": f"L-{i}", "platform": "direct", "project": "", "opportunity": "",
                                "amount": "1.00", "currency": "USD", "date": "2026-11-01", "kind": "payout",
                                "note": "", "invoice": "", "created": i})
            d["time"].append({"id": f"T-{i}", "project": "site", "source": "human", "minutes": 1,
                              "date": "2026-11-01", "note": "", "billable": True, "rate": "", "invoice": "",
                              "created": i})
    st = app.money_state()
    assert len(st["ledger"]) == 200 and len(st["time"]) == 200
    assert st["ledger"][0]["id"] == "L-249"                                     # the latest ones
    assert st["counts"] == {"time": 250, "ledger": 250, "shown_limit": 200}
    assert st["summary"]["earned"]["USD"]["all"] == "250.00" and st["summary"]["hours"]["site"]["human_min"] == 250
    full = app.money_state(all_rows=True)
    assert len(full["ledger"]) == 250 and len(full["time"]) == 250 and len(store.data()["ledger"]) == 250
