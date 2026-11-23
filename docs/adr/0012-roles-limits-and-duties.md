# ADR 0012 — Roles, limits and duties: the 12 core roles and their matrix, several roles with explicit denies, the Account Owner, role limits, segregation of duties, delegation, trusted devices and the platform team

- Status: Accepted (2026-11-23)
- Phase: the *(added)* scope of P1, P2 and P3 in [PHASES.md](../../PHASES.md) (decision D18) · SPEC §4.1, §14 · builds on [ADR 0003](0003-document-lifecycle.md) (approvals) and [ADR 0008](0008-treasury.md) (payment limits)

## Context

P2 was built with six predefined roles, one permission set per role, a single "owner" flag that held every permission, and a discount percentage on the role. SPEC §4.1 then grew: twelve core roles with a matrix of seven areas and five levels, package roles per sector module, external roles that take no seat, several roles per user where "an explicit deny wins over an allow", an Account Owner distinct from the General Manager (who loses subscription and billing), financial limits per role (discount, approval, cash payout), segregation of duties (warn on conflicting roles; the creator of a document does not approve it above a set amount), temporary delegation of approvals, a "who has what" review, idle sign-out, an optional device restriction for cashiers, and four platform team roles. D18 requires all of it before P11 (purchasing) and P12 (sales), which enforce the limits and the conflicts. P5–P10 already exist, so every module's screens have to be placed in the matrix, and existing tenants have to be upgraded without losing what they customised.

## Decision

### 1. The matrix as data, and how a module declares its defaults

- `SystemRoles` lists the **12 core roles** (Account Owner, General Manager, Branch Manager, Finance Manager, Accountant, Treasurer, Sales Manager, Sales Rep, Cashier, Purchasing Officer, Storekeeper, Auditor). Roles are registered as `RoleDefinition`s (`AddRoleDefinitions`): key, names, 2FA (mandatory for the five managers), an optional **module key** (package role) and an **external** flag.
- `AccessMatrix` holds the SPEC §4.1 table cell by cell: an `AccessLevel` (None, View, Execute, Approve, Full) and, for the bracketed cells, a **facet** (`AccessFacets`: invoices, collection, vouchers, receivables, payables, availability, receiving, delivery, financial, treasury, sales, purchasing, inventory, pos). Levels map to actions: View = view, print, export; Execute = + create, edit, post; Approve = + approve; Full = every action including cancel.
- A module **tags each permission resource with its area(s)** (`AddResourceAreas(ResourceArea.In(resource, area, facets...))`). A qualified cell gives its level only to the area's resources tagged with the same facet; an unqualified cell reaches every resource of the area. A resource may sit in several areas (customers and vendors belong to sales, purchasing and accounting); the role gets the union.
- `DefaultGrantResolver` derives each core role's defaults: what the matrix gives it on every tagged resource ∩ the resource's actions, **plus** the registered extras (`AddDefaultRoleGrants`: sensitive permissions, screens the matrix does not reach, decisions of earlier phases), **minus** the exclusions (`AddDefaultGrantExclusions`: the "without a permission" notes, for example the accountant neither closes periods nor edits the chart; the storekeeper neither posts nor exports a count). Owner-only permissions are never anyone else's default. Package and external roles get their extras only.
- **Every phase from P11 on** tags its resources with their areas (and the receiving, delivery or invoice facets where the matrix brackets them), and adds extras or exclusions with a comment that cites the matrix. The 12 roles then get their defaults with no further code.

Placement of the existing modules: settings screens (users, roles, companies, branches, number series, print templates, custom fields, terminology, approval rules, audit) are **Settings**; approval rules, the posting setup, periods, tax codes and setup, treasury and inventory setup, partner groups are also **Settings (financial)** for the finance manager; the ledger, partners' subledger, treasury and tax register are **Accounting and treasury** (receipts with the collection, vouchers and receivables facets; payments with vouchers and payables; cheques with vouchers, receivables and payables; the subledger with receivables and payables); items, warehouses and stock are **Inventory** with the availability facet; warehouse operations are **Inventory**; replenishment is also **Purchasing**; reports are **Reports** with the financial, treasury, sales, purchasing or inventory facet; trusted devices are **Point of sale**. The cashier keeps no treasury screens (the matrix says "—"; P13 moves its cash through the shift contract); a box clerk is a custom role.

