import { isDevMode } from '@angular/core';
import { Routes } from '@angular/router';
import { authGuard, guestGuard, platformGuard, tenantGuard } from './core/session/guards';

/**
 * One lazy bundle per area (PHASES P0). Route data: `titleKey` (top bar, document title), `back`
 * (where the one Back button goes, and the section name it shows), `permission` + `module`
 * (permissionGuard), `menu` (the menu item a detail page belongs to).
 */
export const routes: Routes = [
  {
    path: 'login',
    canMatch: [guestGuard],
    loadComponent: () => import('./features/auth/login.page').then((m) => m.LoginPage),
    data: { titleKey: 'auth.login.title' },
  },
  {
    path: 'login/verify',
    loadComponent: () => import('./features/auth/two-factor-verify.page').then((m) => m.TwoFactorVerifyPage),
    data: { titleKey: 'auth.verify.title' },
  },
  {
    path: 'login/setup-2fa',
    loadComponent: () => import('./features/auth/two-factor-setup.page').then((m) => m.TwoFactorSetupPage),
    data: { titleKey: 'auth.setup.title' },
  },
  {
    path: 'forgot-password',
    loadComponent: () => import('./features/auth/forgot-password.page').then((m) => m.ForgotPasswordPage),
    data: { titleKey: 'auth.forgot.title' },
  },
  {
    path: 'reset-password',
    loadComponent: () => import('./features/auth/reset-password.page').then((m) => m.ResetPasswordPage),
    data: { titleKey: 'auth.reset.title' },
  },
  {
    path: 'invite/:token',
    loadComponent: () => import('./features/auth/accept-invitation.page').then((m) => m.AcceptInvitationPage),
    data: { titleKey: 'auth.invite.title' },
  },
  {
    path: 'signup',
    canMatch: [guestGuard],
    loadComponent: () => import('./features/auth/signup.page').then((m) => m.SignupPage),
    data: { titleKey: 'auth.signup.title' },
  },
  {
    path: 'select-tenant',
    canMatch: [authGuard],
    loadComponent: () => import('./features/auth/tenant-picker.page').then((m) => m.TenantPickerPage),
    data: { titleKey: 'auth.tenants.title' },
  },
  {
    // Every UI kit component in every state; development builds only.
    path: 'dev/ui',
    canMatch: [() => isDevMode()],
    loadComponent: () => import('./features/dev/ui-gallery.page').then((m) => m.UiGalleryPage),
  },
  {
    // Public pages reached from an email or a shared link (no sign-in).
    path: 'approve/:token',
    loadComponent: () => import('./features/public/approve.page').then((m) => m.PublicApprovePage),
    data: { titleKey: 'public.approve.title' },
  },
  {
    path: 's/:token',
    loadComponent: () => import('./features/public/share.page').then((m) => m.PublicSharePage),
    data: { titleKey: 'public.share.title' },
  },
  {
    path: 'status/:kind',
    loadComponent: () => import('./features/status/status.page').then((m) => m.StatusPage),
  },
  {
    // The POS till: full screen, outside the shell. Its guards (sign-in, tenant, permission) are in
    // features/pos/till/till.routes.ts, so the offline till can change them without editing this file.
    path: 'pos/till',
    loadChildren: () => import('./features/pos/till/till.routes').then((m) => m.POS_TILL_ROUTES),
  },
  {
    path: '',
    canMatch: [authGuard],
    loadComponent: () => import('./shell/shell').then((m) => m.Shell),
    children: [
      {
        path: '',
        pathMatch: 'full',
        canMatch: [tenantGuard],
        loadComponent: () => import('./features/home/home.page').then((m) => m.HomePage),
        data: { titleKey: 'nav.dashboard' },
      },
      {
        path: 'more',
        loadComponent: () => import('./shell/more.page').then((m) => m.MorePage),
        data: { titleKey: 'nav.more' },
      },
      {
        path: 'account',
        loadComponent: () => import('./features/account/account.page').then((m) => m.AccountPage),
        data: { titleKey: 'account.title', back: { url: '/', labelKey: 'nav.dashboard' } },
      },
      {
        path: 'settings',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/settings/settings.routes').then((m) => m.SETTINGS_ROUTES),
      },
      {
        path: 'samples',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/samples/samples.routes').then((m) => m.SAMPLES_ROUTES),
      },
      // Stage 2 modules (P5–P13): each owns its routes file, its settings screens included
      // (/sales/settings…); the module's routes add the permission guards.
      {
        path: 'accounting',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/accounting/accounting.routes').then((m) => m.ACCOUNTING_ROUTES),
      },
      {
        path: 'partners',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/partners/partners.routes').then((m) => m.PARTNERS_ROUTES),
      },
      {
        path: 'treasury',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/treasury/treasury.routes').then((m) => m.TREASURY_ROUTES),
      },
      {
        path: 'tax',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/tax/tax.routes').then((m) => m.TAX_ROUTES),
      },
      {
        path: 'inventory',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/inventory/inventory.routes').then((m) => m.INVENTORY_ROUTES),
      },
      {
        path: 'purchasing',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/purchasing/purchasing.routes').then((m) => m.PURCHASING_ROUTES),
      },
      {
        path: 'sales',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/sales/sales.routes').then((m) => m.SALES_ROUTES),
      },
      {
        path: 'pos',
        canMatch: [tenantGuard],
        loadChildren: () => import('./features/pos/pos.routes').then((m) => m.POS_ROUTES),
      },
      {
        path: 'approvals',
        canMatch: [tenantGuard],
        data: { titleKey: 'nav.approvals' },
        loadComponent: () => import('./features/approvals/approvals.page').then((m) => m.ApprovalsPage),
      },
      {
        // Recycle bin and imports (P4); matched by name so other paths never meet the tenant guard here.
        path: '',
        // The name check comes first: guards are read in order, and a skipped route must not redirect.
        canMatch: [(_route: unknown, segments: { path: string }[]) => ['recycle-bin', 'imports'].includes(segments[0]?.path ?? ''), tenantGuard],
        loadChildren: () => import('./features/workspace/workspace.routes').then((m) => m.WORKSPACE_ROUTES),
      },
      {
        path: 'platform',
        canMatch: [platformGuard],
        loadChildren: () => import('./features/platform/platform.routes').then((m) => m.PLATFORM_ROUTES),
      },
    ],
  },
  {
    path: '**',
    loadComponent: () => import('./features/status/status.page').then((m) => m.StatusPage),
    data: { kind: 'not-found' },
  },
];
