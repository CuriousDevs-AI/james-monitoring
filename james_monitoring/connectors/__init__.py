"""Official-platform connectors (docs/PLATFORMS.md mode A): read jobs, and send a proposal only as a draft the
founder approved in the console. Never scraping, never browser automation."""
from . import contra, upwork
from .base import ConnectorError, Spec
from .mcp import MCPError

SPECS: dict[str, Spec] = {"upwork": upwork.SPEC, "contra": contra.SPEC}
DEFAULT_URLS = {"upwork": upwork.DEFAULT_URL, "contra": contra.DEFAULT_URL}
DEFAULT_LABEL = "Drafted with AI assistance, reviewed by me."


def spec(platform: str) -> Spec:
    if platform not in SPECS:
        raise ConnectorError(f"There's no connector for {platform}.")
    return SPECS[platform]


__all__ = ["SPECS", "DEFAULT_URLS", "DEFAULT_LABEL", "spec", "ConnectorError", "MCPError"]
