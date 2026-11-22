import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkChip } from './chip';

@Component({
  imports: [MkChip],
  template: `
    <mk-chip id="filter" selectable [(selected)]="mine">Mine</mk-chip>
    <mk-chip id="input" removable removeLabel="Remove status filter" (removed)="removed.set(removed() + 1)">Status: Draft</mk-chip>
    <mk-chip id="plain">Info</mk-chip>
    <mk-chip id="off" selectable disabled>Off</mk-chip>
  `,
})
class Host {
  readonly mine = signal(false);
  readonly removed = signal(0);
}

describe('MkChip', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const chip = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`#${id}`)!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a toggle button with aria-pressed when selectable', () => {
    const button = chip('filter').querySelector('button')!;
    expect(button.getAttribute('aria-pressed')).toBe('false');
    button.click();
    fixture.detectChanges();
    expect(host.mine()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(chip('filter').classList).toContain('on');
  });

  it('has a labelled remove button when removable', () => {
    const remove = chip('input').querySelector<HTMLButtonElement>('.remove')!;
    expect(remove.getAttribute('aria-label')).toBe('Remove status filter');
    remove.click();
    expect(host.removed()).toBe(1);
  });

  it('is plain text otherwise, and can be disabled', () => {
    expect(chip('plain').querySelector('button')).toBeNull();
    expect(chip('plain').textContent).toContain('Info');
    expect(chip('off').querySelector('button')!.disabled).toBe(true);
    expect(chip('off').classList).toContain('is-disabled');
  });
});
