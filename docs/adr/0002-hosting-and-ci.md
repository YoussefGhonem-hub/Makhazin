# ADR 0002 — Hosting and CI

- Status: Partly decided (2026-11-22)
- Decision: D2 in [PHASES.md](../../PHASES.md)

## Decided

- **CI:** GitHub Actions runs on every push and pull request:
  - backend build and tests against SQL Server in a container;
  - frontend lint, unit tests and build.
- **Code stays host-agnostic:**
  - file storage behind `IFileStorage` (local disk now; Azure Blob or S3 later);
  - email behind `IEmailSender`;
  - every setting comes from configuration or environment variables.

## Open

- **Hosting target** (Azure or private servers) and data residency.
- Until it is decided, the CI pipeline has a `deploy-test` job that is skipped; it is enabled once a target exists. This keeps P0's "deploys to the test environment automatically" criterion open.
