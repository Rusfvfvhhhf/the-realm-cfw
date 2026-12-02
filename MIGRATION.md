# Repository Consolidation

The recommended target repository is `the-realm-cfw`, with the Pages history imported below `site/`. Do the migration on a branch and keep both old repositories read-only until the new Pages deployment is verified.

## Preserve Both Histories

This requires a fresh clone and owner permission to write branches.

```bash
git clone https://github.com/the-realm-cfw/the-realm-cfw.git realm-monorepo
cd realm-monorepo
git remote add static-site https://github.com/the-realm-cfw/the-realm-cfw.github.io.git
git fetch origin
git fetch static-site

git switch -c import-site static-site/main
git filter-repo --to-subdirectory-filter site --force

git switch -c chore/monorepo origin/main
git merge --allow-unrelated-histories import-site
```

After resolving conflicts, replace the working tree with the verified `the-realm-cfw-monorepo` contents, preserving `app/` and `site/`. Then:

```bash
git add -A
git commit -m "security: consolidate app and Pages site into one repository"
git push -u origin chore/monorepo
```

Open a pull request to `main`. After the merged workflow deploys successfully:

1. Set the main repository Pages source to **GitHub Actions**.
2. Archive the old `the-realm-cfw.github.io` repository as read-only.
3. Remove old Pages repository settings if applicable.
4. Keep the old repository visible until CDN caches and external links have moved.

## Start Without Preserving History

Create a new empty repository, initialize it from the delivered monorepo tree, and configure Pages to deploy from GitHub Actions. This is simpler, but old commits remain only in the two archived repositories.

## Verification After Migration

```bash
cd app
npm ci
npm run build
npm run security:check
npm test
npm audit --audit-level=high
```

Confirm that the Pages workflow deploys only `site/` and that all public images pass the metadata scanner.
