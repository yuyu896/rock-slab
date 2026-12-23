## 1. Persist Proposed Corrections

- [x] 1.1 Add nullable proposed assignee, proposed department, reason, submitter, timestamp, pre-change snapshots, and correction review state to instance inventory items
- [x] 1.2 Generate and test the database migration with unchanged defaults for existing inventory rows
- [x] 1.3 Extend instance inventory serializers and TypeScript contracts with current department ID and correction review fields

## 2. Add Authorized Correction Endpoints

- [x] 2.1 Add an inventory-task endpoint to create, update, clear, and reconfirm a correction for an instance item
- [x] 2.2 Enforce in-progress task state, matched item membership, `edit_inventory` plus `change_instance_assignee`, branch scope, and valid department rules on the server
- [x] 2.3 Capture the current assignee and department snapshots when a correction is confirmed and reject unsupported request fields
- [x] 2.4 Prevent submission of a rejected task while any retained correction is still awaiting reconfirmation

## 3. Apply Corrections Atomically on Approval

- [x] 3.1 Lock confirmed correction rows and affected instances in stable order during inventory approval
- [x] 3.2 Require approval and instance-change permissions, then revalidate instance status, branch scope, saved assignee and department snapshots, and pending transfer occupancy
- [x] 3.3 Apply all corrections through the existing instance assignee service and append the existing immutable handoff history
- [x] 3.4 Ensure any failed correction rolls back all instance updates, handoff history, and inventory task completion
- [x] 3.5 Mark corrections applied only within the successful inventory approval transaction

## 4. Present and Confirm Corrections in the UI

- [x] 4.1 Add a permission-gated correction form to mobile instance inventory for found items, including assignee, department, and reason
- [x] 4.2 Show retained rejected corrections during recount and require the operator to reconfirm, revise, or clear each one
- [x] 4.3 Show current and proposed assignee and department, reason, submitter, and review state on inventory task detail and report surfaces
- [x] 4.4 Display actionable approval conflict errors without implying that any instance changes were applied

## 5. Verify Business and Concurrency Behavior

- [x] 5.1 Add backend tests for correction permissions, task and branch scope, matched-item validation, and department handling
- [x] 5.2 Add backend tests for no pre-approval mutation, successful application and history, stale snapshots, occupied instances, and full rollback
- [x] 5.3 Add backend tests for rejected correction retention, recount reconfirmation, unresolved submission rejection, and concurrent approval
- [x] 5.4 Add frontend tests for permission-gated entry, form behavior, correction display, and rejected-task reconfirmation
- [x] 5.5 Run relevant backend and frontend suites, build, OpenSpec validation, and `git diff --check`
