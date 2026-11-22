import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkAccordion, MkAccordionItem } from './accordion';

@Component({
  imports: [MkAccordion, MkAccordionItem],
  template: `
    <mk-accordion id="single">
      <mk-accordion-item header="Shipping" [expanded]="true"><p class="body">Ship</p></mk-accordion-item>
      <mk-accordion-item header="Payment"><p class="body">Pay</p></mk-accordion-item>
      <mk-accordion-item header="Notes" disabled><p class="body">Notes</p></mk-accordion-item>
    </mk-accordion>
    <mk-accordion id="multi" multi>
      <mk-accordion-item header="A" [(expanded)]="a" [level]="4"><p>A</p></mk-accordion-item>
      <mk-accordion-item header="B"><p>B</p></mk-accordion-item>
    </mk-accordion>
  `,
})
class Host {
  readonly a = signal(false);
}

describe('MkAccordion', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const headers = (id: string) => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(`#${id} .header`)];
  const regions = (id: string) => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(`#${id} [role="region"]`)];
  const click = (b: HTMLButtonElement) => {
    b.click();
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('gives each header a heading, aria-expanded and aria-controls, and labels each region', () => {
    const [shipping, payment] = headers('single');
    expect(shipping.parentElement!.getAttribute('role')).toBe('heading');
    expect(shipping.parentElement!.getAttribute('aria-level')).toBe('3');
    expect(headers('multi')[0].parentElement!.getAttribute('aria-level')).toBe('4');
    expect(shipping.getAttribute('aria-expanded')).toBe('true');
    expect(payment.getAttribute('aria-expanded')).toBe('false');
    expect(shipping.getAttribute('aria-controls')).toBe(regions('single')[0].id);
    expect(regions('single')[0].getAttribute('aria-labelledby')).toBe(shipping.id);
    expect(regions('single')[0].hidden).toBe(false);
    expect(regions('single')[1].hidden).toBe(true);
  });

  it('keeps one item open at a time by default, and can close it', () => {
    const [shipping, payment] = headers('single');
    click(payment);
    expect(payment.getAttribute('aria-expanded')).toBe('true');
    expect(shipping.getAttribute('aria-expanded')).toBe('false');
    click(payment);
    expect(payment.getAttribute('aria-expanded')).toBe('false');
    expect(shipping.getAttribute('aria-expanded')).toBe('false');
  });

  it('lets several stay open with multi, and reports expanded', () => {
    const [a, b] = headers('multi');
    click(a);
    click(b);
    expect(a.getAttribute('aria-expanded')).toBe('true');
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(host.a()).toBe(true);
  });

  it('does not open a disabled item', () => {
    const notes = headers('single')[2];
    expect(notes.disabled).toBe(true);
  });
});
