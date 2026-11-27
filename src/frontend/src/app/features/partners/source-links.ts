import { Injectable, inject } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { SessionService } from '../../core/session/session.service';
import { DocumentTypes } from '../../shared/document/document-types';

/** Journal and ledger sources that are not documents but have a page of their own. */
const PAGES: Record<string, { url: (id: string) => string; permission: string; module: string }> = {
  'tr.chequeIn': { url: (id) => `/treasury/cheques/incoming/${id}`, permission: 'tr.cheques.view', module: 'treasury' },
  'tr.chequeOut': { url: (id) => `/treasury/cheques/outgoing/${id}`, permission: 'tr.cheques.view', module: 'treasury' },
};

/**
 * Where a ledger line or an open item comes from: its document's page (any module's, from the
 * registered document types) when the user may open it, and what the document is called.
 */
@Injectable({ providedIn: 'root' })
export class SourceLinks {
  private readonly types = inject(DocumentTypes);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);

  /** Loads the document types (once per session; without them the sources show by number only). */
  load(): Promise<unknown> {
    return this.types.load().catch(() => undefined);
  }

  route(sourceType: string | null | undefined, sourceId: string | null | undefined): string | null {
    if (!sourceType || !sourceId) return null;
    const page = PAGES[sourceType];
    if (page) return this.session.can(page.permission, page.module) ? page.url(sourceId) : null;
    const type = this.types.info(sourceType);
    if (!type || !this.session.can(`${type.permissionResource}.view`, type.moduleKey)) return null;
    return this.types.route(sourceType, sourceId);
  }

  name(sourceType: string): string {
    const type = this.types.info(sourceType);
    if (type) return this.i18n.name(type);
    const key = `partners.sources.${sourceType.replaceAll('.', '_')}`;
    return this.i18n.has(key) ? this.i18n.t(key) : '';
  }
}
