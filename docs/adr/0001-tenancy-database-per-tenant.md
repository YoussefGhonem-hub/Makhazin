# ADR 0001 — One database per tenant

- Status: Accepted (2026-11-22)
- Decision: D1 in [PHASES.md](../../PHASES.md)

## Context

SPEC §3 lets us choose a shared database with `tenant_id` + Row-Level Security, or one database per tenant. Two other SPEC requirements only work with separate databases:

- §3: the on-premise local server edition.
- §4.9: restoring one customer to a point in time without touching the others.

## Decision

- **Catalog database** (`Makhazin_Platform`), shared by everyone:
  - tenants, plans and subscriptions (`platform` schema);
  - global user accounts, memberships, sessions and invitations (`identity` schema);
  - Hangfire jobs (`hangfire` schema).
- **One database per tenant** (`Makhazin_T_<tenant id>`): all business data. Each module owns its own schema (`org`, `access`, `core`, `ws`, …) and its own EF Core migrations history table.
- **Users are global.** One sign-in can belong to several tenants, which the accountant portal (P16) needs. Roles, permissions and data scope are stored per tenant, in the tenant database.
- **The access token carries the tenant (`tid`).** Every tenant-scoped request resolves its database from that claim. Anonymous requests may name a tenant with the `X-Tenant` header or a subdomain.
- **One shared SQL connection per request scope** (`TenantDatabase`). All module DbContexts of a request share it, so posting one document can write to several schemas in a single transaction (rule R4).
- **A tenant can be moved to its own server** by setting a connection-string override on its catalog row.
- **One catalog per regional stamp** ([ADR 0002](0002-hosting-and-ci.md)): every tenant row carries the region it is pinned to, and a stamp serves, migrates and runs jobs for its own region's tenants only; their databases live in the stamp's elastic pool.

## Consequences

- Isolation is physical. Automated tests still check that a token for tenant A can never reach tenant B.
- Migrations run per tenant: at start-up (`Tenancy:MigrateOnStartup`) and with the `migrate` command.
- Cross-tenant reporting (platform admin) reads the catalog only.
