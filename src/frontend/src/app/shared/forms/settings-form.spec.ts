import { Component, inject } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../core/api/api-error';
import { ConfirmService } from '../ui/confirm';
import { SettingsPage, settingsForm } from './settings-form';
import { unsavedChangesGuard } from './unsaved-changes';

interface Settings {
  prefix: string;
  days: number;
  rowVersion: string;
}

let stored: Settings;
let failWith: ApiError | null = null;
const saves: unknown[] = [];

@Component({
  imports: [SettingsPage, ReactiveFormsModule],
  template: `
    <mk-settings-page [settings]="settings" title="Settings">
      <form [formGroup]="form"><input id="prefix" formControlName="prefix" /><input id="days" type="number" formControlName="days" /></form>
    </mk-settings-page>
  `,
})
class Host {
  readonly form = inject(FormBuilder).nonNullable.group({ prefix: ['', Validators.required], days: [0] });
  readonly settings = settingsForm<Settings>(this.form, {
    load: async () => stored,
    apply: (s) => this.form.reset({ prefix: s.prefix, days: s.days }),
    save: async () => {
      saves.push(this.form.getRawValue());
      if (failWith) throw failWith;
      stored = { ...stored, ...this.form.getRawValue(), rowVersion: 'v2' };
      return stored;
    },
  });
  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();
}

describe('settingsForm + <mk-settings-page> (the settings frame)', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r, 0));
    }
    fixture.detectChanges();
  };

  beforeEach(async () => {
    stored = { prefix: 'INV', days: 30, rowVersion: 'v1' };
    failWith = null;
    saves.length = 0;
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    await settle();
  });

  afterEach(() => fixture.destroy());

  it('loads into the form and shows the save bar only while there are changes', async () => {
    expect(host.form.getRawValue()).toEqual({ prefix: 'INV', days: 30 });
    expect(el().querySelector('mk-save-bar .bar')).toBeNull();
    host.form.controls.prefix.setValue('SI');
    await settle();
    expect(host.settings.dirty()).toBe(1);
    expect(host.settings.hasUnsavedChanges()).toBe(true);
    expect(el().querySelector('mk-save-bar .bar')).not.toBeNull();
  });

  it('saves, then counts from what the server kept', async () => {
    host.form.controls.days.setValue(45);
    expect(await host.settings.save()).toBe(true);
    expect(saves).toEqual([{ prefix: 'INV', days: 45 }]);
    expect(host.settings.value()?.rowVersion).toBe('v2');
    expect(host.settings.dirty()).toBe(0);
  });

  it('refuses an invalid form, puts server errors on their fields, and shows the conflict banner', async () => {
    host.form.controls.prefix.setValue('');
    expect(await host.settings.save()).toBe(false);
    expect(saves.length).toBe(0);
    host.form.controls.prefix.setValue('X');
    failWith = new ApiError(400, 'VALIDATION_FAILED', { Prefix: ['INVALID_CODE'] });
    expect(await host.settings.save()).toBe(false);
    expect(host.form.controls.prefix.errors).toEqual({ server: 'INVALID_CODE' });
    // Editing the field again clears its server error.
    host.form.controls.prefix.setValue('Y');
    failWith = new ApiError(409, 'CONCURRENCY_CONFLICT');
    expect(await host.settings.save()).toBe(false);
    await settle();
    expect(host.settings.conflict()).toBe(true);
    expect(el().querySelector('.banner[role="alert"]')).not.toBeNull();
  });

  it('discards back to what was loaded', async () => {
    host.form.controls.prefix.setValue('ZZ');
    host.settings.discard();
    expect(host.form.controls.prefix.value).toBe('INV');
    expect(host.settings.hasUnsavedChanges()).toBe(false);
  });

  it('asks before leaving with unsaved changes', async () => {
    const confirm = TestBed.inject(ConfirmService);
    const run = () => TestBed.runInInjectionContext(() => unsavedChangesGuard(host, null!, null!, null!));
    expect(run()).toBe(true);
    host.form.controls.prefix.setValue('SI');
    const answer = run() as Promise<boolean>;
    expect(confirm.pending()?.titleKey).toBe('unsaved.title');
    confirm.answer(false);
    expect(await answer).toBe(false);
  });
});