### 2. Several roles: union, explicit deny, owner-only

- `RoleAssignment` (the `UserRole` of PHASES) already allowed several roles. A role's `RolePermission` rows are now **allows or denies** (`IsDenied`).
- Effective permissions (`AccessRules.Effective`): the union of the allows of the user's roles (an "everything" role contributes every permission except the owner-only ones), **minus every deny of any role**, minus the owner-only permissions. A package role counts only while its module is on.
- **Account Owner**: holds everything, owner-only permissions included, and denies on their other roles do not apply to them — a tenant can never lock itself out. Owner-only permissions (`PermissionResource.OwnerOnly`): `platform.subscription` (subscription and billing), `platform.supportAccess` (support consent), `identity.owners` (giving or taking the Account Owner role); inviting the external accountant and asking for a data restore are reserved keys (`Permissions.Owner.*`) their phases (P16, §4.9) register owner-only. No other role may hold an owner-only permission (`OWNER_ONLY_PERMISSION`).
- **General Manager**: everything except the owner-only permissions; a deny on the role still applies.
- The checker resolves once per request and caches each member's role data for a minute **per permission version**; any change of a role, its grants or denies, its limits, a user's roles, the device setting or the Account Owner bumps the tenant's version, so the next request sees it. Sensitive permissions, `[SensitiveField]`, the list engine, the table exporter, module gating (unchanged: a module's permissions need the module on) and alert recipients (`UsersWithPermissionAsync`) all read the same effective set.
- **Data scope stays per user**, not per role (SPEC §4.1 "المستخدم يشوف فروعه ومخازنه بس"): several roles never widen or narrow it.

### 3. The Account Owner migration

- The tenant's `TenantUser.IsOwner` and the catalog `Membership.IsOwner` now mirror "holds the Account Owner role" and are kept in step on every role change and invitation.
- At sign-up the owner gets the Account Owner role (only). At every start-up the seeder makes sure a tenant has one: when nobody holds the role, the user flagged as owner (else the earliest active member) receives it, keeping their other roles (the General Manager role of P2). Idempotent.
- SPEC §4.1 says "at least one per company": the company here is the customer's account (the tenant, "الشركة العميلة"). The last active Account Owner cannot lose the role, be demoted or be disabled (`LAST_ACCOUNT_OWNER`); only an account owner gives or takes the role, or changes an owner's roles or status (`OWNER_PROTECTED` otherwise); nobody disables themselves.

### 4. Upgrading existing tenants without touching what they customised

- The seeder creates missing registered roles (never touches custom roles) and records every default grant a predefined role received in `KnownRoleGrant` (role key, permission). **A default reaches a role once**: a grant the tenant removed, or a deny it added, survives every upgrade; a default added later (a new module, a revised matrix cell) still arrives.
- **Detecting "customised" on the first upgrade:** a tenant with roles but no grant history treats the defaults of the permissions it already knew (`KnownPermission`) as received — its six built roles keep exactly their grants and only new permissions reach them — while the six new roles arrive with their full defaults. Nothing is ever removed. `POST /api/roles/{id}/reset-defaults` gives a predefined role today's defaults when the tenant wants them.

### 5. Package and external roles

