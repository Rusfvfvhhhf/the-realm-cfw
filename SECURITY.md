# Security Policy

Security requirements for the server, deployment invariants, mandatory regression tests, and reporting guidance are documented in [app/SECURITY.md](app/SECURITY.md).

The public Pages artifact lives in `site/`. It must contain no private runtime data, credentials, GPS data, camera serial numbers, owner metadata, XMP, or IPTC metadata. CI scans every image in `site/uploads/`.

Report vulnerabilities privately to the repository owner. Do not test against production systems, Discord webhooks, mail providers, or real applicant data.
