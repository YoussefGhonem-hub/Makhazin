import { HttpContext } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  CreateShareLinkRequest,
  CustomFieldInfo,
  CustomizableEntityDto,
  EmailDocumentRequest,
  ImportDefinitionDto,
  ImportJobDto,
  ImportValidationDto,
  ListDefinitionDto,
  ListRequest,
  ListResult,
  NotificationPage,
  PreferenceDto,
  PrintTemplateDto,
  PublicShareDto,
  RecycledItemDto,
  SaveCustomFieldRequest,
  SavedFilterDto,
  SavePreference,
  SavePrintTemplateRequest,
  SearchGroupDto,
  ShareLinkDto,
  TermDto,
} from './api-types';
import { ANONYMOUS } from './http-context';

const anonymous = () => new HttpContext().set(ANONYMOUS, true);

export type ExportFileFormat = 'xlsx' | 'pdf';

/** The generic list engine (P4): definitions, queries in SQL, export, saved filters. */
@Injectable({ providedIn: 'root' })
export class ListsApi extends ApiClient {
  definition(key: string) {
    return this.get<ListDefinitionDto>(`/api/lists/${encodeURIComponent(key)}`);
  }
  query(key: string, request: ListRequest) {
    return this.post<ListResult>(`/api/lists/${encodeURIComponent(key)}/query`, request);
  }
  export(key: string, format: ExportFileFormat, lang: string, request: ListRequest) {
    return this.download('POST', `/api/lists/${encodeURIComponent(key)}/export`, request, { format, lang });
  }
  savedFilters(key: string) {
    return this.get<SavedFilterDto[]>(`/api/lists/${encodeURIComponent(key)}/saved-filters`);
  }
  saveFilter(key: string, body: { name: string; isShared: boolean; isDefault: boolean; query: ListRequest }) {
    return this.post<SavedFilterDto>(`/api/lists/${encodeURIComponent(key)}/saved-filters`, body);
  }
  updateFilter(id: string, body: { name: string; isShared: boolean; isDefault: boolean; query: ListRequest }) {
    return this.put<SavedFilterDto>(`/api/lists/saved-filters/${id}`, body);
  }
  removeFilter(id: string) {
    return this.delete(`/api/lists/saved-filters/${id}`);
  }
}

@Injectable({ providedIn: 'root' })
export class ImportsApi extends ApiClient {
  definitions() {
    return this.get<ImportDefinitionDto[]>('/api/imports');
  }
  template(key: string, lang: string) {
    return this.download('GET', `/api/imports/${encodeURIComponent(key)}/template`, undefined, { lang });
  }
  uploadFile(key: string, file: File) {
    return this.upload<ImportJobDto>(`/api/imports/${encodeURIComponent(key)}/upload`, file);
  }
  job(id: string) {
    return this.get<ImportJobDto>(`/api/imports/jobs/${id}`);
  }
  /** Column key → the file's header it reads from. */
  setMapping(id: string, mapping: Record<string, string>) {
    return this.put<ImportJobDto>(`/api/imports/jobs/${id}/mapping`, mapping);
  }
  validate(id: string) {
    return this.post<ImportValidationDto>(`/api/imports/jobs/${id}/validate`);
  }
  commit(id: string) {
    return this.post<ImportJobDto>(`/api/imports/jobs/${id}/commit`);
  }
  errorReport(id: string, lang: string) {
    return this.download('GET', `/api/imports/jobs/${id}/errors`, undefined, { lang });
  }
}

@Injectable({ providedIn: 'root' })
export class WorkspaceApi extends ApiClient {
  search(q: string, take = 8) {
    return this.get<SearchGroupDto[]>('/api/search', { q, take });
  }
  recycleBin() {
    return this.get<RecycledItemDto[]>('/api/recycle-bin');
  }
  restore(entityType: string, id: string) {
    return this.post(`/api/recycle-bin/${encodeURIComponent(entityType)}/${id}/restore`);
  }
  purge(entityType: string, id: string) {
    return this.delete(`/api/recycle-bin/${encodeURIComponent(entityType)}/${id}`);
  }
  terminology() {
    return this.get<Record<string, TermDto>>('/api/terminology');
  }
  saveTerminology(terms: Record<string, TermDto>) {
    return this.put('/api/terminology', terms);
  }
}

