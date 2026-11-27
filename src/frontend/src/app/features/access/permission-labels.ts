import type { PermissionCatalogDto } from '../../core/api/api-types';
import type { I18n } from '../../core/i18n/i18n.service';
import type { SelectOption } from '../../shared/ui/options';
import { splitPermission } from './access-rules';

/** The translation key of a module's name (`access.modules.sales`). */
export function moduleKeyOf(module: string): string {
  return `access.modules.${module}`;
}

/** A module's name in the current language, or its key when the catalog has none. */
export function moduleLabel(i18n: I18n, module: string | null | undefined): string {
  if (!module) return '';
  const key = moduleKeyOf(module);
  return i18n.has(key) ? i18n.t(key) : module;
}

/** The help text key of a sensitive permission (`access.sensitiveHelp.sensitive.viewCost`). */
export function sensitiveHelpKey(permission: string): string {
  return `access.sensitiveHelp.${permission}`;
}

/** An action's name (`roles.actions.post`), or the action itself. */
export function actionLabel(i18n: I18n, action: string): string {
  const key = `roles.actions.${action}`;
  return i18n.has(key) ? i18n.t(key) : action;
}

/**
 * A permission in words: "Sales invoices · Post" for a screen action, the sensitive permission's own
 * name, or the key itself for a permission the catalog does not list (a module that is off, or a
 * dormant conflict rule's permission).
 */
export function permissionLabel(i18n: I18n, catalog: PermissionCatalogDto | null | undefined, key: string): string {
  if (!catalog) return key;
  const sensitive = catalog.sensitive.find((s) => s.key === key);
  if (sensitive) return i18n.name(sensitive);
  const { resource, action } = splitPermission(key);
  const screen = catalog.resources.find((r) => r.key === resource);
  if (!screen || !screen.actions.some((a) => a.toLowerCase() === action)) return key;
  return `${i18n.name(screen)} · ${actionLabel(i18n, action)}`;
}

/** The module a permission belongs to (from the catalog), or null. */
export function permissionModule(catalog: PermissionCatalogDto | null | undefined, key: string): string | null {
  if (!catalog) return null;
  const sensitive = catalog.sensitive.find((s) => s.key === key);
  if (sensitive) return sensitive.moduleKey;
  const { resource } = splitPermission(key);
  return catalog.resources.find((r) => r.key === resource)?.moduleKey ?? null;
}

/**
 * Every permission of the catalog as options for a picker, grouped by the catalog's groups ("Sales",
 * "Settings"…) with the sensitive permissions last.
 */
export function permissionOptions(i18n: I18n, catalog: PermissionCatalogDto | null | undefined): SelectOption<string>[] {
  if (!catalog) return [];
  const ar = i18n.locale() === 'ar';
  const options: SelectOption<string>[] = [];
  for (const resource of catalog.resources) {
    for (const action of resource.actions.map((a) => a.toLowerCase())) {
      options.push({
        value: `${resource.key}.${action}`,
        label: `${i18n.name(resource)} · ${actionLabel(i18n, action)}`,
        hint: `${resource.key}.${action}`,
        group: ar ? resource.groupAr : resource.groupEn,
      });
    }
  }
  const sensitiveGroup = i18n.t('roles.sensitive');
  for (const item of catalog.sensitive) {
    options.push({ value: item.key, label: i18n.name(item), hint: item.key, group: sensitiveGroup });
  }
  return options;
}

/** Joins names with the language's list comma ("a، b" in Arabic, "a, b" in English). */
export function joinNames(i18n: I18n, names: readonly string[]): string {
  return names.join(i18n.locale() === 'ar' ? '، ' : ', ');
}
