import type { ActivityDto } from '../../core/api/api-types';
import type { TranslateParams } from '../../core/i18n/i18n.service';
import type { IconName } from '../ui/icon/icons.generated';

/** How a timeline entry reads: an icon, a translated line and an optional quoted detail. */
export interface TimelineLine {
  icon: IconName;
  tone: 'comment' | 'status' | 'approval' | 'rejection' | 'attachment' | 'system';
  /** Translation key and params of the line ("changed the status to Posted"). */
  key: string;
  params: TranslateParams;
  /** Free text under the line (a reason, a comment, a file name). */
  detail: string | null;
}

type Translate = (key: string, params?: TranslateParams) => string;

function data(activity: ActivityDto): Record<string, unknown> {
  if (!activity.data) return {};
  try {
    const parsed: unknown = JSON.parse(activity.data);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

/**
 * Reads a system entry of the chatter (the shapes the backend writes):
 * - StatusChange: body `status:<To>`, data `{ from, to, number, reason }`;
 * - Approval: body = the comment, data `{ decision, step, of, channel }`;
 * - Attachment: body = file name, data `{ attachmentId, action: added | removed }`;
 * - System: `emailed` `{ to, cc, subject }`, `shared` `{ linkId, purpose, number }`,
 *   `share:accepted` / `share:rejected` `{ linkId, by, comment }`.
 */
export function describeActivity(activity: ActivityDto, t: Translate): TimelineLine {
  const d = data(activity);
  switch (activity.kind) {
    case 'Comment':
      return { icon: 'comments', tone: 'comment', key: 'chatter.commented', params: {}, detail: activity.body };
    case 'StatusChange': {
      const to = str(d['to']) || str(activity.body).replace(/^status:/, '');
      const reason = str(d['reason']) || null;
      return {
        icon: to === 'Cancelled' ? 'ban' : to === 'Posted' ? 'stamp' : 'check-circle',
        tone: 'status',
        key: d['from'] ? 'chatter.statusFromTo' : 'chatter.statusTo',
        params: { from: t(`document.status.${str(d['from'])}`), to: t(`document.status.${to}`), number: str(d['number']) },
        detail: reason,
      };
    }
    case 'Approval': {
      const decision = str(d['decision']);
      const channel = str(d['channel']);
      return {
        icon: decision === 'rejected' ? 'times-circle' : 'check-circle',
        tone: decision === 'rejected' ? 'rejection' : 'approval',
        key: decision === 'rejected' ? 'chatter.rejected' : 'chatter.approved',
        params: { step: Number(d['step'] ?? 1), of: Number(d['of'] ?? 1), channel: channel ? t(`chatter.channel.${channel}`) : '' },
        detail: activity.body || null,
      };
    }
    case 'Attachment':
      return {
        icon: 'paperclip',
        tone: 'attachment',
        key: d['action'] === 'removed' ? 'chatter.attachmentRemoved' : 'chatter.attachmentAdded',
        params: {},
        detail: activity.body,
      };
    default: {
      const body = str(activity.body);
      if (body === 'emailed') {
        const to = Array.isArray(d['to']) ? (d['to'] as unknown[]).map(str).join(', ') : str(d['to']);
        return { icon: 'envelope', tone: 'system', key: 'chatter.emailed', params: { to }, detail: str(d['subject']) || null };
      }
      if (body === 'shared') {
        return { icon: 'share', tone: 'system', key: d['purpose'] === 'Approval' ? 'chatter.sharedForApproval' : 'chatter.shared', params: {}, detail: null };
      }
      if (body === 'share:accepted' || body === 'share:rejected') {
        return {
          icon: body === 'share:accepted' ? 'check-circle' : 'times-circle',
          tone: body === 'share:accepted' ? 'approval' : 'rejection',
          key: body === 'share:accepted' ? 'chatter.shareAccepted' : 'chatter.shareRejected',
          params: { by: str(d['by']) },
          detail: str(d['comment']) || null,
        };
      }
      return { icon: 'info-circle', tone: 'system', key: 'chatter.system', params: { text: body }, detail: null };
    }
  }
}
