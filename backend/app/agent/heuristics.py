PROMO_KEYWORDS = (
    "unsubscribe",
    "% off",
    "sale",
    "promo",
    "limited time",
    "deal",
)

TRANSACTIONAL_KEYWORDS = ("receipt", "order", "invoice")


def run_heuristics(email_data: dict) -> dict | None:
    """Apply deterministic triage rules before calling Gemini to save tokens."""
    headers = {
        str(k).lower(): v for k, v in email_data.get("headers", {}).items()
    }
    title = email_data.get("title", "")
    snippet = email_data.get("snippet", "")
    sender_name = email_data.get("sender_name", "")
    sender_handle = email_data.get("sender_handle", "").lower()

    subject_and_snippet = f"{title} {snippet}".lower()

    if "list-unsubscribe" in headers and any(
        kw in subject_and_snippet for kw in PROMO_KEYWORDS
    ):
        return {
            "primary_category": "COMMERCIAL",
            "subcategory": "Promotional Offers",
            "secondary_labels": [],
            "ai_summary": f"Promotional email from {sender_name}: {title}"[:160],
            "confidence": 0.96,
            "reasoning": "Matched List-Unsubscribe header and promotional keywords (Heuristic).",
            "action_required": False,
            "deadline": None,
            "suggested_priority": "LOW",
            "suggested_action": "Review for 90-day commercial cleanup",
            "deletion_eligible": True,
        }

    title_lower = title.lower()
    if ("noreply" in sender_handle or "no-reply" in sender_handle) and any(
        kw in title_lower for kw in TRANSACTIONAL_KEYWORDS
    ):
        return {
            "primary_category": "TRANSACTIONS",
            "subcategory": "Receipts & Invoices",
            "secondary_labels": [],
            "ai_summary": f"Automated receipt/invoice: {title}"[:160],
            "confidence": 0.93,
            "reasoning": "Matched automated transactional sender and receipt/order/invoice subject.",
            "action_required": False,
            "deadline": None,
            "suggested_priority": "LOW",
            "suggested_action": "Keep for financial records",
            "deletion_eligible": False,
        }

    return None
