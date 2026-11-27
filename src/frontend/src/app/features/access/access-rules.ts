import type { ConflictRuleDto, RoleLimitDto, UserLimits } from '../../core/api/api-access.types';
import type { PermissionCatalogDto, RoleDto } from '../../core/api/api-types';

/**
 * The access rules of SPEC §4.1 / ADR 0012 as pure functions, mirroring the backend's `AccessRules`
 * (Identity/Application/Access.cs), so the screens can explain *why* someone holds a permission:
 * - several roles add up (the union of their allows); an explicit deny on any role wins over every allow;
 * - the Account Owner holds everything, owner-only permissions included, and denies do not apply to them;
 *   a "grants all" role (the General Manager) holds everything except the owner-only permissions;
 * - a package role counts only while its module is on;
 * - limits: the most permissive of the roles that set one; unlimited for owners and "grants all" roles.
 */

/** The limit kinds a role can set (`RoleLimitKinds`): discount in percent, approval and cash payout in the base currency. */
export const LIMIT_KINDS = ['discount', 'approval', 'cashPayout'] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];

/** A role's stance on one limit kind: no row (not set by the role), explicitly unlimited, or an amount. */
export type LimitSetting = { mode: 'unset' } | { mode: 'unlimited' } | { mode: 'amount'; amount: number | null };

export function limitSetting(limits: readonly RoleLimitDto[] | null | undefined, kind: string): LimitSetting {
  const row = limits?.find((l) => l.kind === kind);
  if (!row) return { mode: 'unset' };
  return row.amount === null ? { mode: 'unlimited' } : { mode: 'amount', amount: row.amount };
}

/** The `limits` of a save request from the three settings (a kind left unset sends no row). */
export function limitRows(settings: Partial<Record<string, LimitSetting>>): RoleLimitDto[] {
  const rows: RoleLimitDto[] = [];
  for (const [kind, setting] of Object.entries(settings)) {
    if (!setting || setting.mode === 'unset') continue;
    rows.push({ kind, amount: setting.mode === 'unlimited' ? null : (setting.amount ?? 0) });
  }
  return rows;
}

/** What is wrong with a limit setting: an amount must be given, at least 0, and at most 100 for a discount. */
export function limitProblem(kind: string, setting: LimitSetting): 'REQUIRED' | 'OUT_OF_RANGE' | null {
  if (setting.mode !== 'amount') return null;
  if (setting.amount === null || !Number.isFinite(setting.amount)) return 'REQUIRED';
  if (setting.amount < 0 || (kind === 'discount' && setting.amount > 100)) return 'OUT_OF_RANGE';
  return null;
}

/** The permission keys of a catalog: `{resource}.{action}` for every screen action, plus the sensitive permissions. */
export function catalogKeys(catalog: PermissionCatalogDto): string[] {
  return [...catalog.resources.flatMap((r) => r.actions.map((a) => `${r.key}.${a.toLowerCase()}`)), ...catalog.sensitive.map((s) => s.key)];
}

/** The permissions only an account owner holds (subscription, support consent, giving the Account Owner role). */
export function ownerOnlyKeys(catalog: PermissionCatalogDto): Set<string> {
  return new Set([
    ...catalog.resources.filter((r) => r.ownerOnly).flatMap((r) => r.actions.map((a) => `${r.key}.${a.toLowerCase()}`)),
    ...catalog.sensitive.filter((s) => s.ownerOnly).map((s) => s.key),
  ]);
}

/** Whether a role is in force: a package role only while its module is on. */
export function inForce(role: Pick<RoleDto, 'moduleKey'>, modules: ReadonlySet<string>): boolean {
  return !role.moduleKey || modules.has(role.moduleKey);
}

/** Why a user holds (or does not hold) one permission. */
export interface PermissionSource {
  key: string;
  /** The user ends up with it. */
  granted: boolean;
  /** The roles that allow it (a "grants all" role allows everything but the owner-only permissions). */
  allowedBy: RoleDto[];
  /** The roles that deny it (an explicit deny wins over every allow). */
  deniedBy: RoleDto[];
  /** Held because the user is an account owner. */
  viaOwnership: boolean;
  /** An owner-only permission (never anyone else's). */
  ownerOnly: boolean;
}

export interface EffectiveAccess {
  /** Every permission of the catalog with its sources, in catalog order. */
  sources: Map<string, PermissionSource>;
  /** What the user holds. */
  granted: Set<string>;
  /** What an explicit deny takes away (none for an owner). */
  denied: Set<string>;
  /** Their roles in force (package roles of modules that are off are left out). */
  rolesInForce: RoleDto[];
  /** Their package roles whose module is off: they give nothing now. */
  rolesOff: RoleDto[];
  /** True for an account owner. */
  owner: boolean;
}

/**
 * The user's effective permissions with the reason for each one. `owner` is the member's own flag;
 * holding the Account Owner role counts as well.
 */
