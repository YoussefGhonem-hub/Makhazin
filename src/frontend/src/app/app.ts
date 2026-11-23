import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { BranchContext } from './core/session/branch-context.service';
import { ThemeService } from './core/theme/theme.service';
import { ConfirmHost } from './shared/ui/confirm';
import { ToastHost } from './shared/ui/toast';

@Component({
  selector: 'mk-root',
  imports: [RouterOutlet, ToastHost, ConfirmHost],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <router-outlet />
    <mk-toast-host />
    <mk-confirm-host />
  `,
})
export class App {
  constructor() {
    // Started here so <html> follows theme, density and language from the first frame.
    inject(ThemeService);
    inject(BranchContext);
  }
}
