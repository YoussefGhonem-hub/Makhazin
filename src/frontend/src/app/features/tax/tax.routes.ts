import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import { TAX_HOME, TAX_MODULE, TAX_SETTINGS } from './tax.access';

const module = TAX_MODULE;
const guard = { canMatch: [permissionGuard] };
const form = { ...guard, canDeactivate: [unsavedChangesGuard] };

const toHome = { url: '/tax', labelKey: 'tax.title' };
const toCodes = { url: '/tax/codes', labelKey: 'tax.codes.title' };
const toCategories = { url: '/tax/categories', labelKey: 'tax.categories.title' };
const toSettings = { url: '/tax/settings', labelKey: 'tax.settings.title' };

const code = () => import('./codes/tax-code.page').then((m) => m.TaxCodePage);
const category = () => import('./categories/category.page').then((m) => m.TaxCategoryPage);

/**
 * P8 Tax engine screens, mounted lazily at /tax (app.routes.ts, behind the tenant guard). Every route
 * has its permission guard and data; forms ask before losing changes. The search opens /tax/codes/:id
 * and /tax/categories/:id (see the backend module).
 */
export const TAX_ROUTES: Routes = [
  { path: '', pathMatch: 'full', ...guard, data: { anyOf: TAX_HOME, module, titleKey: 'tax.title' }, loadComponent: () => import('./tax-home.page').then((m) => m.TaxHomePage) },

  { path: 'codes', ...guard, data: { permission: 'tax.codes.view', module, titleKey: 'tax.codes.title' }, loadComponent: () => import('./codes/tax-codes.page').then((m) => m.TaxCodesPage) },
  { path: 'codes/new', ...form, data: { permission: 'tax.codes.create', module, titleKey: 'tax.codes.new', back: toCodes, menu: 'taxCodes' }, loadComponent: code },
  { path: 'codes/:id', ...form, data: { permission: 'tax.codes.view', module, titleKey: 'tax.codes.code', back: toCodes, menu: 'taxCodes' }, loadComponent: code },
  { path: 'categories', ...guard, data: { permission: 'tax.categories.view', module, titleKey: 'tax.categories.title', back: toHome, menu: 'tax' }, loadComponent: () => import('./categories/categories.page').then((m) => m.TaxCategoriesPage) },
  { path: 'categories/new', ...form, data: { permission: 'tax.categories.create', module, titleKey: 'tax.categories.new', back: toCategories, menu: 'tax' }, loadComponent: category },
  { path: 'categories/:id', ...form, data: { permission: 'tax.categories.view', module, titleKey: 'tax.categories.category', back: toCategories, menu: 'tax' }, loadComponent: category },
  {
    path: 'partner-profiles',
    ...guard,
    data: { permission: 'tax.setup.view', module, titleKey: 'tax.partners.title', back: toHome, menu: 'tax' },
    loadComponent: () => import('./partners/partner-profiles.page').then((m) => m.PartnerProfilesPage),
  },
  { path: 'unit-codes', ...guard, data: { permission: 'tax.setup.view', module, titleKey: 'tax.units.title', back: toSettings, menu: 'taxSettings' }, loadComponent: () => import('./items/unit-codes.page').then((m) => m.UnitCodesPage) },
  { path: 'item-codes', ...guard, data: { permission: 'tax.setup.view', module, titleKey: 'tax.items.title', back: toSettings, menu: 'taxSettings' }, loadComponent: () => import('./items/item-codes.page').then((m) => m.ItemCodesPage) },
  { path: 'simulator', ...guard, data: { permission: 'tax.codes.view', module, titleKey: 'tax.simulator.title', back: toHome, menu: 'tax' }, loadComponent: () => import('./simulator/simulator.page').then((m) => m.SimulatorPage) },

  { path: 'register', ...guard, data: { permission: 'tax.register.view', module, titleKey: 'tax.register.title' }, loadComponent: () => import('./register/register.page').then((m) => m.RegisterPage) },
  { path: 'reports', pathMatch: 'full', redirectTo: 'reports/vat-return' },
  { path: 'reports/vat-return', ...guard, data: { permission: 'tax.reports.view', module, titleKey: 'tax.vat.title' }, loadComponent: () => import('./reports/vat-return.page').then((m) => m.VatReturnPage) },
  {
    path: 'reports/withholding',
    ...guard,
    data: { permission: 'tax.reports.view', module, titleKey: 'tax.withholding.title', back: toHome, menu: 'taxVatReturn' },
    loadComponent: () => import('./reports/withholding.page').then((m) => m.WithholdingPage),
  },
  { path: 'readiness', ...guard, data: { permission: 'tax.setup.view', module, titleKey: 'tax.readiness.title', back: toHome, menu: 'tax' }, loadComponent: () => import('./einvoice/readiness.page').then((m) => m.ReadinessPage) },
  { path: 'e-invoices', ...guard, data: { permission: 'tax.setup.view', module, titleKey: 'tax.einvoice.title', back: toHome, menu: 'tax' }, loadComponent: () => import('./einvoice/einvoice-status.page').then((m) => m.EInvoiceStatusPage) },

  { path: 'settings', pathMatch: 'full', ...form, data: { anyOf: TAX_SETTINGS, module, titleKey: 'tax.settings.title' }, loadComponent: () => import('./settings/tax-settings.page').then((m) => m.TaxSettingsPage) },
  {
    path: 'settings/e-receipts',
    ...form,
    data: { permission: 'tax.setup.view', module, titleKey: 'tax.eReceipts.title', back: toSettings, menu: 'taxSettings' },
    loadComponent: () => import('./settings/e-receipts.page').then((m) => m.EReceiptsPage),
  },
];
