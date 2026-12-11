## ADDED Requirements

### Requirement: Audit log list opens details on demand

The audit log list MUST provide an accessible detail action for each row. The list MUST use its paginated summary response and MUST NOT request detail data for every row. Explicitly opening a row MUST retrieve that log's detail. Closing the detail view MUST preserve the current list query, page, scroll position, and originating action.

#### Scenario: Open one log without fetching other rows

- **WHEN** a system administrator loads a page of audit log summaries and opens one row's “查看详情” action
- **THEN** the list uses the summary response and the client issues one detail request for only the selected log ID

#### Scenario: Close and reopen a detail

- **WHEN** the administrator opens a log, closes its detail, and reopens the same row
- **THEN** the detail closes to the existing list position and the row action can open the same record again

#### Scenario: Ordinary staff cannot open a detail

- **WHEN** a non-administrator requests a detail or navigates directly to an audit detail
- **THEN** the API rejects the request under the existing administrator-only permission policy and no detail data is rendered

### Requirement: Audit log detail returns only approved display data

The detail API MUST apply server-side field and snapshot projection for audit detail display. The detail response MUST NOT include `user_phone` or reintroduce phone values cleared from historical snapshots. Snapshot copies MUST retain the existing recursive masking rules. Raw snapshots whose resource type or shape is not explicitly supported MUST NOT be returned as a display fallback. Arbitrary exception text MUST NOT be rendered as an approved failure summary. Displayed user-authored values MUST be escaped as text.

#### Scenario: Inspect a supported detail with a masked snapshot

- **WHEN** an administrator opens a supported log whose snapshot contains a masked password and a cleared phone
- **THEN** the response preserves the `***` marker, contains no password hash or phone value, and the UI displays the remaining approved fields

#### Scenario: Inspect a deleted actor's log

- **WHEN** an administrator opens a log whose actor account has been deleted but whose recorded name remains
- **THEN** the drawer shows the historical actor-name snapshot and does not recover the phone from a related account

#### Scenario: Inspect an unsupported snapshot or unsafe failure message

- **WHEN** the resource type or snapshot schema has no approved display mapping, or a failure message has no safe summary
- **THEN** the operation metadata remains visible, the raw snapshot or exception text is absent, and the drawer states that the snapshot cannot be compared or no displayable failure reason was recorded

#### Scenario: Non-administrator requests detail payload

- **WHEN** a non-administrator requests an audit detail with a valid or fabricated log ID
- **THEN** the existing server permission policy rejects the request without returning the detail payload

### Requirement: Snapshot comparison represents verified field changes

The detail view MUST compare only fields selected by the same approved resource-specific mapping on both sides. A matching key name MUST NOT alone be treated as proof that two fields have the same business meaning. Validation errors MUST NOT be presented as the resource's after-state. A masked credential marker MUST NOT establish a credential change. One-sided, absent, or unsupported snapshots MUST receive accurate explanatory states.

#### Scenario: Compare matching fields using an approved resource mapping

- **WHEN** both snapshots for a supported resource type contain the same approved field mapping and the value differs
- **THEN** the drawer shows its display label and before/after values as a verified change

#### Scenario: Ignore fields without a confirmed mapping

- **WHEN** the before and after structures contain identically named fields without a common approved resource mapping
- **THEN** the drawer does not label those values as a change

#### Scenario: Display one-sided and absent snapshots

- **WHEN** a create record has only a supported after snapshot, a delete record has only a supported before snapshot, or no supported snapshot exists
- **THEN** the drawer labels the one-sided snapshot or states that no comparable snapshot was recorded

#### Scenario: Validation response is stored as after data

- **WHEN** a failed operation's response contains validation errors instead of an updated resource
- **THEN** those errors appear only as a safe failure summary and MUST NOT be shown as resource after-state changes

### Requirement: Audit detail drawer has complete asynchronous and keyboard states

The detail drawer MUST provide accessible loading, retryable error, forbidden, not-found, and snapshot empty states. Only a response for the currently selected log and latest request MAY update the drawer. Closing the drawer MUST invalidate in-flight responses and restore keyboard focus to the originating action.

#### Scenario: Detail is loading

- **WHEN** the administrator opens a log and its detail request is pending
- **THEN** the drawer identifies the selected log and exposes an accessible loading state

#### Scenario: Switch records while requests are pending

- **WHEN** the administrator opens log A, then log B before A returns, and A returns last
- **THEN** log A's response cannot replace or change the loading state for log B

#### Scenario: Close before a request returns

- **WHEN** the administrator closes a pending detail and its request later succeeds or fails
- **THEN** the drawer remains closed and the response cannot change another selection

#### Scenario: Retry a failed detail request

- **WHEN** the selected log's detail request fails temporarily and the administrator selects retry
- **THEN** the client retries that log ID, shows an accessible loading state, and renders the result only if that request is still current

#### Scenario: Keyboard open and close

- **WHEN** the administrator uses the keyboard to activate the row detail action and closes the drawer with Escape or its close control
- **THEN** focus enters the drawer and returns to the originating row action after it closes
