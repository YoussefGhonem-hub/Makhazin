import { Injectable, computed, inject, signal } from '@angular/core';
import { DocumentsApi } from '../../core/api/api-documents';
import type { DocumentTypeDto } from '../../core/api/api-types';
import { I18n } from '../../core/i18n/i18n.service';
import { documentRoute } from './lifecycle';

/** The registered document types (GET /api/document-types), loaded once per session. */
@Injectable({ providedIn: 'root' })
export class DocumentTypes {
  private readonly api = inject(DocumentsApi);
  private readonly i18n = inject(I18n);
  private readonly list = signal<DocumentTypeDto[] | null>(null);
  private loading: Promise<DocumentTypeDto[]> | null = null;

  readonly types = this.list.asReadonly();
  readonly byKey = computed(() => new Map((this.list() ?? []).map((t) => [t.key, t])));

  load(): Promise<DocumentTypeDto[]> {
    this.loading ??= this.api.types().then(
      (types) => {
        this.list.set(types);
        return types;
      },
      (error) => {
        this.loading = null;
        throw error;
      },
    );
    return this.loading;
  }

  info(key: string): DocumentTypeDto | null {
    return this.byKey().get(key) ?? null;
  }

  name(key: string): string {
    const type = this.info(key);
    return type ? this.i18n.name(type) : key;
  }

  /** The page of a document of this type, or null when the type is unknown. */
  route(key: string, id: string): string | null {
    const type = this.info(key);
    return type ? documentRoute(type.route, id) : null;
  }
}
