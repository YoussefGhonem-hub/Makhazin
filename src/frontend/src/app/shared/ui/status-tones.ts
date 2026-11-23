import type { SubscriptionStatus, TenantStatus } from '../../core/api/api-types';
import type { BadgeTone } from './chips';

/** Subscription status → meaning colour (DESIGN §3.3; colour always comes with the label). */
export const SUBSCRIPTION_TONES: Record<SubscriptionStatus, BadgeTone> = {
  Trial: 'info',
  Active: 'success',
  PastDue: 'warning',
  Suspended: 'danger',
  Cancelled: 'neutral',
};

/** Tenant status → meaning colour. */
export const TENANT_TONES: Record<TenantStatus, BadgeTone> = {
  Provisioning: 'info',
  Active: 'success',
  Suspended: 'warning',
  Failed: 'danger',
  Closed: 'neutral',
};
