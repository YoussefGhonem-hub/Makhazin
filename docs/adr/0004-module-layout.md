# ADR 0004 — Module layout

- Status: Accepted (2026-11-22)

## Decision

- **Two projects per module:**
  - `Makhazin.Modules.<Name>`, with `Domain/`, `Application/`, `Infrastructure/` and `Api/` folders. Its types are internal by default.
  - `Makhazin.Modules.<Name>.Contracts`, the module's public surface: interfaces, DTOs and integration events.
- **References:**
  - A module references only other modules' `.Contracts`.
  - The host references every module.
  - An architecture test enforces both rules.
- **This replaces "four projects per module" in P0.** The layers are folders, which keeps the solution small; the dependency rule is the same.
- **API style:** controllers, as in the Doctory backend.
  - Every error is a ProblemDetails with a `code` field.
  - Requests are validated with FluentValidation.
  - Time comes from `TimeProvider`, never `DateTime.UtcNow`.
