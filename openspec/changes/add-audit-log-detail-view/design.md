## Context

`GET /api/audit/` uses `AuditLogBriefSerializer`, which intentionally omits description, IP, phone, and snapshots. `GET /api/audit/{id}/` uses `AuditLogSerializer` and currently returns these fields, but `/audit` has no detail control and still renders the omitted list fields as empty placeholders. The front end already exposes `getAuditLogDetail(id)`. All list and detail endpoints are restricted to system administrators. [List serializer selection](../../../backend/apps/audit/views.py#L111) · [Detail serializer](../../../backend/apps/audit/serializers.py#L7) · [Detail client](../../../frontend/src/api/audit.ts#L54) · [Audit page](../../../frontend/src/views/AuditLog.vue#L212)

Audit snapshots are not a single stable schema. `before_data` can come from a Django model's `__dict__`; `after_data` can be a serialized response, including a validation or failure response. The active masking implementation replaces `password` values, clears phone keys, removes `_state`, and cleans matching phone values when an employee is deleted. The existing detail serializer still includes `user_phone`, `error_message`, and raw snapshot fields. [Snapshot capture](../../../backend/apps/audit/decorators.py#L41) · [Masking and phone cleanup](../../../backend/apps/audit/utils.py#L6)

## Goals / Non-Goals

**Goals:**

- Let an administrator open one log's full, readable detail on demand while preserving the current list query and scroll position.
- Return only detail data approved for this view, honor historical redaction, retain the recorded actor-name snapshot, and prevent raw unknown snapshots or unscreened error text from reaching the UI.
- Present only field changes whose before and after values have a confirmed common business meaning.
- Provide keyboard-operable loading, error, empty, retry, and close states.

**Non-Goals:**

- Changing audit write coverage, persistence, retention, or administrator authorization.
- Repairing historical snapshot content or adding a data migration.
- Claiming that stored IP addresses have been verified as client identity.
- Implementing the separate query race, filter, action-catalog, statistics, or responsive-page proposals.

## Decisions

### Reuse the existing single-record endpoint with an explicit safe detail representation

On an explicit row action, fetch `GET /api/audit/{id}/` once and use the already configured administrator permission checks. Keep pagination responses as summaries and do not fetch details while rendering rows. Define the detail response as a presentation contract. Omit `user_phone` from detail responses. Apply the current recursive masking rules to snapshot copies at serialization time as defense in depth. Do not expose raw snapshot structures whose resource type or field mapping has not been reviewed. Do not display arbitrary raw exception text as a failure reason. The response may include a safe failure summary only when its projection is covered by tests. Continue to escape all user-authored values as text.

This uses the existing API and avoids additional list traffic. It changes the detail response content for callers that may consume it. No front-end consumer currently calls the detail method. Retain existing detail field names where safe values fit the field contract. If safe snapshot projection requires a new response field, introduce a typed display projection explicitly and keep unsupported old snapshots unavailable to the UI.

### Compare only resource-specific fields with established meanings

Maintain an explicit map of supported resource types and snapshot paths to display labels. Compare only values selected by the same mapping from both snapshots. A matching key name alone does not establish equivalence. Do not represent an API validation response as an after-state. Do not count a masked value as evidence of a changed credential.

If only one side exists, label it as a before-only or after-only snapshot. If neither side exists or the resource type, schema, or pairing is unsupported, display a clear non-comparable state and keep the safe operation summary. Do not show the raw snapshot as a fallback. Show `—` for actual empty scalar values and keep them distinct from absent fields. [Failure-state capture](../../../backend/apps/audit/decorators.py#L55)

### Put details in a closable drawer

Use the project's existing Element Plus drawer pattern. On desktop, keep the selected log adjacent to its originating list. On narrow screens, use the available viewport width. The drawer provides operation summary, description and safe failure summary, confirmed field changes, and recorded request metadata. Keep IP wording as “记录 IP”, display method and path when present, and place User-Agent in a secondary collapsed region. Do not display the actor's phone number. Use the existing explicit Asia/Shanghai audit time formatter.

Expose the row action as a real button with a descriptive accessible name. Opening moves focus into the drawer; closing restores focus to the originating row action and preserves list scroll and pagination. Escape and an explicit close control should both close the drawer.

### Bind every response to the current drawer record

Keep one active record ID and a monotonically increasing request ID. Only the most recent request for the currently active drawer can update detail, loading, or error state. Closing clears the active record and invalidates its in-flight response. Opening another log invalidates the old response. Retry keeps the same log ID. Distinguish loading, temporary failure, not found, and forbidden states.

## Risks / Trade-offs

- A detail projection that is too broad can disclose credentials or personal data. → Use server-side display allow-lists, omit phone fields, preserve recursive redaction on snapshots, and test both the JSON response and the rendered drawer.
- Some historic snapshot pairs cannot be compared safely because their structures differ. → Keep the operation summary useful and show “此记录的字段快照无法比较”; do not infer a diff or expose a raw fallback.
- Failure reasons can contain exception details. → Render only a reviewed safe summary; otherwise show “未记录可展示的失败原因”. Add synthetic secret-bearing messages to API tests.
- Existing detail-response consumers may depend on raw fields. → Keep field names for safe presentation fields, verify repository call sites, and record the restricted detail contract as an API change before release.
- Drawer libraries can retain focus or stale content after an asynchronous close. → Cover keyboard close, focus restoration, switching logs, late success, and late failure in component tests.

## Migration Plan

1. Add synthetic backend cases for a safe detail, password-masked snapshots, cleared historical phone values, safe failure text, unsupported snapshot shape, missing fields, and rejected callers.
2. Implement the detail serializer projection and drawer in a single candidate. Verify list loading issues no per-row detail requests and the detail JSON contains no phone or raw unsupported snapshot.
3. Exercise open, switch, retry, close, and keyboard focus using synthetic API responses. Verify unsupported and one-sided snapshots remain accurately labeled.
4. No database migration is required. If tests reveal pre-existing sensitive snapshots beyond the current masking rules, handle them as a separately scoped data remediation before exposing those fields.

Rollback by reverting the drawer and detail representation together. The underlying log rows and existing detail endpoint remain available to an administrator through the API, subject to current permissions.
