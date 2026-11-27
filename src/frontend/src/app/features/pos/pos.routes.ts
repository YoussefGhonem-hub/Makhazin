import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import { POS_HOME, POS_MODULE, POS_SENSITIVE } from './pos.access';

const module = POS_MODULE;
const back = (url: string, labelKey: string) => ({ url, labelKey });
const home = back('/pos', 'pos.nav.home');
const terminals = back('/pos/terminals', 'pos.nav.terminals');
const shifts = back('/pos/shifts', 'pos.nav.shifts');
const receipts = back('/pos/receipts', 'pos.nav.receipts');
const settings = back('/pos/settings', 'pos.nav.settings');

const terminalForm = () => import('./terminals/terminal-form.page').then((m) => m.TerminalFormPage);
const eReceipts = () => import('./e-receipts/e-receipts.page').then((m) => m.EReceiptsPage);

/**
 * P13 Point of sale screens (the back office), mounted lazily at /pos (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`; forms add
 * `canDeactivate: [unsavedChangesGuard]`. The till itself is /pos/till (till/till.routes.ts, full screen); the module's own settings live
 * under /pos/settings. The alerts link here: /pos/shifts/:id, /pos/terminals/:id, /pos/devices/:id, /pos/receipts/:id,
 * /pos/e-receipts?state=Late and /pos/e-receipts/needs-correction.
 */
export const POS_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: POS_HOME, module, titleKey: 'pos.title' },
    loadComponent: () => import('./pos-home.page').then((m) => m.PosHomePage),
  },

  // ---- Terminals and devices -------------------------------------------------------------------
  {
    path: 'terminals',
    canMatch: [permissionGuard],
    data: { permission: 'pos.terminals.view', module, titleKey: 'pos.terminals.title', back: home, menu: 'posTerminals' },
    loadComponent: () => import('./terminals/terminals.page').then((m) => m.TerminalsPage),
  },
  {
    path: 'terminals/new',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'pos.terminals.create', module, titleKey: 'pos.terminals.new', back: terminals, menu: 'posTerminals' },
    loadComponent: terminalForm,
  },
  {
    path: 'terminals/:id',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'pos.terminals.view', module, titleKey: 'pos.terminals.terminal', back: terminals, menu: 'posTerminals' },
    loadComponent: terminalForm,
  },
  {
    path: 'devices/:id',
    canMatch: [permissionGuard],
    data: { permission: 'pos.terminals.view', module, titleKey: 'pos.devices.device', back: terminals, menu: 'posTerminals' },
    loadComponent: () => import('./devices/device.page').then((m) => m.DevicePage),
  },

  // ---- Shifts, sales, cash ---------------------------------------------------------------------
  {
    path: 'shifts',
    canMatch: [permissionGuard],
    data: { permission: 'pos.shifts.view', module, titleKey: 'pos.shifts.title', back: home, menu: 'posShifts' },
    loadComponent: () => import('./shifts/shifts.page').then((m) => m.ShiftsPage),
  },
  {
    path: 'shifts/:id',
    canMatch: [permissionGuard],
    data: { permission: 'pos.shifts.view', module, titleKey: 'pos.shifts.shift', back: shifts, menu: 'posShifts' },
    loadComponent: () => import('./shifts/shift.page').then((m) => m.ShiftPage),
  },
  {
    path: 'receipts',
    canMatch: [permissionGuard],
    data: { permission: 'pos.sales.view', module, titleKey: 'pos.receipts.title', back: home, menu: 'posReceipts' },
    loadComponent: () => import('./receipts/receipts.page').then((m) => m.ReceiptsPage),
  },
  {
    path: 'receipts/:id',
    canMatch: [permissionGuard],
    data: { permission: 'pos.sales.view', module, titleKey: 'pos.receipts.receipt', back: receipts, menu: 'posReceipts' },
    loadComponent: () => import('./receipts/receipt.page').then((m) => m.ReceiptPage),
  },
  {
    path: 'cash-movements',
    canMatch: [permissionGuard],
    data: { permission: 'pos.cashMovements.view', module, titleKey: 'pos.cashMovements.title', back: home, menu: 'posCashMovements' },
    loadComponent: () => import('./cash/cash-movements.page').then((m) => m.CashMovementsPage),
  },

  // ---- Egyptian e-receipts (D11) ---------------------------------------------------------------
  {
    path: 'e-receipts',
    canMatch: [permissionGuard],
    data: { permission: 'pos.sales.view', module, titleKey: 'pos.eReceipts.title', back: home, menu: 'posEReceipts' },
    loadComponent: eReceipts,
  },
  {
    path: 'e-receipts/needs-correction',
    canMatch: [permissionGuard],
    data: { permission: 'pos.sales.view', module, titleKey: 'pos.eReceipts.title', back: home, menu: 'posEReceipts', tab: 'correction' },
    loadComponent: eReceipts,
  },

  // ---- Reports ---------------------------------------------------------------------------------
  {
    path: 'reports/negative-stock',
    canMatch: [permissionGuard],
    data: { permission: 'pos.reports.view', module, titleKey: 'pos.reports.negativeStock.title', back: home, menu: 'posNegativeStock' },
    loadComponent: () => import('./reports/negative-stock.page').then((m) => m.NegativeStockPage),
  },

  // ---- Settings --------------------------------------------------------------------------------
  {
    path: 'settings',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'pos.setup.view', module, titleKey: 'pos.settings.title', menu: 'posSettings' },
    loadComponent: () => import('./settings/settings.page').then((m) => m.PosSettingsPage),
  },
  {
    path: 'settings/cash-reasons',
    canMatch: [permissionGuard],
    data: { permission: 'pos.setup.view', module, titleKey: 'pos.cashReasons.title', back: settings, menu: 'posCashReasons' },
    loadComponent: () => import('./cash/cash-reasons.page').then((m) => m.CashReasonsPage),
  },
  {
    path: 'settings/pin',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: POS_SENSITIVE.override, module, titleKey: 'pos.pin.title', menu: 'posPin' },
    loadComponent: () => import('./settings/pin.page').then((m) => m.PosPinPage),
  },
];
