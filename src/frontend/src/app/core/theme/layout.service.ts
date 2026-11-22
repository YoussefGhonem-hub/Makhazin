import { Injectable, computed } from '@angular/core';
import { mediaSignal } from './media';

export type LayoutSize = 'phone' | 'tablet' | 'desktop';

/** DESIGN §7.1: layout follows the width (density follows the pointer, see ThemeService). */
@Injectable({ providedIn: 'root' })
export class LayoutService {
  private readonly atLeastTablet = mediaSignal('(min-width: 600px)', true);
  private readonly atLeastDesktop = mediaSignal('(min-width: 1024px)', true);

  readonly size = computed<LayoutSize>(() =>
    this.atLeastDesktop() ? 'desktop' : this.atLeastTablet() ? 'tablet' : 'phone',
  );
  readonly phone = computed(() => this.size() === 'phone');
  readonly desktop = computed(() => this.size() === 'desktop');
}