A `RoleDefinition` with a module key is listed, assignable and in force only while the module is on (`ROLE_MODULE_DISABLED` otherwise); with `IsExternal` its holders take no seat: a member whose roles are all external is `MembershipKind.External` (tenant and catalog), invitations and acceptances skip the seat check, and giving such a member an internal role needs a seat again. Only phases register them (a tenant cannot create an external role, which would bypass the plan's limit). No package role is seeded yet: installment collector (P20), project manager (P27A), site engineer (P28), leasing officer (P29), service reception and technician (P30), optometrist and workshop technician (P31), production officer (P32), HR officer (P32A), student affairs officer (P32B), doctor and receptionist (P39), waiter and kitchen (P40), dispatcher and driver (P40A); external: external accountant (P16), portal users (P23), property owner (P29).

### 6. Role limits

- `RoleLimit (RoleId, Kind, Amount)`, kinds `discount` (percent), `approval` and `cashPayout` (base currency). **No row = the role sets no limit; a row with a null amount = explicitly unlimited.** The old `Role.MaxDiscountPercent` column moved into the discount row (the API keeps the field).
- With several roles **the most permissive applies**: unlimited if any role is explicitly unlimited, else the largest amount of the roles that set one; a limit binds only when one of the user's roles sets it (a storekeeper role without a discount limit never widens a sales rep's 5%). Account owners, "everything" roles and the system are unlimited; support sessions have zero limits. Seeded roles carry no amounts (they depend on the company); the finance manager is seeded explicitly unlimited for approvals and cash payouts.
- Contract `IRoleLimits.ForUserAsync / ForCurrentUserAsync` → `UserLimits(MaxDiscountPercent, ApprovalLimit, CashPayoutLimit)` with `AllowsDiscount / AllowsApproval / AllowsCashPayout`. Enforced now by the approval engine (§8) and the treasury (§7); P12 enforces discounts.

### 7. Cash payouts (P7)

`TreasuryAccess.DemandAsync` applies two limits on a payment and the lower binds: the account's own limit for the user (account currency, every payment, as in ADR 0008) and the role's cash payout limit (base currency) on a **cash payment out of a cash box** made through `ITreasuryPostings.PrepareAsync` (vouchers, expenses, custody advances, P11–P13). Transfers between the company's own boxes and banks are not payouts. Both refuse with `TR_PAYMENT_LIMIT`, `details.source` = `account` or `role`.

### 8. Approvals (P3): limits, the creator rule, delegation

