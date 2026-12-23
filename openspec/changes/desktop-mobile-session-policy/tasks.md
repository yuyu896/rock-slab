## 1. Model Per-Client Sessions

- [x] 1.1 Replace the one-token-per-user relationship with session tokens that record user, client type, key, creation time, and expiration time
- [x] 1.2 Add and test database uniqueness for one session per user and client type and one row per token key
- [x] 1.3 Migrate existing tokens safely and document the one-time re-login required after rollout
- [x] 1.4 Update token authentication to validate and expose the current client session without changing the Authorization header format

## 2. Implement Session Lifecycle APIs

- [x] 2.1 Require and validate `desktop` or `mobile` client type on login
- [x] 2.2 Return a replacement-confirmation response when the same client type already has a valid session, without revoking it before confirmation
- [x] 2.3 Atomically replace only the confirmed same-type session and preserve the other client type under concurrent login requests
- [x] 2.4 Make logout revoke only the current authenticated session token
- [x] 2.5 Make password changes revoke all old client sessions and issue a replacement token for the current client type
- [x] 2.6 Preserve account deactivation behavior that revokes every session for the account

## 3. Integrate Desktop and Mobile Login Flows

- [x] 3.1 Derive login client type from the protected destination route and include it in desktop and mobile login requests
- [x] 3.2 Add an explicit same-type session replacement confirmation flow while retaining the current login destination
- [x] 3.3 Keep current-client logout and password-change token synchronization working with the new session model

## 4. Verify Session Policy

- [x] 4.1 Add backend tests for cross-type concurrent sessions and same-type replacement with confirmation
- [x] 4.2 Add backend tests for logout isolation, password-change revocation, account deactivation, expiry, and concurrent same-type login
- [x] 4.3 Add frontend tests for login type selection, replacement confirmation, destination preservation, and session isolation messaging
- [x] 4.4 Run authentication, user lifecycle, frontend, migration, OpenSpec, and `git diff --check` validation
