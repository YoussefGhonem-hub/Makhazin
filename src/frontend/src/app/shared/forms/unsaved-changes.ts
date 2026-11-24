import { DestroyRef, inject } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { ConfirmService } from '../ui/confirm';

/** A screen that can hold unsaved changes (a form, a document, a settings page). */
export interface HasUnsavedChanges {
  hasUnsavedChanges(): boolean;
}

/**
 * Asks before leaving a screen with unsaved changes (the Back button, the menu, a link). Add it to
 * the route — `canDeactivate: [unsavedChangesGuard]` — and implement `hasUnsavedChanges()` on the
 * page (the settings frame's `settingsForm(...).hasUnsavedChanges` does it for settings screens).
 */
export const unsavedChangesGuard: CanDeactivateFn<HasUnsavedChanges> = (component) => {
  if (!component?.hasUnsavedChanges?.()) return true;
  return inject(ConfirmService).ask({ titleKey: 'unsaved.title', messageKey: 'unsaved.message', acceptKey: 'unsaved.leave', danger: true });
};

/**
 * Also warns before the tab closes or reloads while `dirty()` (the browser's own question). Call in
 * an injection context; it stops with the screen.
 */
export function warnBeforeUnload(dirty: () => boolean): void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  globalThis.addEventListener?.('beforeunload', onBeforeUnload);
  inject(DestroyRef).onDestroy(() => globalThis.removeEventListener?.('beforeunload', onBeforeUnload));
}
