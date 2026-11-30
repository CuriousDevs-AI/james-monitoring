"""Contra's official MCP server. Built against public descriptions (60+ tools: proposals, invoices, payment links,
messaging; every write is prepare-and-confirm and a prepared draft expires after 15 minutes) — NOT verified against a
live account: names are matched through aliases at runtime, and a mismatch lists what the server really offers.

Foundry prepares and confirms in the same approval, so the 15-minute expiry never bites. Invoices, payment links and
contracts stay on Contra (not wired here). The connector only talks to contra.com hosts, the draft step only uses
prepare/draft-named tools, and the confirm tool must belong to the chosen draft tool's family.
"""
from .base import Spec

DEFAULT_URL = ""          # no public, confirmed URL: the founder pastes the one Contra gives them

_PREPARED_CONFIRMS = ("confirm_proposal", "confirm_prepared_action", "execute_prepared_action", "confirm_action")

SPEC = Spec(
    platform="contra",
    label="Contra",
    aliases={
        "search": ("search_jobs", "find_jobs", "list_jobs", "search_opportunities", "list_opportunities",
                   "browse_jobs", "search_projects"),
        "job": ("get_job", "get_opportunity", "get_job_posting", "get_project"),
        "draft": ("prepare_proposal", "prepare_submit_proposal", "prepare_create_proposal", "draft_proposal"),
        "confirm": ("confirm_proposal", "confirm_prepared_action", "execute_prepared_action", "confirm_action",
                    "confirm_draft", "confirm"),
    },
    confirm_for={
        "prepare_proposal": _PREPARED_CONFIRMS,
        "prepare_submit_proposal": _PREPARED_CONFIRMS,
        "prepare_create_proposal": _PREPARED_CONFIRMS,
        "draft_proposal": ("confirm_draft", "confirm_proposal"),
    },
    hosts=("contra.com",),
    job_url="",
    needs_label=False,
    notes=["Prepared writes expire after 15 minutes; Foundry confirms in the same approval.",
           "Invoices, payment links and contracts stay on Contra."],
)
