## 1. Backend automatic same-client replacement

- [x] 1.1 Change login token issuance to revoke an existing valid session of the same client type and create the new token in the existing user-locked transaction.
- [x] 1.2 Keep `desktop` and `mobile` sessions independent, preserve `confirm_replace` request compatibility, and retain logout/password-change/account-deactivation behavior.

## 2. Frontend login flow

- [x] 2.1 Remove the same-client 409 confirmation dialog branch and submit one login request with the client type derived from the destination route.
- [x] 2.2 Keep existing token storage, permission loading, redirect destination, and 401 cleanup behavior unchanged.

## 3. Verification

- [x] 3.1 Update backend authentication tests for automatic same-type replacement, cross-type session preservation, invalid credentials, logout isolation, and concurrent replacement.
- [x] 3.2 Update frontend login tests for direct login and destination preservation without a confirmation dialog.
- [x] 3.3 Run focused backend/frontend tests, build checks, OpenSpec validation, and `git diff --check`.
