/**
 * P8 Tax engine (ADR 0009): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/TaxModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(TAX.codes, 'view')   // 'tax.codes.view'
 * ```
 */
export const TAX_MODULE = 'tax';

export const TAX = {
  codes: 'tax.codes',
  categories: 'tax.categories',
  setup: 'tax.setup',
  register: 'tax.register',
  reports: 'tax.reports',
} as const;

/** The entity types of the module (custom fields, timeline, recycle bin). */
export const TAX_ENTITIES = {
  code: 'tax.code',
  category: 'tax.category',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const TAX_SENSITIVE = {
  overrideLineTax: 'sensitive.overrideLineTax',
} as const;

/** Who may open the module's home: any of these. */
export const TAX_HOME: readonly string[] = ['tax.codes.view', 'tax.categories.view', 'tax.setup.view', 'tax.register.view', 'tax.reports.view'];

/** Who may open the module's settings: any of these. */
export const TAX_SETTINGS: readonly string[] = ['tax.setup.view'];
