# The Realm Cfw Monorepo

This repository contains both deliverables:

- `app/` - Node.js server, admin dashboard, SQLite storage, uploads, outbox, tests, and source assets.
- `site/` - the generated static GitHub Pages deployment.
- `.github/workflows/security.yml` - application tests plus public-media metadata scanning.
- `.github/workflows/pages.yml` - deploys `site/` to `https://the-realm-cfw.github.io/the-realm-cfw/`.
- `MIGRATION.md` - how to consolidate the two historical GitHub repositories safely.

Before deploying:

```bash
cd app
npm ci
npm run build
npm run security:check
npm test
```

No default administrator password exists. Set a strong `ADMIN_PASSWORD` for initialization and follow [app/SECURITY.md](app/SECURITY.md) for external deployment. GitHub Pages serves only `site/`; it cannot host the admin server or SQLite database.
