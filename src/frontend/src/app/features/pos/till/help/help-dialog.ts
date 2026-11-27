import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslatePipe } from '../../../../core/i18n/pipes';
import { MkDialog } from '../../../../shared/ui/dialog';
import { TillUi } from '../state/till-ui';
import { TILL_SHORTCUTS } from './shortcuts';

/** The shortcuts overlay (F1) and how the counter works offline. */
@Component({
  selector: 'mk-till-help-dialog',
  imports: [MkDialog, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'help'" [header]="'pos.till.help.title' | t" width="34rem" (closed)="ui.close('help')">
      <dl class="keys">
        @for (s of shortcuts; track s.action) {
          <div>
            <dt><kbd dir="ltr">{{ s.keys }}</kbd></dt>
            <dd>{{ 'pos.till.actions.' + s.action | t }}</dd>
          </div>
        }
      </dl>
      <h3>{{ 'pos.till.help.tipsTitle' | t }}</h3>
      <ul class="tips">
        <li>{{ 'pos.till.help.tipScan' | t }}</li>
        <li>{{ 'pos.till.help.tipQuantity' | t }}</li>
        <li>{{ 'pos.till.help.tipOffline' | t }}</li>
        <li>{{ 'pos.till.help.tipDeadline' | t }}</li>
      </ul>
    </mk-dialog>
  `,
  styles: `
    .keys { margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); gap: 6px 16px; }
    .keys > div { display: flex; align-items: center; gap: 10px; min-block-size: 32px; }
    dd { margin: 0; font: var(--mk-body-m); }
    kbd {
      display: inline-block; min-inline-size: 3.5rem; text-align: center; padding: 3px 8px; border-radius: 6px; font: var(--mk-label-m);
      background: var(--mk-surface-container-high); border: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface);
    }
    h3 { margin: 16px 0 8px; font: var(--mk-title-s); }
    .tips { margin: 0; padding-inline-start: 20px; display: grid; gap: 6px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class TillHelpDialog {
  protected readonly ui = inject(TillUi);
  protected readonly shortcuts = TILL_SHORTCUTS;
}
