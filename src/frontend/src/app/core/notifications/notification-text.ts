import type { components } from '../api/schema';
import type { TranslateParams } from '../i18n/i18n.service';

export type NotificationDto = components['schemas']['NotificationDto'];

type Translate = (key: string, params?: TranslateParams) => string;

/** The alerts the app knows how to word; others fall back to a generic line. */
const KNOWN = new Set(['core.approval.requested', 'core.approval.decided', 'core.mention', 'workspace.share.responded']);

/**
 * The sentence for a notification (`notifications.alerts.<alertKey>` with its parameters), in the
 * user's language. Bilingual parameters (`typeAr` / `typeEn`) become `type`; decisions are words.
 */
export function notificationText(
  notification: Pick<NotificationDto, 'alertKey' | 'params'>,
  locale: 'ar' | 'en',
  t: Translate,
  find?: (coreKey: string, moduleSuffix: string) => string | null,
): string {
  const params = notification.params ?? {};
  const values: TranslateParams = { ...params };
  values['type'] = (locale === 'ar' ? params['typeAr'] || params['typeEn'] : params['typeEn'] || params['typeAr']) ?? '';
  const decision = params['decision'];
  // A share link's customer "accepted" or "rejected"; an approver "approved" or "rejected".
  const decisions = notification.alertKey.startsWith('workspace.share.') ? 'notifications.shareDecisions' : 'notifications.decisions';
  if (decision) values['decision'] = t(`${decisions}.${decision}`);
  if (!KNOWN.has(notification.alertKey)) {
    // A module words its own alerts in its catalog: `sales.alerts.<alertKey>` (for example
    // `sales.alerts.sa.invoiceOverdue`), with the alert's parameters.
    const own = find?.(`notifications.alerts.${notification.alertKey}`, `alerts.${notification.alertKey}`);
    return own ? t(own, values) : t('notifications.generic');
  }
  let text = t(`notifications.alerts.${notification.alertKey}`, values);
  // Optional parts: the amount of an approval request and the approver's comment.
  const amount = Number(params['amount']);
  if (notification.alertKey === 'core.approval.requested' && params['amount'] && Number.isFinite(amount)) text += ' · ' + t('notifications.amount', { amount });
  if (notification.alertKey === 'core.approval.decided' && params['comment']) text += ' — «' + params['comment'] + '»';
  return text;
}

/** The icon for a notification row. */
export function notificationIcon(alertKey: string): 'clipboard-check' | 'at-sign' | 'share' | 'bell' {
  if (alertKey.startsWith('core.approval.')) return 'clipboard-check';
  if (alertKey === 'core.mention') return 'at-sign';
  if (alertKey.startsWith('workspace.share.')) return 'share';
  return 'bell';
}