- An approval request stores **`AmountBase`** (the document's `amountBase` fact, else its `amount`, which modules give in base currency) and the document's creator.
- **Approval limit:** an approver may approve only within their limit (`APPROVAL_LIMIT_EXCEEDED`, details limit and amount); rejecting stays open. When a step is activated (submit, or the previous step approved) and **none of its approvers may approve the amount**, the step goes at once to a higher approver — the step's escalation user if they may, else the first active account owner who may — with `escalationReason = approval-limit`; the escalation job applies the same rule to older steps. A step with no approver at all keeps waiting for the job (unchanged).
- **Creator rule:** tenant setting `CreatorApprovalLimit` (`/api/approval-settings`, null = off): above it, neither the document's creator nor its requester approves it (`CREATOR_CANNOT_APPROVE`), for every document type; the step reroutes like a limit when nobody else on it may. The per-rule `AllowSelfApproval` keeps working. A document no approval rule matches is still approved automatically at submit: a tenant that wants a second pair of eyes adds an `amount >` rule.
- **Temporary delegation** (`ApprovalDelegation`: from, to, start, end, optional document type, reason, revoked): during the period the delegate may decide every step the delegator could, pending and new ones; it ends by itself at its end (no job). The delegate acts with the delegator's authority for the document type's approve permission and branch scope, but **their own approval limit and the creator rule apply**; a rule without self-approval also stops a delegate standing in for the requester. The step records `DecidedBy` = delegate and `OnBehalfOfUserId` = approver, and the timeline carries it. Notifications of a step go to its approvers and their active delegates (each with their own email link); a new delegation notifies the delegate of what already waits; email links keep working (a delegate's link stops when the delegation ends). The delegator keeps their own right. Anyone delegates their own approvals; delegating someone else's needs `core.approvalRules.edit`.

### 9. Segregation of duties

`RoleConflictRule (PermissionA, PermissionB, names, active, system key)` per tenant, seeded with **creating a purchase order × paying the vendor** as `pu.orders.create` × `tr.payments.post`. A rule naming a permission no module registered yet is **dormant** (listed with `isDormant` and `unknownPermissions`) and wakes when P11 registers `pu.orders`; rules created through the API must name existing permissions. Holding both permissions of an active rule gives a **warning, never a block**: in the response of a role save (the role's own grants), of an invitation and of every user-role change, and in the access review (account owners excluded: they hold everything by definition). `IDutyConflicts` lets P11 decide document-level enforcement (the person who created a purchase order does not pay its vendor).

### 10. Access review and audit

`GET /api/access/review` (and `/export?format=xlsx|pdf`): every member with roles (in force or not), effective permissions, denies, scope and branch codes, sensitive permissions, effective limits, the device restriction, 2FA, and conflicts; plus the conflict rules. Every change of a role, its grants or denies, its limits, a user's roles, scope or device restriction, a conflict rule, the security settings, a device, a delegation and the approval settings writes a **readable summary audit entry** (`RoleChanged`, `UserRolesChanged`, `RoleLimitsChanged`, `UserScopeChanged`…) besides the row-level entries the interceptor writes; roles, grants, limits, rules, settings and delegations are also temporal tables.

### 11. Field-level hiding: purchase price and margin

`sensitive.viewPurchasePrice` and `sensitive.viewMargin` join `sensitive.viewCost` (read-only sensitive permissions). The vendor's last purchase price (P9) now follows "view purchase price" (shown and written). `ExportColumn` has a `SensitivePermission`: the table exporter drops such columns for users without it, so computed report exports cannot leak what the JSON hides (the list engine already did). The Samples module shows the margin (DTO, list column, line export) as the pattern for P11 and P12.

### 12. Sessions: idle sign-out and trusted devices

- **Idle sign-out:** `AccessSettings.IdleTimeoutMinutes` (5–1440, null = off), exposed in `/api/me` (`security.idleTimeoutMinutes`) for the frontend's own timer. Server side, activity is the session's `LastSeenAt` (refreshes and requests, recorded every minute when the setting is on): an idle session cannot be refreshed (`SESSION_IDLE`, the session ends) and its access token stops working.
- **Trusted devices** (`TrustedDevice` per branch): a manager registers a device (`identity.devices`, POS area); the server issues a key once, the device keeps it and sends it at sign-in, refresh and tenant switch (`deviceKey`, or the `X-Device-Key` header). The restriction applies when the user's own setting says so, else when any of their roles requires it (`Role.RequiresTrustedDevice`); never to an account owner. Then the key must belong to an active device of a branch in the user's scope, and a refresh must come from the session's device; otherwise `DEVICE_NOT_TRUSTED` (403, `details.reason`). The session records its device; revoking the device ends those sessions. P13 reads it through `ITrustedDevices.CurrentAsync`.

### 13. The platform team (P1)

Staff accounts carry **platform roles** (`User.PlatformRoles`: admin, support, billing, partners; old admins migrated to admin) in the token (`prl`), checked by `[PlatformRole(...)]`. Admin: tenants, subscriptions, plans, suspension, staff, support sessions. Support: tenant list and support sessions only — through the owner's consented, time-limited grant, **read-only unless the grant allows changes** (read-only = view, print, export and the "view" sensitive permissions; never the owner-only ones; zero limits). Finance and billing: tenant list and detail, subscriptions, plans (read); no support session, so no tenant data. Partner manager: `GET /api/platform/partner-overview` (tenant counts by plan and subscription status, no names) until P16 brings partners. **Two-factor sign-in is mandatory for every platform account.** Shared accounts are a policy (one account per person), not enforceable in code.

## Consequences

- P11–P54 place each new screen in the matrix with one `AddResourceAreas` call and get sensible defaults for all 12 roles; tests compare a new tenant's roles with `DefaultGrantResolver`.
- Existing tenants gain the Account Owner and the six roles at the next start-up; their six built roles do not move to the matrix by themselves (`reset-defaults` does it on request); the cashier of an existing tenant keeps its treasury grants.
- `PUT /api/users/{id}/roles` now answers 200 with the roles and the warnings (it answered 204).
- Approval limits make a large document wait for an owner when no approver may approve it; tenants set the amounts on their roles.
- The checker computes from cached role data on every request; with several hundred permissions and a few roles per user this stays well under a millisecond.

## Sources

- SPEC §4.1, §4.3, §4.9, §4.11, §14; PHASES P1, P2, P3 and decision D18.
- Microsoft Dynamics 365 Business Central, "Assign permissions to users and groups" (permission sets, exclusions): https://learn.microsoft.com/dynamics365/business-central/ui-define-granular-permissions
- Odoo 17, "Access rights" and "Approvals" (delegation): https://www.odoo.com/documentation/17.0/applications/general/users/access_rights.html
- NIST SP 800-53 Rev. 5, AC-5 (separation of duties) and AC-12 (session termination).
