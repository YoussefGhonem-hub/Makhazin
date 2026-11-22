import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';

/** Workspace services (P4): recycle bin and imports. Mounted at the shell root. */
export const WORKSPACE_ROUTES: Routes = [
  {
    path: 'recycle-bin',
    canMatch: [permissionGuard],
    data: { module: 'workspace', titleKey: 'nav.recycleBin' },
    loadComponent: () => import('./recycle-bin.page').then((m) => m.RecycleBinPage),
  },
  {
    path: 'imports',
    canMatch: [permissionGuard],
    data: { module: 'workspace', titleKey: 'nav.imports' },
    loadComponent: () => import('./imports.page').then((m) => m.ImportsPage),
  },
  {
    path: 'imports/:key',
    canMatch: [permissionGuard],
    data: { module: 'workspace', titleKey: 'imports.title', back: { url: '/imports', labelKey: 'nav.imports' }, menu: 'imports' },
    loadComponent: () => import('./import-wizard.page').then((m) => m.ImportWizardPage),
  },
];
