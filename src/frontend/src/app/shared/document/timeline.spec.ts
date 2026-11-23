import type { ActivityDto } from '../../core/api/api-types';
import { describeActivity } from './timeline';

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

function activity(kind: ActivityDto['kind'], body: string | null, data: unknown = null): ActivityDto {
  return {
    id: '1',
    kind,
    body,
    data: data === null ? null : JSON.stringify(data),
    mentions: [],
    createdBy: 'u1',
    createdByName: 'Test Owner',
    createdAt: '2026-11-22T10:00:00Z',
    editedAt: null,
    canEdit: false,
  };
}

describe('timeline entries (the shapes the backend writes)', () => {
  it('reads a status change with its reason', () => {
    const line = describeActivity(activity('StatusChange', 'status:Cancelled', { from: 'Posted', to: 'Cancelled', number: 'SR-2026-00002', reason: 'Wrong customer' }), t);
    expect(line.key).toBe('chatter.statusFromTo');
    expect(line.params).toMatchObject({ from: 'document.status.Posted', to: 'document.status.Cancelled', number: 'SR-2026-00002' });
    expect(line.detail).toBe('Wrong customer');
    expect(line.icon).toBe('ban');
    expect(line.tone).toBe('status');
  });

  it('reads approvals and rejections with step and channel', () => {
    const approved = describeActivity(activity('Approval', 'Looks good', { decision: 'approved', step: 1, of: 2, channel: 'email' }), t);
    expect(approved.key).toBe('chatter.approved');
    expect(approved.params).toMatchObject({ step: 1, of: 2, channel: 'chatter.channel.email' });
    expect(approved.detail).toBe('Looks good');
    const rejected = describeActivity(activity('Approval', 'Price too low', { decision: 'rejected', step: 1, of: 1, channel: 'web' }), t);
    expect(rejected.key).toBe('chatter.rejected');
    expect(rejected.tone).toBe('rejection');
  });

  it('reads attachments added and removed', () => {
    expect(describeActivity(activity('Attachment', 'order.pdf', { attachmentId: 'a', action: 'added' }), t)).toMatchObject({ key: 'chatter.attachmentAdded', detail: 'order.pdf' });
    expect(describeActivity(activity('Attachment', 'order.pdf', { attachmentId: 'a', action: 'removed' }), t)).toMatchObject({ key: 'chatter.attachmentRemoved' });
  });

  it('reads emails, shares and share answers', () => {
    expect(describeActivity(activity('System', 'emailed', { to: ['a@x.com', 'b@y.com'], cc: null, subject: 'SR-1' }), t)).toMatchObject({
      key: 'chatter.emailed',
      params: { to: 'a@x.com, b@y.com' },
      detail: 'SR-1',
    });
    expect(describeActivity(activity('System', 'shared', { linkId: 'l', purpose: 'Approval', number: 'SR-1' }), t).key).toBe('chatter.sharedForApproval');
    expect(describeActivity(activity('System', 'shared', { linkId: 'l', purpose: 'View', number: 'SR-1' }), t).key).toBe('chatter.shared');
    expect(describeActivity(activity('System', 'share:accepted', { linkId: 'l', by: 'Mona', comment: 'OK' }), t)).toMatchObject({
      key: 'chatter.shareAccepted',
      params: { by: 'Mona' },
      detail: 'OK',
      tone: 'approval',
    });
    expect(describeActivity(activity('System', 'share:rejected', { linkId: 'l', by: 'Mona', comment: null }), t).key).toBe('chatter.shareRejected');
  });

  it('keeps comments as they are and survives broken data', () => {
    expect(describeActivity(activity('Comment', '@Sara hi'), t)).toMatchObject({ key: 'chatter.commented', detail: '@Sara hi' });
    const broken = { ...activity('StatusChange', 'status:Posted'), data: '{not json' };
    expect(describeActivity(broken, t).params).toMatchObject({ to: 'document.status.Posted' });
    expect(describeActivity(activity('System', 'something-new'), t).key).toBe('chatter.system');
  });
});
