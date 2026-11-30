"""Upwork's official MCP server (beta). Built against public descriptions of its tools (find_jobs, get_job_posting,
get_rate_insights, get_messages, get_draft/confirm_draft) — NOT verified against a live account: names are matched
through aliases at runtime, and a mismatch lists what the server really offers.

Upwork's rules kept here: agent output is labelled (Profile.ai_label is appended to every proposal sent through the
connector), every write is a draft the founder confirms, agent actions are charged Connects like manual ones, and
contracts and payments stay on Upwork. The connector only talks to upwork.com hosts, the draft step only uses
draft-named tools (never submit/apply), and the confirm tool must belong to the chosen draft tool's family.
"""
from .base import Spec

DEFAULT_URL = "https://mcp.upwork.com/mcp"

_PROPOSAL_CONFIRMS = ("confirm_proposal_draft", "confirm_draft", "confirm_proposal")

SPEC = Spec(
    platform="upwork",
    label="Upwork",
    aliases={
        "search": ("find_jobs", "search_jobs", "job_search", "jobs_search", "search_job_postings", "list_jobs"),
        "job": ("get_job_posting", "get_job", "job_details", "get_job_details"),
        "rates": ("get_rate_insights", "rate_insights"),
        "messages": ("get_messages", "list_messages"),
        "draft": ("create_proposal_draft", "draft_proposal", "prepare_proposal", "create_draft"),
        "confirm": ("confirm_proposal_draft", "confirm_draft", "confirm_proposal", "confirm"),
    },
    confirm_for={
        "create_proposal_draft": _PROPOSAL_CONFIRMS,
        "draft_proposal": _PROPOSAL_CONFIRMS,
        "prepare_proposal": ("confirm_proposal", "confirm_proposal_draft", "confirm_draft"),
        "create_draft": ("confirm_draft",),
    },
    hosts=("upwork.com",),
    job_url="https://www.upwork.com/jobs/{id}",
    needs_label=True,
    notes=["Beta terms apply.", "Agent actions cost Connects exactly like manual ones.",
           "Contracts and payments stay on Upwork."],
)
