# Security Policy

## Reporting

Do not open a public issue for a vulnerability or exposed credential. Send a private report to the repository owner with the affected route, a minimal reproduction, and the impact. Never test against production Discord, mail, or applicant data.

## Required Invariants

- No default or built-in administrator password. New databases require `ADMIN_PASSWORD` with at least 16 characters. A legacy database marked `password_is_default=1` is migrated before it accepts traffic.
- A non-loopback listener requires `COOKIE_SECURE=1`, an HTTPS `PUBLIC_URL`, and secure session cookies.
- `PUBLIC_URL` is the only origin used for signed decision links. `X-Forwarded-Host` is never trusted.
- `X-Forwarded-For` is used only when the direct peer matches `TRUSTED_PROXY_CIDRS`.
- Login and activation limits are atomic SQLite buckets, not process memory. They are consumed before scrypt or application creation.
- A decision is one conditional transition from `pending`; only the winner queues mail and Discord edits.
- Uploaded images are decoded and re-encoded. EXIF, XMP, GPS, owner and serial metadata must not survive into public media.
- Discord and mail delivery use the persistent outbox with a 10 second timeout, bounded retries, and unique idempotency keys.
- Public file paths pass through `safeResolve`; uploaded names pass through the UUID allowlist and `resolveUploadPath`.

## Deployment Checklist

1. Set `HOST`, `COOKIE_SECURE=1`, `PUBLIC_URL`, `DECISION_SECRET`, and, when relevant, `TRUST_PROXY=1` plus `TRUSTED_PROXY_CIDRS`.
2. Configure the TLS proxy to strip inbound `X-Forwarded-Host` and append the real client address to `X-Forwarded-For`.
3. Run `npm ci`, `npm run build`, `npm run security:check`, and `npm test` before deployment.
4. Keep `data/` backed up and never serve `data/` directly.
5. Rotate any credential that ever appeared in Git history, logs, screenshots, or a public site. Removing it from the current tree is not enough.

## Mandatory Regression Tests

- Startup without `ADMIN_PASSWORD` or with insecure external settings fails.
- Historical default credentials and legacy default-password databases are rejected or migrated safely.
- Concurrent login and activation requests never exceed their configured limits.
- A spoofed `X-Forwarded-Host` cannot alter a decision link.
- Concurrent accept/reject confirmations produce exactly one winner.
- A GPS/serial/XMP-bearing image is stored without private metadata.
- A stalled outbox handler times out without blocking the public request path.