@Injectable({ providedIn: 'root' })
export class CustomFieldsApi extends ApiClient {
  entities() {
    return this.get<CustomizableEntityDto[]>('/api/custom-fields/entities');
  }
  fields(entityType: string) {
    return this.get<CustomFieldInfo[]>('/api/custom-fields', { entityType });
  }
  create(body: SaveCustomFieldRequest) {
    return this.post<CustomFieldInfo>('/api/custom-fields', body);
  }
  update(id: string, body: SaveCustomFieldRequest) {
    return this.put<CustomFieldInfo>(`/api/custom-fields/${id}`, body);
  }
  /** Deactivates the field; saved values stay. */
  deactivate(id: string) {
    return this.delete(`/api/custom-fields/${id}`);
  }
  values(entityType: string, id: string) {
    return this.get<Record<string, unknown>>(`/api/custom-fields/values/${encodeURIComponent(entityType)}/${id}`);
  }
  saveValues(entityType: string, id: string, values: Record<string, unknown>) {
    return this.put(`/api/custom-fields/values/${encodeURIComponent(entityType)}/${id}`, values);
  }
}

@Injectable({ providedIn: 'root' })
export class NotificationsApi extends ApiClient {
  list(unreadOnly = false, take = 30) {
    return this.get<NotificationPage>('/api/notifications', { unreadOnly, take });
  }
  read(id: string) {
    return this.post(`/api/notifications/${id}/read`);
  }
  readAll() {
    return this.post('/api/notifications/read-all');
  }
  preferences() {
    return this.get<PreferenceDto[]>('/api/notifications/preferences');
  }
  savePreferences(preferences: SavePreference[]) {
    return this.put('/api/notifications/preferences', preferences);
  }
}

@Injectable({ providedIn: 'root' })
export class PrintApi extends ApiClient {
  templates(documentType?: string | null) {
    return this.get<PrintTemplateDto[]>('/api/print-templates', { documentType });
  }
  createTemplate(body: SavePrintTemplateRequest) {
    return this.post<PrintTemplateDto>('/api/print-templates', body);
  }
  updateTemplate(id: string, body: SavePrintTemplateRequest) {
    return this.put<PrintTemplateDto>(`/api/print-templates/${id}`, body);
  }
  removeTemplate(id: string) {
    return this.delete(`/api/print-templates/${id}`);
  }
  pdf(type: string, id: string, templateId?: string | null) {
    return this.download('GET', `/api/print/${encodeURIComponent(type)}/${id}`, undefined, { templateId });
  }
  email(type: string, id: string, body: EmailDocumentRequest) {
    return this.post(`/api/print/${encodeURIComponent(type)}/${id}/email`, body);
  }
}

@Injectable({ providedIn: 'root' })
export class ShareLinksApi extends ApiClient {
  create(body: CreateShareLinkRequest) {
    return this.post<ShareLinkDto>('/api/share-links', body);
  }
  list(type: string, id: string) {
    return this.get<ShareLinkDto[]>(`/api/share-links/${encodeURIComponent(type)}/${id}`);
  }
  revoke(id: string) {
    return this.delete(`/api/share-links/${id}`);
  }
}

/** What a customer opens from a share link (no sign-in). */
@Injectable({ providedIn: 'root' })
export class PublicShareApi extends ApiClient {
  view(token: string) {
    return this.get<PublicShareDto>(`/api/public/share/${encodeURIComponent(token)}`, undefined, anonymous());
  }
  pdf(token: string) {
    return this.download('GET', `/api/public/share/${encodeURIComponent(token)}/pdf`, undefined, undefined, anonymous());
  }
  respond(token: string, accept: boolean, name: string, comment: string | null) {
    return this.post(`/api/public/share/${encodeURIComponent(token)}/respond`, { accept, name, comment }, anonymous());
  }
}
