import { HttpContext, HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  ActivityDto,
  ApprovalRequestDto,
  ApprovalRuleDto,
  AttachmentDto,
  AuditPage,
  CopyFromRequest,
  DocumentTypeDto,
  EmailApprovalInfoDto,
  InboxItemDto,
  LifecycleResult,
  LinkGroupDto,
  NumberSeriesDto,
  RemainingLineDto,
  SampleFulfilmentDto,
  SampleRequestDto,
  SaveApprovalRuleRequest,
  SaveNumberSeriesRequest,
  SaveSampleRequest,
} from './api-types';
import { ANONYMOUS } from './http-context';

const anonymous = () => new HttpContext().set(ANONYMOUS, true);

/**
 * The document lifecycle for every document type (P3, ADR 0003):
 * `/api/documents/{type}/{id}/submit|approve|reject|post|cancel`, delete, links and approvals.
 */
@Injectable({ providedIn: 'root' })
export class DocumentsApi extends ApiClient {
  private base(type: string, id: string): string {
    return `/api/documents/${encodeURIComponent(type)}/${id}`;
  }

  types() {
    return this.get<DocumentTypeDto[]>('/api/document-types');
  }
  submit(type: string, id: string) {
    return this.post<LifecycleResult>(`${this.base(type, id)}/submit`);
  }
  approve(type: string, id: string, comment: string | null) {
    return this.post<LifecycleResult>(`${this.base(type, id)}/approve`, { comment });
  }
  reject(type: string, id: string, reason: string) {
    return this.post<LifecycleResult>(`${this.base(type, id)}/reject`, { reason });
  }
  /** Posting is idempotent per key: a retried click with the same key posts once. */
  postDocument(type: string, id: string, idempotencyKey: string) {
    return this.run(
      this.http.post<LifecycleResult>(`${this.base(type, id)}/post`, {}, { headers: new HttpHeaders({ 'Idempotency-Key': idempotencyKey }) }),
    );
  }
  cancel(type: string, id: string, reason: string) {
    return this.post<LifecycleResult>(`${this.base(type, id)}/cancel`, { reason });
  }
  remove(type: string, id: string) {
    return this.delete(this.base(type, id));
  }
  links(type: string, id: string) {
    return this.get<LinkGroupDto[]>(`${this.base(type, id)}/links`);
  }
  approvals(type: string, id: string) {
    return this.get<ApprovalRequestDto[]>(`${this.base(type, id)}/approvals`);
  }
}

@Injectable({ providedIn: 'root' })
export class ApprovalsApi extends ApiClient {
  inbox() {
    return this.get<InboxItemDto[]>('/api/approvals/inbox');
  }
  reassign(requestId: string, userId: string) {
    return this.post(`/api/approvals/${requestId}/reassign`, { userId });
  }
  /** The approval link sent by email (no sign-in). */
  emailInfo(token: string) {
    return this.get<EmailApprovalInfoDto>(`/api/approvals/email/${encodeURIComponent(token)}`, undefined, anonymous());
  }
  emailDecide(token: string, approve: boolean, comment: string | null) {
    return this.post<LifecycleResult>(`/api/approvals/email/${encodeURIComponent(token)}`, { approve, comment }, anonymous());
  }
}

/** The P0 demo module: sample requests and fulfilments, built on the shared document framework. */
@Injectable({ providedIn: 'root' })
export class SamplesApi extends ApiClient {
  request(id: string) {
    return this.get<SampleRequestDto>(`/api/samples/requests/${id}`);
  }
  createRequest(body: SaveSampleRequest) {
    return this.post<SampleRequestDto>('/api/samples/requests', body);
  }
  updateRequest(id: string, body: SaveSampleRequest) {
    return this.put<SampleRequestDto>(`/api/samples/requests/${id}`, body);
  }
  fulfilment(id: string) {
    return this.get<SampleFulfilmentDto>(`/api/samples/fulfilments/${id}`);
  }
  remaining(requestId: string) {
    return this.get<RemainingLineDto[]>(`/api/samples/fulfilments/remaining/${requestId}`);
  }
  copyFrom(body: CopyFromRequest) {
    return this.post<SampleFulfilmentDto>('/api/samples/fulfilments/copy-from', body);
  }
}

/** Comments, mentions and the system entries of a record's timeline (the chatter). */
@Injectable({ providedIn: 'root' })
export class TimelineApi extends ApiClient {
  list(type: string, id: string) {
    return this.get<ActivityDto[]>(`/api/timeline/${encodeURIComponent(type)}/${id}`);
  }
  comment(type: string, id: string, body: string, mentions: string[]) {
    return this.post<ActivityDto>(`/api/timeline/${encodeURIComponent(type)}/${id}/comments`, { body, mentions });
  }
  edit(commentId: string, body: string, mentions: string[]) {
    return this.put(`/api/timeline/comments/${commentId}`, { body, mentions });
  }
  remove(commentId: string) {
    return this.delete(`/api/timeline/comments/${commentId}`);
  }
}

@Injectable({ providedIn: 'root' })
export class AttachmentsApi extends ApiClient {
  list(type: string, id: string) {
    return this.get<AttachmentDto[]>(`/api/attachments/${encodeURIComponent(type)}/${id}`);
  }
  add(type: string, id: string, file: File) {
    return this.upload<AttachmentDto>(`/api/attachments/${encodeURIComponent(type)}/${id}`, file);
  }
  file(id: string) {
    return this.download('GET', `/api/attachments/file/${id}`);
  }
  remove(id: string) {
    return this.delete(`/api/attachments/${id}`);
  }
}

@Injectable({ providedIn: 'root' })
export class NumberSeriesApi extends ApiClient {
  list() {
    return this.get<NumberSeriesDto[]>('/api/number-series');
  }
  create(body: SaveNumberSeriesRequest) {
    return this.post<NumberSeriesDto>('/api/number-series', body);
  }
  update(id: string, body: SaveNumberSeriesRequest) {
    return this.put<NumberSeriesDto>(`/api/number-series/${id}`, body);
  }
}

@Injectable({ providedIn: 'root' })
export class ApprovalRulesApi extends ApiClient {
  list(documentType?: string | null) {
    return this.get<ApprovalRuleDto[]>('/api/approval-rules', { documentType });
  }
  rule(id: string) {
    return this.get<ApprovalRuleDto>(`/api/approval-rules/${id}`);
  }
  create(body: SaveApprovalRuleRequest) {
    return this.post<ApprovalRuleDto>('/api/approval-rules', body);
  }
  update(id: string, body: SaveApprovalRuleRequest) {
    return this.put<ApprovalRuleDto>(`/api/approval-rules/${id}`, body);
  }
  remove(id: string) {
    return this.delete(`/api/approval-rules/${id}`);
  }
}

export interface AuditQuery {
  entityType?: string | null;
  entityId?: string | null;
  userId?: string | null;
  action?: string | null;
  from?: string | null;
  to?: string | null;
  page?: number;
  pageSize?: number;
}

@Injectable({ providedIn: 'root' })
export class AuditApi extends ApiClient {
  list(query: AuditQuery) {
    return this.get<AuditPage>('/api/audit', { ...query });
  }
}
