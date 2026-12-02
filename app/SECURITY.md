# Security Policy

## Reporting

Do not open a public issue for a vulnerability or exposed credential. Report privately to the repository owner with the affected surface, a minimal reproduction, and impact. Never test against production Discord webhooks, mail providers, or real applicant data.

## Required Invariants

- `service_role` and Supabase secret keys never appear in browser source, GitHub Pages, or logs.
- Only `public.site_content` is readable by `anon`; all private tables revoke direct access and have explicit deny policies.
- Every administrative Edge Function operation verifies a Supabase Auth user and the specific permission required.
- Supabase Auth signup is disabled, passwords require at least 8 characters, and management is limited to invited users.
- Password changes require only a valid admin session: Supabase does not request the previous password or recent reauthentication; all sessions are revoked after a successful change.
- Uploaded media is checked from actual bytes, limited to 5MB and bounded dimensions, stripped of EXIF/XMP/GPS, and stored only in `site-media`.
- Decision links use HMAC-SHA256 with a Vault-held secret and expire after 14 days.
- Only one conditional pending-to-decided transition may succeed per application.
- Discord and mail delivery use an idempotent outbox with bounded retries and a cron recovery path.
- The migration bootstrap function must be undeployed and its Vault token deleted after migration.
- Public function CORS accepts only `https://the-realm-cfw.github.io` and explicit localhost development origins.

## Deployment Checklist

1. Set `SUPABASE_URL` and the publishable key for the build; never set a secret key for the frontend build.
2. Apply all files under `supabase/migrations/` and deploy the four production Edge Functions.
3. Verify `config diff` has no unintended Auth changes and that signup is disabled.
4. Run `npm test`, `npm run security:check`, and `npm run check:supabase` with a temporary service-role environment variable.
5. Run `npm run publish:pages` only after the Supabase checks pass.

## Mandatory Regression Checks

- Anonymous and authenticated non-admin users cannot read any private table or call any admin resource.
- Removing the last `admins.manage` permission is rejected.
- Discord and mail failure paths retry without duplicate delivery.
- A signed decision link cannot be replayed after a decision has won.
- Uploaded images do not retain private metadata.
- The public site continues to render its embedded snapshot if Supabase is unavailable.
