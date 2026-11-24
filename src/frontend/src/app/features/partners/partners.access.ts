/**
 * P6 Customers and vendors (ADR 0007): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/PartnersModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(PARTNERS.partners, 'view')   // 'bp.partners.view'
 * ```
 */
export const PARTNERS_MODULE = 'partners';

export const PARTNERS = {
  partners: 'bp.partners',
  setup: 'bp.setup',
  ledger: 'bp.ledger',
  settlements: 'bp.settlements',
  reports: 'bp.reports',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const PARTNERS_SENSITIVE = {
  exceedCreditLimit: 'sensitive.exceedCreditLimit',
} as const;

/** Who may open the module's home: any of these. */
export const PARTNERS_HOME: readonly string[] = ['bp.partners.view', 'bp.reports.view'];
