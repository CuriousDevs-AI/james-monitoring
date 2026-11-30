"""Contra's official MCP server. Built against public descriptions (60+ tools: proposals, invoices, payment links,
messaging; every write is prepare-and-confirm and a prepared draft expires after 15 minutes) — NOT verified against a
live account: names are matched through aliases at runtime, and a mismatch lists what the server really offers.

Foundry prepares and confirms in the same approval, so the 15-minute expiry never bites. Invoices, payment links and
contracts stay on Contra (not wired here).
"""
from .base import Spec

DEFAULT_URL = ""          # no public, confirmed URL: the founder pastes the one Contra gives them

SPEC = Spec(
    platform="contra",
    label="Contra",
    aliases={
        "search": ("search_jobs", "find_jobs", "list_jobs", "search_opportunities", "list_opportunities",
                   "browse_jobs", "search_projects"),
        "job": ("get_job", "get_opportunity", "get_job_posting", "get_project"),
        "draft": ("prepare_proposal", "prepare_submit_proposal", "create_proposal", "draft_proposal",
                  "submit_proposal", "prepare_create_proposal"),
        "confirm": ("confirm_proposal", "confirm_prepared_action", "confirm_action", "confirm_draft", "confirm",
                    "execute_prepared_action"),
    },
    job_url="",
    needs_label=False,
    notes=["Prepared writes expire after 15 minutes; Foundry confirms in the same approval.",
           "Invoices, payment links and contracts stay on Contra."],
)
