# ADR 0002 — Hosting and CI

- Status: Accepted (2026-11-24). The CI part was accepted on 2026-11-22.
- Decision: D2 in [PHASES.md](../../PHASES.md) · builds on [ADR 0001](0001-tenancy-database-per-tenant.md) (one database per tenant) · research of 2026-11-24

## Context

Makhazin's tenants are companies in Egypt and Saudi Arabia, each with its own SQL Server database (ADR 0001). Where their data may live is set by law, not by preference.

**Saudi Arabia**

- **ZATCA (the deciding rule).** The VAT records guideline §8.3.1, citing the **VAT Implementing Regulations Art. 66(3)**: *"where the taxable person is resident in the Kingdom, the computer or server must be located within the Kingdom."* ([Guideline for Tax Invoicing and Records under VAT Provisions](https://zatca.gov.sa/en/HelpCenter/guidelines/Documents/Guideline-for-Tax-Invoicing-and-Records-under-VAT-Provisions.pdf)). The e-invoicing guideline §5.5 also requires direct access for ZATCA and the stamping key held non-exportable in a software or hardware key vault.
- **PDPL.** A transfer abroad is allowed only for listed purposes, to an adequate destination or with safeguards (Saudi standard contractual clauses, binding common rules, a certificate) plus a risk assessment. SDAIA has published no adequacy list. Draft amendments (consultation October–November 2026) would add a duty to store data in the Kingdom; they are not adopted.
- **NCA Cloud Cybersecurity Controls (CCC-2:2024)** bind government bodies and critical national infrastructure only; SME customers are out of scope.
- So Saudi tenants are hosted in the Kingdom.

**Egypt**

- **Law 151/2020 Art. 14.** A transfer abroad needs a destination with protection at least equal to Egypt's, and a licence from the Personal Data Protection Center (PDPC).
- **Executive Regulations** (Ministerial Decision 816/2025, made public in December 2025): a one-year grace period, so enforcement starts around November 2026 (or the end of 2026). The transfer licence application gives the destination and storage locations, the security measures, the data categories and the retention. The fee is 50% of the controller licence fee and the review takes 90 working days. Processors need their own licence.
- **ETA / Law 206/2020:** the books must be kept and open to inspection; no server-location clause was found.
- So hosting abroad is allowed with a PDPC licence and a registered DPO. Apply early.

**Regions (late November 2026)**

| Provider | Saudi Arabia | Near Egypt | Notes |
| --- | --- | --- | --- |
| **Azure** | **Saudi Arabia East** (Dammam): "preview" in the regions list, GA announced for November 2026; retail prices from 1 November for SQL Database, App Service, Key Vault, Storage, Monitor and Redis; none for Container Apps or Azure SignalR; **no paired region** | UAE North, Qatar Central (live) | Managed SQL Server in both |
| AWS | Saudi region planned for December 2026 | Bahrain, UAE (live) | RDS SQL Server: about $590 (single AZ) to $2,000 (Multi-AZ) a month for ~50 tenants; Multi-AZ allows at most 50 databases per instance |
| GCP | Dammam, only for customers billed in the Kingdom (through CNTXT) | Doha (live) | |
| Oracle | Jeddah, Riyadh (live) | | No managed SQL Server |
| Egypt | | No hyperscaler region (Huawei Cloud Cairo exists) | |

## Decision

**Azure, one identical "stamp" per region.**

- **Egyptian tenants: UAE North**, under a PDPC cross-border transfer licence. An EU region is the fallback if the licence names one.
- **Saudi tenants: Saudi Arabia East**, because of Art. 66(3). The Saudi stamp is deployed **when the first Saudi tenant signs**, after confirming that Azure SQL and App Service are GA there. **Saudi tenants are never parked in the UAE**, not even "until the Saudi stamp exists".

Why Azure: it is the only provider with a managed SQL Server (our engine, ADR 0001) both in the Kingdom and next to Egypt; a Standard elastic pool of 100 eDTU (100 GB, up to 200 databases) costs about **$290 a month, the same in UAE North and Saudi Arabia East**, against $450 for a 2-vCore General Purpose pool and $590–2,000 for RDS; and one template deploys both stamps.

### 1. The stamp

One resource group per stamp, one Bicep template for every stamp ([infra/main.bicep](../../infra/main.bicep), parameters [uae-north](../../infra/uae-north.bicepparam) and [ksa-east](../../infra/ksa-east.bicepparam)):

| Resource | Setting | Why |
| --- | --- | --- |
| App Service plan | Premium v3 **P1v3**, Linux, 1 instance | Hosts the API container; zone-capable, WebSockets |
| Web App | the `makhazin-api` container from the stamp's ACR, **system-assigned managed identity**, HTTPS only, FTP and basic publishing off, health check `/health`, always on | The API **and the PWA** (one origin, §5) and Hangfire |
| Azure SQL logical server | **Entra ID only** (an admin group; no SQL logins), TLS 1.2 | Tenant isolation stays physical (ADR 0001) |
| Elastic pool | **Standard, 100 eDTU**, 100 GB | Every tenant database, created by the API (`Tenancy:ElasticPool`) |
| Catalog database | `Makhazin_Platform` in the pool, 14 days PITR | Tenants, users, plans, **Hangfire** (§6) |
| Backups | **Local or Zone redundancy, never Geo** (catalog by the template, tenant databases by `Tenancy:BackupStorageRedundancy`) | Saudi Arabia East has no paired region; backups stay in the region |
| Storage account | StorageV2, **LRS or ZRS**, no public blobs, **no shared keys** (identity only), soft delete 14 days | Containers `files` (attachments, generated files) and `dataprotection` (the key ring) |
| Key Vault | **RBAC**, soft delete, purge protection; key `dataprotection` (RSA 2048) | Secrets of the configuration, the key that wraps the Data Protection key ring; later the ZATCA stamping keys (Saudi stamp, P45) |
| Log Analytics + Application Insights | one workspace per stamp, 30 days | Logs and telemetry stay in the region, personal data scrubbed (§7) |
| Container Registry | Basic, admin user off (or an existing one) | The image the stamp runs (AcrPull by the identity) |
| Azure Cache for Redis | **optional** (`deployRedis`), Standard C1 | The SignalR backplane, when the Web App runs more than one instance |
| Communication Services Email | **optional** (`deployEmail`, on by default), an Azure-managed sender domain, data location **UAE** | Email sending (§8) |

Role assignments of the API's identity: **AcrPull** (registry), **Storage Blob Data Contributor** (storage), **Key Vault Secrets User** and **Key Vault Crypto User** (vault). Its SQL rights are granted in T-SQL by the Entra admin (operator checklist). The Redis and Communication Services connection strings are written into the stamp's Key Vault by the deployment (`Redis--ConnectionString`, `Email--Acs--ConnectionString`); the template holds no secret.

The SQL server allows Azure services through its firewall (`AllowAllWindowsAzureIps`) with Entra-only sign-in; private endpoints are deferred.

### 2. Region pinning

- **`Tenant.Region`** in the catalog (migration `TenantRegion`), set at sign-up from the company's country through **`Hosting:CountryRegions`** (`EG` → `uae-north`, `SA` → `ksa-east`): keys from configuration, not code. Tenants created before regions are pinned from their country at the next start-up (`TenantRegionTask`). The region changes only through the move runbook (§10).
- **A stamp knows its region** (`Hosting:Region`) and **serves only that region's tenants**:
  - a request whose tenant (token `tid`, `X-Tenant` header or subdomain) is pinned elsewhere gets **409 `TENANT_IN_OTHER_REGION`** with `details: { region, url }`, the URL from **`Hosting:Regions:{key}:Url`**;
  - so does a sign-in that names such a tenant, or a user whose only tenants are elsewhere, and a tenant switch;
  - a sign-up whose country belongs to another region gets **409 `SIGNUP_IN_OTHER_REGION`** with the same details;
  - background jobs (`ITenantStore.ListActiveAsync`), the start-up upgrade and provisioning skip or refuse other regions' tenants, so a stamp never creates or touches a database that is not its region's.
- **Development serves every region**: `Hosting:Region` empty or `*` (the default). The local setup, `docker compose` and the tests run unchanged.
- **Provisioning** creates tenant databases on the stamp's own server: the catalog's server, or `Tenancy:ConnectionTemplate`; on Azure, in the stamp's pool (`CREATE DATABASE … (SERVICE_OBJECTIVE = ELASTIC_POOL(name = …)) WITH BACKUP_STORAGE_REDUNDANCY = 'LOCAL'`, then the migrations).
- The answers name the right URL, so a **thin global directory** (slug or login → regional URL) can be added later without changing the stamps. ZATCA workers will run only on the Saudi stamp and ETA workers only on the Egyptian one (P44, P45: a stamp only ever sees its own region's tenants).

### 3. Configuration

Each cloud setting is switched on only when it is set; local development is unchanged.

| Key | Effect | On the stamp |
| --- | --- | --- |
| `Hosting:Region` | The region this stamp serves; empty or `*` = every region | `uae-north` / `ksa-east` |
| `Hosting:CountryRegions:{EG,SA}` | Country → region (in `appsettings.json`) | — |
| `Hosting:Regions:{key}:Url` | The public URL of a region's stamp (in `appsettings.json`: `https://eg.makhazin.app`, `https://sa.makhazin.app`) | — |
| `Tenancy:ElasticPool` | Create tenant databases in this Azure SQL pool | `tenants` |
| `Tenancy:BackupStorageRedundancy` | `Local` (default) or `Zone`; anything else stops the provisioning | as the template |
| `Azure:Credential` | `ManagedIdentity` on Azure; else the developer chain (`az login`) | `ManagedIdentity` |
| `Azure:ManagedIdentityClientId` | A user-assigned identity instead of the system one | — |
| `KeyVault:Uri` | Secrets from Key Vault as configuration (`Jwt--SigningKey` → `Jwt:SigningKey`) | the vault |
| `DataProtection:BlobUri`, `DataProtection:KeyVaultKeyId` | The key ring in a blob, wrapped by a Key Vault key; else `DataProtection:KeysPath` / `App_Data/keys` | the blob and key |
| `Storage:Provider` | `Local` (default) or `AzureBlob` | `AzureBlob` |
| `Storage:Blob:ServiceUri`, `:Container`, `:ConnectionString` | The blob container (identity), or a connection string (Azurite) | the account, `files` |
| `Redis:ConnectionString` | The SignalR backplane (StackExchange.Redis) | from Key Vault, when deployed |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` (or `AzureMonitor:ConnectionString`) | Azure Monitor through OpenTelemetry | Application Insights |
| `Email:Mode` | `Pickup` (default), `Smtp` or **`Acs`** | `Acs` |
| `Email:Acs:Endpoint` / `Email:Acs:ConnectionString`, `Email:From` | Communication Services (identity, or the Key Vault secret) and the sender | from Key Vault |
| `Pdf:License` | QuestPDF licence ([ADR 0005](0005-pdf-and-excel-libraries.md)) | `Community` |
| `ASPNETCORE_FORWARDEDHEADERS_ENABLED` | Client IPs from App Service's front ends (rate limits, audit) | `true` |

Secrets never sit in a file or an app setting: the JWT signing key is a Key Vault secret; SQL uses `Authentication=Active Directory Managed Identity`; Blob Storage, Key Vault and the Data Protection key use the managed identity.

### 4. Containers

- **[deploy/api.Dockerfile](../../deploy/api.Dockerfile)** (built from the repository root): the Angular production build (Node 24), the API's Release publish (.NET 10 SDK), then the ASP.NET Core 10 runtime image running as the **non-root** `app` user on port 8080, with `libfontconfig1` for QuestPDF's Skia library (the Arabic and Latin fonts are embedded in the Workspace module and system fonts are off, so PDFs match Windows) and a **health check** on `/health`.
- **[docker-compose.yml](../../docker-compose.yml)**: SQL Server 2022 and the image, for a local production-like run (passwords from a local `.env`, never committed).
- **[.dockerignore](../../.dockerignore)** keeps the context to the sources.

### 5. The PWA from the API's origin

The image carries the PWA build in `wwwroot`. The API serves its files and answers every other non-API path with `index.html` (`/api`, `/hubs`, `/health`, `/openapi` keep their own answers). Hashed bundles are cached for a year; `index.html`, the service worker and the manifest are never cached. One origin per stamp means no CORS, one host name (`eg.` / `sa.`), WebSockets straight to the API, and client IPs that reach the rate limiter without a proxy hop. Without `wwwroot/index.html` (development, the tests) nothing changes. A separate static host is not needed: Static Web Apps serves from a global CDN and has no region in the Kingdom.

### 6. Hangfire

Hangfire stores its jobs in the **catalog database** of the stamp (schema `hangfire`), never in a tenant database; the Web App runs its server. One catalog per stamp means one queue per region: a stamp's recurring jobs walk only its own region's tenants.

### 7. Telemetry and personal data

- Traces and metrics go to the stamp's Application Insights (Azure Monitor OpenTelemetry distro) when its connection string is set; the existing OTLP exporter stays for `OpenTelemetry:Endpoint`.
- **Scrubbed**: request bodies are never collected; the query string and full URL of every request span are dropped (SignalR access tokens, emails, search terms); exceptions are not recorded on spans; health probes are not traced; IP masking stays on.
- Logs (Serilog) go to the console and from there to the stamp's Log Analytics (console, app and platform logs). App Service's HTTP logs are not collected, because they record query strings.

### 8. Email

`Email:Mode = Acs` sends through Azure Communication Services Email with an Azure-managed sender domain (a custom domain with SPF and DKIM is an operator step). Its data location can be the UAE but not the Kingdom, so **email to Saudi tenants stays minimal**: sign-in, invitation and approval messages carry links, not documents; sending documents as links (share links) rather than PDF attachments from the Saudi stamp is a product decision left open.

### 9. CI/CD

- **CI** (unchanged): GitHub Actions on every push and pull request: backend build and tests against SQL Server in a container; frontend lint, unit tests, build and the Playwright tests.
- **Deploy** (`deploy` job in [ci.yml](../../.github/workflows/ci.yml), replacing the placeholder `deploy-test`): on a push to `main`, per stamp, it signs in with **OIDC** (`azure/login`, a federated credential; no secret), builds and pushes the image to the stamp's registry tagged with the commit, deploys the Bicep template with the stamp's parameter file, and waits for `/health`.
- It is **off until configured**: it runs only when the repository variable `AZURE_DEPLOY` is `true`. The stamps are the repository variable `AZURE_STAMPS` (`["uae-north"]` by default); each stamp is a **GitHub environment** named after its region key, with its variables.

### 10. Runbooks

**Export or move one tenant (bacpac).** No tool; done by an operator who is a member of both stamps' SQL admin group:

1. Announce a window; **suspend** the tenant on the source stamp (platform console) so nothing writes; wait for running jobs.
2. **Export** the database with Entra sign-in (shared keys are off on the stamp's storage):
   `SqlPackage /Action:Export /SourceServerName:<source>.database.windows.net /SourceDatabaseName:Makhazin_T_<id> /UniversalAuthentication:True /TargetFile:Makhazin_T_<id>.bacpac`
3. **Copy the files**: `azcopy login`, then `azcopy copy "https://<source>.blob.core.windows.net/files/<id>/*" "https://<target>.blob.core.windows.net/files/<id>/" --recursive` (storage keys are the same form on disk and in blobs, so a disk-to-blob move is the same copy).
4. **Create** the empty database in the target pool (`CREATE DATABASE [Makhazin_T_<id>] (SERVICE_OBJECTIVE = ELASTIC_POOL(name = [tenants])) WITH BACKUP_STORAGE_REDUNDANCY = 'LOCAL'`) and **import**: `SqlPackage /Action:Import /TargetServerName:<target>.database.windows.net /TargetDatabaseName:Makhazin_T_<id> /UniversalAuthentication:True /SourceFile:Makhazin_T_<id>.bacpac`.
5. **Catalog**: copy the tenant's rows to the target catalog (`platform.Tenants` with the new `Region`, `platform.Subscriptions`, `identity.Memberships`, and the `identity` user rows of its members who are not there yet), then start the target API once (the start-up upgrade migrates and seeds it).
6. On the **source** catalog set the tenant's `Region` to the target's key: its users are sent to the target URL from then on. Keep the source database and blobs for the agreed retention, then drop them.
7. Verify on the target: sign-in, the trial balance, the stock valuation and the subledger reconciliation reports; then lift the suspension there.
8. Data Protection keys differ per stamp: users sign in again, and approval email links and share links issued before the move must be sent again.

A single tenant restored to a point in time (SPEC §4.9) uses the database's own PITR (`az sql db restore` to a new name, then swap names or point `ConnectionStringOverride` at it).

### 11. Cost sketch (list prices, per stamp per month, about 50 small tenants)

| Item | About |
| --- | --- |
| Azure SQL Standard elastic pool, 100 eDTU | $290 |
| App Service P1v3 Linux, one instance | $120–150 |
| Log Analytics + Application Insights (a few GB) | $10–30 |
| Storage (LRS), Key Vault, Container Registry Basic | $10–15 |
| Communication Services Email | cents per thousand emails |
| **Total** | **≈ $450–500** |
| Optional Redis Standard C1 (second instance) | + ≈ $100, plus a second P1v3 |

The Saudi stamp costs about the same and is created only when needed. Prices are list prices to check in the Azure pricing calculator before ordering.

## Deferred (deliberately)

- **The global directory** (slug or login → regional URL, one sign-in page): the stamps already answer with the right URL.
- **The Saudi stamp**, until the first Saudi tenant signs.
- **Container Apps**: no prices in Saudi Arabia East yet; App Service runs the same image.
- **Private endpoints and a VNet** for SQL, Storage and Key Vault (Entra-only SQL and identity-only storage meanwhile).
- **More than one instance per stamp**: the Redis backplane is ready, but the in-memory caches (sessions, permissions, tenants) must move to a shared cache first (README, scale-out).
- **A tenant move tool**: the bacpac runbook above.
- **Disaster recovery across regions**: none for the Saudi stamp (no paired region, and the data must stay in the Kingdom); zone-redundant backups and storage are the option where the region has zones.
- **Azure Cache for Redis or Azure Managed Redis**: check which one the region offers when enabling `deployRedis`.

## Operator checklist (outside the code)

1. **Create the Azure subscription** and one resource group per stamp in its region (UAE North now; Saudi Arabia East later). Request quota for App Service Premium v3 and SQL DTUs in both regions; set budget alerts.
2. **Confirm GA of Saudi Arabia East** for Azure SQL Database, App Service, Key Vault, Storage and Monitor before deploying the Saudi stamp.
3. **Egypt: apply for the PDPC cross-border transfer licence** (destination UAE North; the storage locations, security measures, data categories and retention of this ADR) and **register a DPO**. Allow 90 working days; check whether Microsoft as processor needs its own licence.
4. **Prepare the DPA** (Makhazin with each tenant) and **the record of processing**, listing the hosting locations: UAE North (Egyptian tenants), Saudi Arabia East (Saudi tenants), Communication Services email data in the UAE, Application Insights and logs in each stamp's region.
5. **Create the Entra group** that administers the SQL servers, then **deploy each stamp once by hand** (`az deployment group create --resource-group <rg> --parameters infra/uae-north.bicepparam`, with `SQL_ADMIN_GROUP_NAME` and `SQL_ADMIN_GROUP_OBJECT_ID` set).
6. **Grant the API's identity its SQL rights** (as a member of the admin group; the identity's name is the Web App's name, output `apiName`):
   - in `master`: `CREATE USER [<apiName>] FROM EXTERNAL PROVIDER; ALTER ROLE dbmanager ADD MEMBER [<apiName>];`
   - in `Makhazin_Platform`: `CREATE USER [<apiName>] FROM EXTERNAL PROVIDER; ALTER ROLE db_owner ADD MEMBER [<apiName>];`
   (it owns every tenant database it creates.)
7. **Add the JWT signing key** to each stamp's vault (you need Key Vault Secrets Officer): `az keyvault secret set --vault-name <keyVaultName> --name Jwt--SigningKey --value <48 random bytes, base64>`.
8. **Set up OIDC and the GitHub environments**: an Entra app registration (or user-assigned identity) per stamp with a federated credential for `repo:<owner>/<repo>:environment:uae-north` (and `ksa-east`), holding Contributor and User Access Administrator (or Owner) on the stamp's resource group and AcrPush on its registry. In GitHub, create the environments `uae-north` and `ksa-east` (required reviewers for production) with the variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `AZURE_ACR_NAME` (output `containerRegistryLoginServer` without `.azurecr.io`), `MAKHAZIN_PUBLIC_HOST`, `SQL_ADMIN_GROUP_NAME`, `SQL_ADMIN_GROUP_OBJECT_ID` (and `MAKHAZIN_ENVIRONMENT` if not `prod`). Then set the repository variables `AZURE_STAMPS` (`["uae-north"]`) and `AZURE_DEPLOY` = `true`.
9. **Point DNS at the stamps**: `eg.` (and later `sa.`) as a CNAME to the Web App's default host name plus the `asuid` TXT record, then add the custom domain and an App Service managed certificate. If the names differ from `eg.makhazin.app` / `sa.makhazin.app`, change `Hosting:Regions:*:Url` in `appsettings.json` and `MAKHAZIN_PUBLIC_HOST`.
10. **Email**: add a custom sender domain to Communication Services (SPF, DKIM) and request a production sending quota; the Azure-managed domain is for testing.
11. **First platform administrator** of each stamp: run `seed-platform-admin` from a workstation against the stamp's catalog (`ConnectionStrings__Platform` with `Authentication=Active Directory Default`, signed in as a member of the SQL admin group).

## Consequences

- Every byte of a tenant's data stays in its region: database, backups, files, keys, logs and telemetry; only Communication Services email data of the Saudi stamp sits in the UAE.
- The code stays host-agnostic: everything Azure is behind configuration (`IFileStorage`, `IEmailSender`, Data Protection, the configuration providers), and SQL Server on premises (SPEC §3) still works with the defaults.
- P0's exit criterion "the pipeline deploys to the test environment automatically" closes once the operator checklist is done and `AZURE_DEPLOY` is on.
