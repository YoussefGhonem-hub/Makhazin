/** The actions of the backend permission matrix (SPEC §4.1, `PermissionAction`). */
export type PermissionAction = 'view' | 'create' | 'edit' | 'approve' | 'post' | 'cancel' | 'print' | 'export';

/** A permission key: `perm('sa.invoices', 'post')` → `'sa.invoices.post'`. */
export function perm(resource: string, action: PermissionAction): string {
  return `${resource}.${action}`;
}

/**
 * The sensitive permissions (SPEC §4.1) that hide data, not actions. Without them the backend leaves
 * the marked fields out of its JSON (`[SensitiveField]`) and the columns out of lists and exports;
 * screens hide those columns and fields instead of showing blanks (shared/security/sensitive.ts).
 */
export const SENSITIVE = {
  viewCost: 'sensitive.viewCost',
  viewMargin: 'sensitive.viewMargin',
  viewPurchasePrice: 'sensitive.viewPurchasePrice',
  viewTreasuryBalances: 'sensitive.viewTreasuryBalances',
} as const;

export type SensitivePermission = (typeof SENSITIVE)[keyof typeof SENSITIVE];
