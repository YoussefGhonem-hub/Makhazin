import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { DocumentsApi, SamplesApi } from '../../core/api/api-documents';
import type { LinkGroupDto, SampleFulfilmentDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { Attachments } from '../../shared/document/attachments';
import { Chatter } from '../../shared/document/chatter';
import { DocumentActions } from '../../shared/document/document-actions';
import { DocumentLinks } from '../../shared/document/document-links';
import { DocumentPage } from '../../shared/document/document-page';
import { DocumentTypes } from '../../shared/document/document-types';
import { displayNumber } from '../../shared/document/lifecycle';
import { FormSection } from '../../shared/ui/form/form-layout';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';

export const FULFILMENT_TYPE = 'samples.fulfilment';

/**
 * A sample fulfilment (`/samples/fulfilments/:id`), made from a request with "Create fulfilment":
 * its date, branch and the quantities taken; Post, Cancel (a posted one gets a reversal), print,
 * links back to the request, attachments and the chatter. Lines are not edited here.
 */
@Component({
  selector: 'mk-sample-fulfilment-page',
  imports: [TranslatePipe, DatePipe, NumberPipe, DocumentPage, DocumentActions, DocumentLinks, Attachments, Chatter, FormSection, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
      <ng-template mkState="loading">
        <div class="skeleton" aria-hidden="true"><mk-skeleton width="220px" height="28px" /><mk-skeleton height="200px" radius="18px" /></div>
      </ng-template>
      <ng-template mkState="content">
        @if (doc(); as d) {
          <mk-document-page [number]="number()" [status]="d.status" [approval]="typeInfo()?.supportsApproval ?? false">
            <ng-container mkDocActions>
              <mk-document-actions
                [typeKey]="type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                resource="samples.fulfilments"
                module="samples"
                [supportsApproval]="typeInfo()?.supportsApproval ?? false"
                [supportsPosting]="typeInfo()?.supportsPosting ?? true"
                [supportsCancellation]="typeInfo()?.supportsCancellation ?? true"
                (changed)="afterLifecycle()"
                (deleted)="leave()"
                (activity)="chatter()?.reload()"
              />
            </ng-container>
            <ng-container mkSmartButtons><mk-document-links [groups]="links()" /></ng-container>
            <mk-form-section mkDocHeader [title]="'samples.fulfilmentHeader' | t">
              <dl class="mk-key-values wide">
                <dt>{{ 'samples.date' | t }}</dt>
                <dd><bdi>{{ d.documentDate | mkDate }}</bdi></dd>
                <dt>{{ 'samples.branch' | t }}</dt>
                <dd dir="auto">{{ branchName(d.branchId) }}</dd>
              </dl>
            </mk-form-section>
            <section mkDocLines class="lines">
              <h2>{{ 'samples.lines' | t }}</h2>
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">{{ 'samples.description' | t }}</th>
                    <th scope="col" class="num">{{ 'samples.quantity' | t }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (line of d.lines; track line.id; let i = $index) {
                    <tr>
                      <td class="n">{{ i + 1 | mkNumber }}</td>
                      <td dir="auto">{{ line.description }}</td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ line.quantity | mkNumber: { maximumFractionDigits: 3 } }}</bdi></td>
                    </tr>
                  }
                </tbody>
              </table>
            </section>
            <div mkChatter class="aside">
              <mk-attachments [entityType]="type" [entityId]="d.id" [readonly]="d.status === 'Cancelled'" (changed)="chatter()?.reload()" />
              <mk-chatter #timeline [entityType]="type" [entityId]="d.id" />
            </div>
          </mk-document-page>
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .lines { display: grid; gap: 12px; padding: 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .lines { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body); }
    th { padding: 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); }
    td { padding: 10px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; }
    .n { inline-size: 32px; color: var(--mk-on-surface-variant); }
    .aside { display: grid; gap: 24px; align-content: start; }
  `,
})
export class SampleFulfilmentPage {
  private readonly samples = inject(SamplesApi);
  private readonly documents = inject(DocumentsApi);
  private readonly types = inject(DocumentTypes);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly router = inject(Router);
  private readonly page = inject(PageService);
  protected readonly chatter = viewChild<Chatter>('timeline');

  readonly id = input.required<string>();
  protected readonly type = FULFILMENT_TYPE;
  protected readonly doc = signal<SampleFulfilmentDto | null>(null);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.doc() ? 'content' : 'loading'));
  protected readonly number = computed(() => (this.doc() ? displayNumber(this.doc()!) : ''));
  protected readonly typeInfo = computed(() => this.types.info(this.type));

  constructor() {
    void this.types.load().catch(() => undefined);
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    effect(() => {
      const number = this.number();
      untracked(() => this.page.setTitle(number || null));
    });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const [doc, links] = await Promise.all([this.samples.fulfilment(this.id()), this.documents.links(this.type, this.id()).catch(() => [] as LinkGroupDto[])]);
      this.doc.set(doc);
      this.links.set(links);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '—';
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    void this.router.navigateByUrl('/samples/requests');
  }
}
