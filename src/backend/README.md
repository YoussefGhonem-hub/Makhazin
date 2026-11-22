# Makhazin API (ASP.NET Core, .NET 10)

The backend of Makhazin.

| Topic | Where |
| --- | --- |
| Product scope | [SPEC.md](../../SPEC.md) |
| Delivery plan | [PHASES.md](../../PHASES.md) (this code covers P0–P4) |
| Architecture decisions | [docs/adr/](../../docs/adr) |

## Before the first run

1. **.NET 10 SDK** (`dotnet --version`) and a **SQL Server** you can reach. The default is the local instance `.` with Windows sign-in; change `ConnectionStrings:Platform` for another server.
2. From this folder (`src/backend/`), install the tools and set a signing key:

```bash
dotnet tool restore
dotnet user-secrets set Jwt:SigningKey "$(openssl rand -base64 48)" --project src/Makhazin.Api
```

The key is stored outside the repo. In PowerShell use `([Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48)))` instead of `openssl`.

3. Create the catalog database and a platform administrator:

```bash
dotnet run --project src/Makhazin.Api -- migrate
dotnet run --project src/Makhazin.Api -- seed-platform-admin you@example.com --name "First Last"
```

The second command prints a temporary password once. Platform administrators must set up two-factor sign-in on their first sign-in.

4. Run the API with `dotnet run --project src/Makhazin.Api`. It listens on http://localhost:5080 and serves:
   - the OpenAPI document at `/openapi/v1.json`;
   - the Scalar UI at `/scalar` (Development);
   - the Hangfire dashboard at `/hangfire` (Development, local requests only).

### Development settings

| Setting | Where things go |
| --- | --- |
| Sign-up | Uses the hidden `development` plan, which includes the Samples demo module. |
| Emails | Written as `.eml` files to `src/Makhazin.Api/App_Data/mail/`: invitations, password resets, 2FA codes, approval links. |
| Files | Stored under `src/Makhazin.Api/App_Data/files/`. |

## How it is organised

```
src/
  Makhazin.SharedKernel/       Entity base, sequential ids, ApiException + error codes, Arabic search normalization
  Makhazin.BuildingBlocks/     tenancy, shared connection + transactions, EF conventions, audit interceptor, outbox,
                               permissions, error handling, files, email, notifications contract
  Makhazin.Api/                the host: Program.cs, module list (HostSetup.Modules), commands
  Modules/<Name>/              Makhazin.Modules.<Name> (+ .Contracts): one schema and one DbContext per module
tests/
  Makhazin.UnitTests/          rules (amount in words, approvals, Arabic text, ids) and architecture tests
  Makhazin.IntegrationTests/   the real API on throwaway SQL Server databases
```

### Modules

| Module | Phase | Database | What it holds |
| --- | --- | --- | --- |
| Platform | P1 | catalog, `platform` | Tenants, plans, subscriptions, feature flags, provisioning, platform console, support access |
| Identity | P2 | catalog `identity` + tenant `access` | Accounts, sign-in with lockout and 2FA, sessions and rotating refresh tokens, invitations, roles, permission matrix, data scope |
| Organization | P1 | tenant, `org` | Companies and branches |
| Core | P3 | tenant, `core` | Audit log (append-only), outbox, number series, document lifecycle, approval engine, document links and Copy From, timeline, attachments |
| Workspace | P4 | tenant, `ws` | List engine (filters, group-by, saved filters, export), Excel import, search, custom fields, recycle bin, notifications (SignalR + email), print templates and PDFs, share links, terminology |
| Samples | P0 demo | tenant, `samples` | Sample requests and fulfilments: a demo business module that exercises everything above |

### Rules for new code

- **Tenancy:** one database per tenant ([ADR 0001](../../docs/adr/0001-tenancy-database-per-tenant.md)).
  - A tenant module's DbContext derives from `TenantDbContext` and is registered with `AddTenantDbContext<T>(schema)`.
  - All module contexts of a request share one connection (`TenantDatabase`). Wrap a multi-module write in `TenantDatabase.InTransactionAsync`, and it commits or fails together.
- **Module boundaries:** a module references only other modules' `.Contracts` ([ADR 0004](../../docs/adr/0004-module-layout.md)). `ArchitectureTests` enforce it.
- **Deny by default:**
  - Guard endpoints with `[HasPermission("resource", PermissionAction.X)]`; that also checks that the resource's module is enabled.
  - Use `[TenantMember]` for "any member of the tenant" and `[AllowAnonymous]` for public endpoints.
- **Errors:** throw `ApiException` with a code; every error is a ProblemDetails with `code`. Validation uses a FluentValidation `AbstractValidator<TRequest>` next to the request type.
- **Time:** inject `TimeProvider`. Ids come from `NewId.Next()`, the default on `Entity`.
- **Audit:** every save is audited automatically. Mark noisy entities `[NotAudited]` and secret properties `[AuditMask]`.
- **Documents:**
  - Inherit `Document`, map it with `ConfigureDocument()`, and register `AddDocumentType<TStore>(definition)`.
  - The Core module then provides `/api/documents/{type}/{id}/submit|approve|reject|post|cancel|links|approvals`, the timeline and attachments.
  - Posted documents are immutable (`PostedDocumentGuard`).
- **Lists and other services:** register `ListSource<TRow>`, `IImportDefinition`, `ISearchProvider`, `IRecyclable`, `IPrintModelProvider` and `CustomizableEntity` from `Workspace.Contracts`.
- **Hiding sensitive fields:**
  - Mark a DTO property `[SensitiveField(Permissions.Sensitive.ViewCost)]` and it disappears from the JSON for users without that permission.
  - On writes, a user who cannot see a field cannot set it either. Make the field nullable in the save request, check the permission, and keep the stored value (matched by line id), as `SampleRequestsController.Apply` does.
- **Migrations:** every context has its own history table. Add one with:

```bash
dotnet ef migrations add <Name> --project src/Modules/<M>/Makhazin.Modules.<M> --startup-project src/Modules/<M>/Makhazin.Modules.<M> \
  --context <Context> --output-dir Infrastructure/Migrations/<Folder>
```

Tenant databases are migrated at start-up (`Tenancy:MigrateOnStartup`) and by the `migrate` command.

## Tests

```bash
dotnet test tests/Makhazin.UnitTests
dotnet test tests/Makhazin.IntegrationTests   # needs SQL Server; set MAKHAZIN_TEST_SQL for another server
```

- **Integration test setup:** the tests create a throwaway catalog (`MkIt_<run>_Platform`) and one database per test tenant, and drop them at the end. Server logs of each run are kept in `%TEMP%/makhazin-it-logs/`.
- **What they cover:**
  - tenant isolation, feature flags, suspension and support access;
  - sign-in, lockout, two-factor and refresh-token reuse;
  - invitations, permissions, data scope and user limits;
  - the document lifecycle, approvals and email approval, escalation;
  - gapless numbering under 25 parallel postings, idempotent posting;
  - the append-only audit log, Copy From, attachment checks, the outbox;
  - lists and export, import, search, custom fields, the recycle bin;
  - notifications, printing, emailing and share links.

## Not done yet

- **Deployment to a test environment:** waits for the hosting decision (D2, [ADR 0002](../../docs/adr/0002-hosting-and-ci.md)). CI builds and tests on every push.
- **Scale-out:** data-protection keys are stored on disk. With more than one server they must move to shared storage, and the in-memory caches (sessions, permissions, tenants) need a shared cache.
