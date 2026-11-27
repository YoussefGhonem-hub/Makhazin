import type { AccessReviewUserDto } from '../../core/api/api-access.types';

/** The access review's filters (ADR 0012 §10: by module, permission, role and person). */
export interface ReviewFilters {
  /** Members holding at least one permission of this module. */
  module: string | null;
  /** Members holding this permission. */
  permission: string | null;
  /** Members holding this role (in force or not). */
  role: string | null;
  user: string | null;
  /** Members breaking a duty conflict rule. */
  conflicts: boolean;
  /** Members holding a sensitive permission. */
  sensitive: boolean;
  /** Members with an explicit deny. */
  denies: boolean;
  activeOnly: boolean;
}

/** A predicate for one review row; `moduleOf` maps a permission key to its module (from the catalog). */
export function reviewFilter(filters: ReviewFilters, moduleOf: (key: string) => string | null): (user: AccessReviewUserDto) => boolean {
  return (user) => {
    if (filters.user && user.userId !== filters.user) return false;
    if (filters.role && !user.roles.some((r) => r.id === filters.role)) return false;
    if (filters.permission && !user.permissions.includes(filters.permission)) return false;
    if (filters.module && !user.permissions.some((k) => (moduleOf(k) ?? k.split('.')[0]) === filters.module)) return false;
    if (filters.conflicts && user.conflicts.length === 0) return false;
    if (filters.sensitive && user.sensitivePermissions.length === 0) return false;
    if (filters.denies && user.denied.length === 0) return false;
    if (filters.activeOnly && !user.isActive) return false;
    return true;
  };
}
