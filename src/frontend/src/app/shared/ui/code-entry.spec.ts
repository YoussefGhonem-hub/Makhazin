import { Component, computed, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CanMatchFn, Route, Router, UrlTree, provideRouter } from '@angular/router';
import { CanDirective } from '../../core/session/can.directive';
import { permissionGuard } from '../../core/session/guards';
import { perm } from '../../core/session/permission-keys';
import { SessionService } from '../../core/session/session.service';
import { MkAutocomplete } from './autocomplete';
import { MkSelectedTemplate, SelectOption } from './options';
import { MkSelect } from './select';

/** The Stage 2 additions to the kit: typing a code into a search select, scanner input, and any-of permissions. */
@Component({
  imports: [MkSelect, MkAutocomplete, MkSelectedTemplate],
  template: `
    <mk-select inputId="acc" ariaLabel="Account" [search]="find" [selected]="chosen" [(value)]="account">
      <ng-template mkSelected let-option><b class="code">{{ option.hint }}</b> {{ option.label }}</ng-template>
    </mk-select>
    <mk-autocomplete inputId="item" ariaLabel="Item" scanner [search]="find" (textEnter)="entered.push($event)" />
    <mk-autocomplete inputId="plain" ariaLabel="Plain" [search]="find" (textEnter)="entered.push('plain:' + $event)" />
  `,
})
class Host {
  readonly account = signal<string | null>('a1');
  readonly chosen: SelectOption<string>[] = [{ value: 'a1', label: 'Cash', hint: '1101' }];
  readonly queries: string[] = [];
  readonly entered: string[] = [];
  readonly find = async (query: string): Promise<SelectOption<string>[]> => {
    this.queries.push(query);
    return [{ value: 'a2', label: `Bank ${query}`, hint: '1102' }];
  };
}

describe('code entry in the kit (search select, scanner autocomplete)', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 300));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('shows the chosen option through its mkSelected template', () => {
    expect(el().querySelector('#acc .code')!.textContent).toBe('1101');
  });

  it('opens a search select with the typed character as the search', async () => {
    el().querySelector('#acc')!.dispatchEvent(new KeyboardEvent('keydown', { key: '7', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await settle();
    expect(document.querySelector<HTMLInputElement>('.cdk-overlay-container input')!.value).toBe('7');
    expect(host.queries).toContain('7');
  });

  it('with scanner, Enter on typed text emits it instead of waiting for suggestions', async () => {
    const input = el().querySelector<HTMLInputElement>('#item')!;
    input.value = 'RICE-5';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(host.entered).toEqual(['RICE-5']);
    // Without scanner, Enter with no suggestion does what it did before.
    const plain = el().querySelector<HTMLInputElement>('#plain')!;
    plain.value = 'X';
    plain.dispatchEvent(new Event('input'));
    plain.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(host.entered).toEqual(['RICE-5']);
  });

  it('with scanner, a burst of keystrokes ended by Enter is a scan even with a suggestion open', async () => {
    const input = el().querySelector<HTMLInputElement>('#item')!;
    input.value = 'ab';
    input.dispatchEvent(new Event('input'));
    await settle();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    for (const c of '6221234500011') input.dispatchEvent(new KeyboardEvent('keydown', { key: c, bubbles: true, cancelable: true }));
    input.value = '6221234500011';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(host.entered).toEqual(['6221234500011']);
  });
});

describe('any-of permissions', () => {
  class AnySession {
    readonly granted = signal<string[]>(['sa.orders.view']);
    readonly modulesOn = signal<string[]>(['sales']);
    readonly permissions = computed(() => new Set(this.granted()));
    readonly modules = computed(() => new Set(this.modulesOn()));
    can(p?: string | null, m?: string | null): boolean {
      return (!m || this.modules().has(m)) && (!p || this.permissions().has(p));
    }
    canAny(list: readonly string[], m?: string | null): boolean {
      return (!m || this.modules().has(m)) && list.some((p) => this.permissions().has(p));
    }
    hasModule(m: string): boolean {
      return this.modules().has(m);
    }
  }
  const session = new AnySession();

  @Component({
    imports: [CanDirective],
    template: `<a *mkCan="['sa.invoices.view', 'sa.orders.view']; module: 'sales'" id="sales">Sales</a>`,
  })
  class AnyHost {}

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SessionService, useValue: session }] });
  });

  it('builds permission keys', () => {
    expect(perm('sa.invoices', 'post')).toBe('sa.invoices.post');
  });

  it('shows *mkCan content with any of a list, and follows changes', () => {
    const fixture = TestBed.createComponent(AnyHost);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#sales')).not.toBeNull();
    session.granted.set([]);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('#sales')).toBeNull();
    session.granted.set(['sa.orders.view']);
  });

  it('lets a route through with any of its permissions, the module on', () => {
    const guard = (data: Route['data']) => TestBed.runInInjectionContext(() => (permissionGuard as CanMatchFn)({ data } as Route, [], {} as never));
    expect(guard({ anyOf: ['sa.invoices.view', 'sa.orders.view'], module: 'sales' })).toBe(true);
    const denied = guard({ anyOf: ['sa.invoices.view'], module: 'sales' }) as UrlTree;
    expect(TestBed.inject(Router).serializeUrl(denied)).toBe('/status/forbidden');
    session.modulesOn.set([]);
    const off = guard({ anyOf: ['sa.orders.view'], module: 'sales' }) as UrlTree;
    expect(TestBed.inject(Router).serializeUrl(off)).toBe('/status/module-disabled');
    session.modulesOn.set(['sales']);
  });
});
