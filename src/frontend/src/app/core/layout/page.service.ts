import { DOCUMENT, Injectable, computed, effect, inject, signal } from '@angular/core';
import { ActivatedRouteSnapshot, NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';
import { I18n } from '../i18n/i18n.service';

/** Where Back goes on a page that is not a menu root, and the section name shown beside it. */
export interface BackTarget {
  url: string;
  labelKey: string;
}

/** Route data every page declares (see app.routes.ts). */
export interface PageData {
  titleKey?: string;
  back?: BackTarget;
  /** Highlights this menu item when the page is not itself a menu item (detail pages). */
  menu?: string;
}

/**
 * The current page's title and Back target, from the route data, for the top bar, the desktop
 * page header and the document title. A page can replace the title once its data loads.
 */
@Injectable({ providedIn: 'root' })
export class PageService {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly document = inject(DOCUMENT);

  private readonly data = signal<PageData>({});
  private readonly customTitle = signal<string | null>(null);
  /** How many in-app navigations happened, so Back knows whether history.back() stays in the app. */
  private depth = 0;

  readonly back = computed(() => this.data().back ?? null);
  readonly menu = computed(() => this.data().menu ?? null);
  readonly title = computed(() => this.customTitle() ?? (this.data().titleKey ? this.i18n.t(this.data().titleKey!) : ''));

  constructor() {
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {
      this.depth++;
      this.customTitle.set(null);
      this.data.set(this.collect(this.router.routerState.snapshot.root));
    });
    effect(() => {
      const title = this.title();
      const app = this.i18n.t('app.name');
      this.document.title = title ? `${title} · ${app}` : app;
    });
  }

  setTitle(title: string | null): void {
    this.customTitle.set(title);
  }

  /** Does what the system Back does; opened by link, it goes to the parent section instead. */
  goBack(): void {
    const target = this.back();
    if (this.depth > 1 && globalThis.history?.length > 1) {
      globalThis.history.back();
    } else if (target) {
      void this.router.navigateByUrl(target.url);
    }
  }

  /** The deepest route's own data; Back is never inherited from a parent route. */
  private collect(root: ActivatedRouteSnapshot): PageData {
    let deepest = root;
    while (deepest.firstChild) {
      deepest = deepest.firstChild;
    }
    const own = (deepest.routeConfig?.data ?? {}) as PageData;
    const merged = deepest.data as PageData;
    return { titleKey: own.titleKey ?? merged.titleKey, back: own.back, menu: own.menu ?? merged.menu };
  }
}
