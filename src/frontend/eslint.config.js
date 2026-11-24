// @ts-check
const eslint = require('@eslint/js');
const { defineConfig } = require('eslint/config');
const tseslint = require('typescript-eslint');
const angular = require('angular-eslint');

module.exports = defineConfig([
  {
    // Generated from the OpenAPI snapshot and the icon set (npm run api:types / npm run icons).
    ignores: ['src/app/core/api/schema.d.ts', 'src/**/*.generated.ts'],
  },
  {
    files: ['**/*.ts'],
    extends: [
      eslint.configs.recommended,
      tseslint.configs.recommended,
      tseslint.configs.stylistic,
      angular.configs.tsRecommended,
    ],
    processor: angular.processInlineTemplates,
    rules: {
      '@angular-eslint/directive-selector': [
        'error',
        {
          type: 'attribute',
          prefix: 'mk',
          style: 'camelCase',
        },
      ],
      '@angular-eslint/component-selector': [
        'error',
        {
          type: 'element',
          prefix: 'mk',
          style: 'kebab-case',
        },
      ],
    },
  },
  {
    files: ['**/*.html'],
    extends: [angular.configs.templateRecommended, angular.configs.templateAccessibility],
    rules: {
      // PrimeNG and our own form controls are real controls inside their <label>.
      '@angular-eslint/template/label-has-associated-control': [
        'error',
        {
          controlComponents: [
            'mk-checkbox',
            'mk-switch',
            'mk-select',
            'mk-autocomplete',
            'mk-number-input',
            'mk-password-input',
            'mk-otp-input',
            'mk-date-picker',
            'mk-date-range-picker',
            'mk-partner-picker',
            'mk-item-picker',
            'mk-unit-picker',
            'mk-account-picker',
            'mk-warehouse-picker',
            'mk-location-picker',
            'mk-treasury-account-picker',
            'mk-tax-code-picker',
            'mk-currency-picker',
            'mk-exchange-rate',
            'mk-dimension-picker',
            'mk-sales-rep-picker',
            'mk-user-picker',
          ],
        },
      ],
    },
  },
]);
