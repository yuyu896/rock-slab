## 1. Permission summary

- [x] 1.1 Add frontend summary calculations for unique effective known permissions and modules, with cases for overlapping authorization sources, unmapped codes, legacy operations, empty grants, and the built-in administrator.
- [x] 1.2 Replace expanded permission-name lines in the matrix with the module/permission summary and distinct unmapped and legacy count hints.
- [x] 1.3 Remove the individual operation filter while retaining employee, region, branch, and module filters. Verify module filtering against actual effective operation codes.

## 2. Verification and documentation

- [x] 2.1 Update `frontend/src/tests/views/PermissionMatrix.test.ts` for summary counts, exception hints, administrator and empty-grant states, and retained filters.
- [x] 2.2 Run the focused matrix tests, frontend type check, and production build.
- [x] 2.3 Update the permission-matrix section of `docs/USER_MANUAL.md` to explain its overview purpose and direct detailed permission checks to the permission assignment page.
- [x] 2.4 Run strict OpenSpec validation for `permission-matrix-overview`.
