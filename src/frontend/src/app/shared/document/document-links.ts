import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { LinkGroupDto, LinkedDocumentDto } from '../../core/api/api-types';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../core/i18n/pipes';
import { Icon } from '../ui/icon/icon';
import type { IconName } from '../ui/icon/icons.generated';
import { MkMenu, MkMenuItem, MkMenuTrigger } from '../ui/menu';
import { BELOW_START } from '../ui/popover';
import { displayNumber, documentRoute } from './lifecycle';

/**
 * The smart buttons of a document (DESIGN §10.2): one outlined chip per linked document type with
 * its count — copies made from this one, the document it was copied from, its reversal. One linked
 * document opens directly; several open a menu.
 */
@Component({
  selector: 'mk-document-links',
  imports: [RouterLink, TranslatePipe, DigitsPipe, Icon, MkMenu, MkMenuItem, MkMenuTrigger],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (group of groups(); track group.typeKey + group.direction) {
      @if (group.items.length === 1) {
        <a class="smart" [routerLink]="route(group, group.items[0])">
          <mk-icon [name]="icon(group)" [size]="16" />
          <span>{{ label(group) }}</span>
          <bdi dir="ltr" class="number">{{ number(group.items[0]) | mkDigits }}</bdi>
        </a>
      } @else {
        <button type="button" class="smart" [mkMenuTriggerFor]="list" [mkMenuPosition]="position">
          <mk-icon [name]="icon(group)" [size]="16" />
          <span>{{ label(group) }}</span>
          <bdi dir="ltr" class="count">{{ group.count | mkDigits }}</bdi>
          <mk-icon name="chevron-down" [size]="14" />
        </button>
        <ng-template #list>
          <div mkMenu>
            @for (item of group.items; track item.id) {
              <a mkMenuItem [routerLink]="route(group, item)">
                <bdi dir="ltr">{{ number(item) | mkDigits }}</bdi>
                <span class="state">{{ 'document.status.' + item.status | t }}</span>
              </a>
            }
          </div>
        </ng-template>
      }
    }
  `,
  styles: `
    :host { display: contents; }
    .smart {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-block-size: 32px;
      padding: 4px 12px;
      border-radius: 999px;
      border: 1px solid var(--mk-outline-variant);
      background: transparent;
      color: var(--mk-on-surface);
      font: var(--mk-label-l);
      text-decoration: none;
      cursor: pointer;
    }
    .smart:hover { background: var(--mk-hover-layer); }
    .smart:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .number, .count { color: var(--mk-primary); font-weight: 700; }
    .state { margin-inline-start: auto; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class DocumentLinks {
  private readonly i18n = inject(I18n);
  readonly groups = input<LinkGroupDto[]>([]);
  protected readonly position = BELOW_START;

  protected route(group: LinkGroupDto, item: LinkedDocumentDto): string {
    return documentRoute(group.route, item.id);
  }

  protected number(item: LinkedDocumentDto): string {
    return displayNumber(item);
  }

  protected icon(group: LinkGroupDto): IconName {
    if (group.items.every((i) => i.kind === 'Reversal')) return 'undo';
    return group.direction === 'incoming' ? 'arrow-left' : 'truck';
  }

  /** "Reversal", "Copied from: Sample request", or the type name ("Sample fulfilments"). */
  protected label(group: LinkGroupDto): string {
    const name = this.i18n.name(group);
    if (group.items.every((i) => i.kind === 'Reversal')) return this.i18n.t(group.direction === 'incoming' ? 'links.reversalOf' : 'links.reversal');
    return group.direction === 'incoming' ? this.i18n.t('links.copiedFrom', { type: name }) : name;
  }
}
