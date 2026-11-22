# ADR 0003 — Document lifecycle

- Status: Accepted (2026-11-22)
- Decision: D5 in [PHASES.md](../../PHASES.md)

## Decision

We use the SPEC §4.3 lifecycle: **Draft → Pending Approval → Approved → Posted → Cancelled**.

| From | Action | To | Notes |
| --- | --- | --- | --- |
| Draft | Submit | Pending Approval | An approval rule matched. |
| Draft | Submit | Approved | No rule matched, so it is approved automatically. |
| Draft | Post | Posted | Only when no approval is needed: submit, approve and post in one step. |
| Pending Approval | Approve (last step) | Approved | |
| Pending Approval | Reject (with a reason) | Draft | The rejection stays on the approval request and on the timeline, so the author can fix it and submit again. |
| Approved | Post | Posted | The official gapless number is assigned here. |
| Pending Approval / Approved | Cancel | Cancelled | Nothing was posted, so no reversal is needed. |
| Posted | Cancel | Cancelled | Creates and posts a linked reversal document (rule R2). |
| Draft | Delete | (recycle bin) | Kept for 30 days. |

- A document type can switch off approval, posting or cancellation.
- Posted documents are immutable. The domain guards this, and an EF Core interceptor also rejects any change other than the cancellation fields.
