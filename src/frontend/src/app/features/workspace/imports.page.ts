import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ImportsApi } from '../../core/api/api-workspace';
import type { components } from '../../core/api/schema';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { MkButton } from '../../shared/ui/button';
import { EmptyState } from '../../shared/ui/empty-state';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { SkeletonList } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../shared/ui/state-switcher';
import { loadable } from '../../shared/util/loadable';

export type ImportDefinitionDto = components['schemas']['ImportDefinitionDto'];

/**
 * Imports (P4): what can be imported from Excel, each with its template (the columns, an example
 * row and a help sheet) and a wizard that uploads, maps the columns, checks every row and imports.
 */
@Component({
  selector: 'mk-imports-page',
  imports: [RouterLink, TranslatePipe, NamePipe, Page, MkButton, Icon, StateSwitcher, StateTemplate, SkeletonList, EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.imports' | t" [subtitle]="'imports.hint' | t">
      <mk-state-switcher [state]="definitions.state()" [errorMessage]="definitions.error()" (retry)="definitions.load()">
        <ng-template mkState="loading"><mk-skeleton-list [count]="3" /></ng-template>
        <ng-template mkState="empty"><mk-empty-state [title]="'imports.none' | t" [message]="'imports.noneHint' | t" /></ng-template>
        <ng-template mkState="content">
          <ul class="list">
            @for (definition of definitions.value(); track definition.key; let i = $index) {
              <li class="card mk-enter-item" [style.--mk-i]="i">
                <span class="icon" aria-hidden="true"><mk-icon name="file-up" [size]="22" /></span>
                <div class="text">
                  <h2 dir="auto">{{ definition | mkName }}</h2>
                  <p>{{ 'imports.columns' | t: { count: definition.columns.length } }} · {{ requiredText(definition) }}</p>
                </div>
                <div class="actions">
                  <button type="button" mkButton="text" size="sm" [loading]="downloading() === definition.key" (click)="template(definition)">
                    <mk-icon name="download" [size]="16" />{{ 'imports.template' | t }}
                  </button>
                  <a mkButton="tonal" size="sm" [routerLink]="['/imports', definition.key]">
                    <mk-icon name="upload" [size]="16" />{{ 'imports.start' | t }}
                  </a>
                </div>
              </li>
            }
          </ul>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .list { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .card { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); border: 1px solid var(--mk-outline-variant); }
    .icon { display: inline-grid; place-items: center; flex: none; inline-size: 44px; block-size: 44px; border-radius: 12px; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); }
    .text { flex: 1 1 200px; min-inline-size: 0; }
    h2 { margin: 0; font: var(--mk-title-m); }
    p { margin: 2px 0 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  `,
})
export class ImportsPage implements OnInit {
  private readonly api = inject(ImportsApi);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  protected readonly definitions = loadable(() => this.api.definitions());
  protected readonly downloading = signal<string | null>(null);

  ngOnInit(): void {
    void this.definitions.load();
  }

  protected requiredText(definition: ImportDefinitionDto): string {
    const names = definition.columns.filter((c) => c.required).map((c) => (this.i18n.locale() === 'ar' ? c.labelAr : c.labelEn));
    return this.i18n.t('imports.required', { names: names.join(this.i18n.locale() === 'ar' ? '، ' : ', ') });
  }

  protected async template(definition: ImportDefinitionDto): Promise<void> {
    this.downloading.set(definition.key);
    try {
      const file = await this.api.template(definition.key, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `${definition.key}-template.xlsx`);
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.downloading.set(null);
    }
  }
}