export function effectiveAccess(catalog: PermissionCatalogDto, roles: readonly RoleDto[], modules: ReadonlySet<string>, owner = false): EffectiveAccess {
  const ownerOnly = ownerOnlyKeys(catalog);
  const keys = catalogKeys(catalog);
  const rolesInForce = roles.filter((r) => inForce(r, modules));
  const rolesOff = roles.filter((r) => !inForce(r, modules));
  const holdsOwnership = owner || rolesInForce.some((r) => r.isAccountOwner);
  const sources = new Map<string, PermissionSource>();
  const granted = new Set<string>();
  const denied = new Set<string>();
  for (const key of keys) {
    const isOwnerOnly = ownerOnly.has(key);
    const allowedBy = rolesInForce.filter((r) => !r.isAccountOwner && (r.grantsAll ? !isOwnerOnly : r.permissions.includes(key)));
    const deniedBy = rolesInForce.filter((r) => !r.isAccountOwner && (r.denies ?? []).includes(key));
    let has: boolean;
    if (holdsOwnership) {
      has = true;
    } else {
      has = allowedBy.length > 0 && deniedBy.length === 0 && !isOwnerOnly;
      if (deniedBy.length > 0) denied.add(key);
    }
    if (has) granted.add(key);
    sources.set(key, { key, granted: has, allowedBy, deniedBy, viaOwnership: holdsOwnership, ownerOnly: isOwnerOnly });
  }
  return { sources, granted, denied, rolesInForce, rolesOff, owner: holdsOwnership };
}

/** Where an effective limit comes from: the role that sets the most permissive value, or why there is none. */
export interface LimitSource {
  kind: LimitKind;
  /** null = unlimited. */
  amount: number | null;
  /** `owner` / `grantsAll`: unlimited by definition; `role`: set by `role`; `none`: no role sets it (unlimited). */
  reason: 'owner' | 'grantsAll' | 'role' | 'none';
  role: RoleDto | null;
}

/** The effective limits (ADR 0012 §6: the most permissive applies), each with the role it comes from. */
export function effectiveLimits(roles: readonly RoleDto[], modules: ReadonlySet<string>, owner = false): LimitSource[] {
  const active = roles.filter((r) => inForce(r, modules));
  const holdsOwnership = owner || active.some((r) => r.isAccountOwner);
  const everything = active.find((r) => r.grantsAll && !r.isAccountOwner) ?? null;
  return LIMIT_KINDS.map((kind) => {
    if (holdsOwnership) return { kind, amount: null, reason: 'owner', role: null };
    if (everything) return { kind, amount: null, reason: 'grantsAll', role: everything };
    let best: { amount: number; role: RoleDto } | null = null;
    for (const role of active) {
      const row = role.limits?.find((l) => l.kind === kind);
      if (!row) continue;
      if (row.amount === null) return { kind, amount: null, reason: 'role', role };
      if (!best || row.amount > best.amount) best = { amount: row.amount, role };
    }
    return best ? { kind, amount: best.amount, reason: 'role', role: best.role } : { kind, amount: null, reason: 'none', role: null };
  });
}

/** The same limits as the API's `UserLimits` (for comparing with `/api/me` and the access review). */
export function asUserLimits(limits: readonly LimitSource[]): UserLimits {
  const of = (kind: LimitKind) => limits.find((l) => l.kind === kind)?.amount ?? null;
  return { maxDiscountPercent: of('discount'), approvalLimit: of('approval'), cashPayoutLimit: of('cashPayout') };
}

/**
 * The active conflict rules a set of permissions breaks (ADR 0012 §9). Dormant rules (naming a
 * permission no module registered yet) never fire.
 */
export function brokenRules(rules: readonly ConflictRuleDto[], permissions: ReadonlySet<string>): ConflictRuleDto[] {
  return rules.filter((r) => r.isActive && !r.isDormant && permissions.has(r.permissionA) && permissions.has(r.permissionB));
}

/** What a role holds by itself, for its own conflict warnings: its allows (everything for "grants all") minus its denies. */
export function roleHolds(role: Pick<RoleDto, 'grantsAll' | 'isAccountOwner' | 'permissions' | 'denies'>, catalog: PermissionCatalogDto): Set<string> {
  if (role.isAccountOwner) return new Set(catalogKeys(catalog));
  const ownerOnly = ownerOnlyKeys(catalog);
  const allows = role.grantsAll ? catalogKeys(catalog).filter((k) => !ownerOnly.has(k)) : role.permissions;
  const denies = new Set(role.denies ?? []);
  return new Set(allows.filter((k) => !denies.has(k)));
}

/** A permission key split into its screen and action (`sa.invoices.post` → `sa.invoices`, `post`). */
export function splitPermission(key: string): { resource: string; action: string } {
  const index = key.lastIndexOf('.');
  return index < 0 ? { resource: key, action: '' } : { resource: key.slice(0, index), action: key.slice(index + 1) };
}
