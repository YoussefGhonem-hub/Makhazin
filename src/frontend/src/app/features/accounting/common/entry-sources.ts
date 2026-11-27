import { Injectable, inject } from '@angular/core';
import { I18n } from '../../../core/i18n/i18n.service';
import { SessionService } from '../../../core/session/session.service';
import { DocumentTypes } from '../../../shared/document/document-types';

/** The ledger's own sources that are not documents. */
const OWN: Record<string, { labelKey: string; url: string }> = {
  'gl.yearClose': { labelKey: 'accounting.source.yearClose', url: '/accounting/periods' },
  'gl.fxRevaluation': { labelKey: 'accounting.source.fxRevaluation', url: '/accounting/fx-revaluations' },
};

/**
 * Where a ledger entry came from: the name of its source document's type and the document's page
 * (drill-down from an entry, a statement line or a tax register row). A type the user may not open, or
 * that is not a document, has a name and no link.
 */
@Injectable({ providedIn: 'root' })
export class EntrySources {
  private readonly types = inject(DocumentTypes);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  constructor() {
    void this.types.load().catch(() => undefined);
  }

  name(type: string): string {
    return OWN[type] ? this.i18n.t(OWN[type].labelKey) : this.types.name(type);
  }

  route(type: string, id: string): string | null {
    if (OWN[type]) return OWN[type].url;
    const info = this.types.info(type);
    if (!info || !this.session.can(`${info.permissionResource}.view`, info.moduleKey)) return null;
    return this.types.route(type, id);
  }
}
