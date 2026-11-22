import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';

const back = { url: '/samples/requests', labelKey: 'nav.sampleRequests' };

/** The samples module (P3 reference documents): sample requests and their fulfilments. */
export const SAMPLES_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'requests' },
  {
    path: 'requests',
    canMatch: [permissionGuard],
    data: { permission: 'samples.requests.view', module: 'samples', titleKey: 'nav.sampleRequests' },
    loadComponent: () => import('./sample-requests.page').then((m) => m.SampleRequestsPage),
  },
  {
    path: 'requests/new',
    canMatch: [permissionGuard],
    data: { permission: 'samples.requests.create', module: 'samples', titleKey: 'samples.newTitle', back, menu: 'sampleRequests' },
    loadComponent: () => import('./sample-request.page').then((m) => m.SampleRequestPage),
  },
  {
    path: 'requests/:id',
    canMatch: [permissionGuard],
    data: { permission: 'samples.requests.view', module: 'samples', titleKey: 'samples.request', back, menu: 'sampleRequests' },
    loadComponent: () => import('./sample-request.page').then((m) => m.SampleRequestPage),
  },
  {
    path: 'fulfilments/:id',
    canMatch: [permissionGuard],
    data: { permission: 'samples.fulfilments.view', module: 'samples', titleKey: 'samples.fulfilment', back, menu: 'sampleRequests' },
    loadComponent: () => import('./sample-fulfilment.page').then((m) => m.SampleFulfilmentPage),
  },
];
