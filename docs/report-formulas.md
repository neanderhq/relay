# Relay report formulas

Reports include only ticket rows visible to the signed-in staff member's company and queue access. They contain ticket metadata and SLA aggregates, never message bodies or private notes.

- **Backlog:** tickets whose status is neither `resolved` nor `closed`.
- **Age:** current time minus ticket creation time, in hours; negative values are clamped to zero. Average age is the arithmetic mean over backlog tickets.
- **Aging buckets:** backlog ticket counts under 24 hours, 1–7 days, 8–30 days, and over 30 days. Boundaries are half-open: 24 hours enters 1–7 days, 7 days enters 8–30 days, and 30 days enters over 30 days.
- **Workload:** ticket counts by assignee, with missing assignees grouped as `unassigned`; workload by group uses the group ID with the same unassigned bucket.
- **Resolved:** tickets in `resolved` or `closed` status.
- **SLA:** breached counts use the sticky response and resolution breach flags. Average elapsed seconds includes rows with a recorded positive elapsed value.
- **Satisfaction:** only integer ratings from 1 through 5 count; average is their arithmetic mean and positive means rating 4 or 5.
- **Approvals:** totals and stage counts are counts of stored approval decision rows by decision state.

CSV exports include ticket metadata only, escape spreadsheet formulas, use CRLF rows, and write an audit record with the exported row count.
