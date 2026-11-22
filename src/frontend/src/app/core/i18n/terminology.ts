import { Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { WorkspaceApi } from '../api/api-workspace';
import type { TermDto } from '../api/api-types';
import { SessionService } from '../session/session.service';
import { I18n, TermOverrides } from './i18n.service';

/**
 * The tenant's terminology (SPEC: a company can call "Customers" "Clients"): `GET /api/terminology`
 * returns overrides per message key, which replace the bundled messages in every screen. Empty
 * texts are ignored, so an override can change only one language.
 */
export function toOverrides(terms: Record<string, TermDto> | null | undefined): TermOverrides {
  const result: TermOverrides = {};
  for (const [key, term] of Object.entries(terms ?? {})) {
    const ar = term.valueAr?.trim() || null;
    const en = term.valueEn?.trim() || null;
    if (key && (ar || en)) result[key] = { ar, en };
  }
  return result;
}

/** The request body for `PUT /api/terminology`: only keys with at least one text. */
export function toTerms(overrides: TermOverrides): Record<string, TermDto> {
  const result: Record<string, TermDto> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const ar = value.ar?.trim() || null;
    const en = value.en?.trim() || null;
    if (key && (ar || en)) result[key] = { valueAr: ar, valueEn: en };
  }
  return result;
}

/** Loads the overrides whenever the signed-in tenant changes, and clears them on sign-out. */
@Injectable({ providedIn: 'root' })
export class TerminologyLoader {
  private readonly session = inject(SessionService);
  private readonly api = inject(WorkspaceApi);
  private readonly i18n = inject(I18n);
  private readonly injector = inject(Injector);
  private started = false;
  private sequence = 0;

  start(): void {
    if (this.started) return;
    this.started = true;
    effect(
      () => {
        const tenantId = this.session.signedIn() ? (this.session.tenant()?.id ?? null) : null;
        untracked(() => void this.load(tenantId));
      },
      { injector: this.injector },
    );
  }

  /** Reloads after the terminology editor saved. */
  async refresh(): Promise<void> {
    await this.load(this.session.tenant()?.id ?? null);
  }

  private async load(tenantId: string | null): Promise<void> {
    const id = ++this.sequence;
    if (!tenantId) {
      this.i18n.setOverrides({});
      return;
    }
    try {
      const terms = await this.api.terminology();
      if (id === this.sequence) this.i18n.setOverrides(toOverrides(terms));
    } catch {
      // Without the overrides the bundled wording still works.
      if (id === this.sequence) this.i18n.setOverrides({});
    }
  }
}
