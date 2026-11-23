import { Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CanMatchFn, Route, Router, UrlTree, provideRouter } from '@angular/router';
import { CanDirective } from './can.directive';
import { permissionGuard, platformGuard, tenantGuard } from './guards';
import { SessionService } from './session.service';

const snapshot = {} as Parameters<CanMatchFn>[2];

/** A SessionService with just the signals the directive and guards read. */
class FakeSession {
  readonly permissionList = signal<string[]>([]);
  readonly moduleList = signal<string[]>(['identity', 'organization']);
  readonly staff = signal(false);
  readonly current = signal<{ id: string } | null>({ id: 't1' });
  readonly permissions = computed(() => new Set(this.permissionList()));
  readonly modules = computed(() => new Set(this.moduleList()));
  readonly isPlatformAdmin = this.staff.asReadonly();
  readonly tenant = this.current.asReadonly();

  can(permission?: string | null, module?: string | null): boolean {
    if (module && !this.modules().has(module)) return false;
    return !permission || this.permissions().has(permission);
  }

  hasModule(module: string): boolean {
    return this.modules().has(module);
  }

  landingUrl(): string {
    return '/select-tenant';
  }
}

@Component({
  imports: [CanDirective],
  template: `
    <button *mkCan="'identity.users.create'" id="invite">Invite</button>
    <a *mkCan="'org.branches.view'; module: 'organization'; else denied" id="branches">Branches</a>
    <ng-template #denied><span id="denied">No access</span></ng-template>
  `,
})
class Host {}

describe('permissions in the UI', () => {
  let session: FakeSession;

  beforeEach(() => {
    session = new FakeSession();
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideRouter([]), { provide: SessionService, useValue: session }],
    });
  });

  describe('*mkCan', () => {
    it('hides content without the permission and shows the else template', async () => {
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('#invite')).toBeNull();
      expect(el.querySelector('#branches')).toBeNull();
      expect(el.querySelector('#denied')).not.toBeNull();
    });

    it('follows permission changes live (a role edit, a tenant switch)', async () => {
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();
      session.permissionList.set(['identity.users.create', 'org.branches.view']);
      await fixture.whenStable();
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('#invite')).not.toBeNull();
      expect(el.querySelector('#branches')).not.toBeNull();
      expect(el.querySelector('#denied')).toBeNull();

      session.permissionList.set([]);
      await fixture.whenStable();
      expect(el.querySelector('#invite')).toBeNull();
    });

    it('hides items whose module is switched off, even with the permission', async () => {
      session.permissionList.set(['org.branches.view']);
      session.moduleList.set(['identity']);
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('#branches')).toBeNull();
      expect(fixture.nativeElement.querySelector('#denied')).not.toBeNull();
    });
  });

  describe('permissionGuard (canMatch)', () => {
    const route: Route = { path: 'users', data: { permission: 'identity.users.view', module: 'identity' } };
    const run = (r: Route) => TestBed.runInInjectionContext(() => permissionGuard(r, [], snapshot));

    it('lets the user in with the permission', () => {
      session.permissionList.set(['identity.users.view']);
      expect(run(route)).toBe(true);
    });

    it('sends the user to the no-access page without it', () => {
      const result = run(route) as UrlTree;
      expect(TestBed.inject(Router).serializeUrl(result)).toBe('/status/forbidden');
    });

    it('explains when the module is off', () => {
      session.permissionList.set(['identity.users.view']);
      session.moduleList.set([]);
      const result = run(route) as UrlTree;
      expect(TestBed.inject(Router).serializeUrl(result)).toBe('/status/module-disabled');
    });

    it('lets routes without a permission through', () => {
      expect(run({ path: 'free' })).toBe(true);
    });
  });

  describe('tenantGuard and platformGuard', () => {
    it('needs a tenant in the token, else goes to the landing page', () => {
      expect(TestBed.runInInjectionContext(() => tenantGuard({}, [], snapshot))).toBe(true);
      session.current.set(null);
      const result = TestBed.runInInjectionContext(() => tenantGuard({}, [], snapshot)) as UrlTree;
      expect(TestBed.inject(Router).serializeUrl(result)).toBe('/select-tenant');
    });

    it('keeps the platform console for Makhazin staff', () => {
      const denied = TestBed.runInInjectionContext(() => platformGuard({}, [], snapshot)) as UrlTree;
      expect(TestBed.inject(Router).serializeUrl(denied)).toBe('/status/forbidden');
      session.staff.set(true);
      expect(TestBed.runInInjectionContext(() => platformGuard({}, [], snapshot))).toBe(true);
    });
  });
});
