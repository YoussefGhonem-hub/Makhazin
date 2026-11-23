import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkFileDrop, RejectedFile } from './file-drop';

@Component({
  imports: [MkFileDrop],
  template: `<mk-file-drop accept=".xlsx,.csv,image/*" [maxSize]="1000" [multiple]="multiple()" (files)="files.set($event)" (rejected)="rejected.set($event)" />`,
})
class Host {
  readonly multiple = signal(true);
  readonly files = signal<File[]>([]);
  readonly rejected = signal<RejectedFile[]>([]);
}

const file = (name: string, size: number, type = '') => new File([new Uint8Array(size)], name, { type });

describe('MkFileDrop', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const root = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('mk-file-drop')!;
  const drag = (type: string, files: File[] = []) => {
    const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files } });
    root().dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a real button (Enter / Space open the chooser) described by the accepted types and size', () => {
    const button = root().querySelector<HTMLButtonElement>('button')!;
    const picker = root().querySelector<HTMLInputElement>('input[type="file"]')!;
    const hint = document.getElementById(button.getAttribute('aria-describedby')!) ?? root().querySelector('.hint')!;
    expect(hint.textContent).toContain('.xlsx');
    expect(picker.accept).toBe('.xlsx,.csv,image/*');
    const open = vi.spyOn(picker, 'click').mockImplementation(() => undefined);
    button.click();
    expect(open).toHaveBeenCalled();
  });

  it('shows the drop state while dragging files over it', () => {
    const over = drag('dragenter');
    expect(over.defaultPrevented).toBe(true);
    expect(root().classList).toContain('over');
    drag('dragleave');
    expect(root().classList).not.toContain('over');
  });

  it('takes dropped files and sorts out wrong types and sizes', () => {
    drag('drop', [file('items.xlsx', 10), file('photo.png', 10, 'image/png'), file('notes.txt', 10), file('big.csv', 5000)]);
    expect(host.files().map((f) => f.name)).toEqual(['items.xlsx', 'photo.png']);
    expect(host.rejected().map((r) => [r.file.name, r.reason])).toEqual([
      ['notes.txt', 'type'],
      ['big.csv', 'size'],
    ]);
    expect(root().classList).not.toContain('over');
  });

  it('takes one file when not multiple', () => {
    host.multiple.set(false);
    fixture.detectChanges();
    drag('drop', [file('a.csv', 1), file('b.csv', 1)]);
    expect(host.files().map((f) => f.name)).toEqual(['a.csv']);
  });
});
