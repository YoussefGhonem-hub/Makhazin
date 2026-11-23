import type { DocumentStatus } from '../../core/api/api-types';

/** What a user can do with a document right now (ADR 0003). */
export type DocumentAction = 'save' | 'submit' | 'approve' | 'reject' | 'post' | 'cancel' | 'delete' | 'print';

export interface LifecycleContext {
  status: DocumentStatus;
  /** From the document type (GET /api/document-types). */
  supportsApproval: boolean;
  supportsPosting: boolean;
  supportsCancellation: boolean;
  /** The user's permission for an action on the type's resource (`edit`, `post`, `cancel`, `print`). */
  can: (action: 'edit' | 'post' | 'cancel' | 'print') => boolean;
  /** The open approval request lets this user decide the current step. */
  canDecide: boolean;
}

/**
 * The actions to offer, in display order. The server still decides (a draft that needs approval
 * answers APPROVAL_REQUIRED to Post), this only hides what cannot work:
 * - Draft: save, submit for approval, post, delete;
 * - Pending approval: approve / reject for the approver of the current step, cancel;
 * - Approved: post, cancel;  Posted: cancel (a reversal);  Cancelled: nothing to change.
 * Printing is there in every state for users who may print.
 */
export function availableActions(ctx: LifecycleContext): DocumentAction[] {
  const actions: DocumentAction[] = [];
  const edit = ctx.can('edit');
  switch (ctx.status) {
    case 'Draft':
      if (edit) actions.push('save');
      if (edit && ctx.supportsApproval) actions.push('submit');
      if (ctx.supportsPosting && ctx.can('post')) actions.push('post');
      if (edit) actions.push('delete');
      break;
    case 'PendingApproval':
      if (ctx.canDecide) actions.push('approve', 'reject');
      if (ctx.supportsCancellation && ctx.can('cancel')) actions.push('cancel');
      break;
    case 'Approved':
      if (ctx.supportsPosting && ctx.can('post')) actions.push('post');
      if (ctx.supportsCancellation && ctx.can('cancel')) actions.push('cancel');
      break;
    case 'Posted':
      if (ctx.supportsCancellation && ctx.can('cancel')) actions.push('cancel');
      break;
    case 'Cancelled':
      break;
  }
  if (ctx.can('print')) actions.push('print');
  return actions;
}

/** A fresh key for one click on Post: a retried request with the same key posts once. */
export function idempotencyKey(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `post-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The number a document shows: its final number once posted, else the draft reference. */
export function displayNumber(doc: { number: string | null; draftReference: string }): string {
  return doc.number ?? doc.draftReference;
}

/** `/samples/requests/{id}` with the id filled in. */
export function documentRoute(route: string, id: string): string {
  return route.replace('{id}', id);
}
