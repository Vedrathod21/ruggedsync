# Contributing Guidelines

Thank you for your interest in contributing to **RUGGEDSYNC FIELD LAYER** (Cloud Dynasty Architecture)!

## How to Contribute

1. Fork the repository.
2. Clone your fork.
3. Create a new branch (`git checkout -b feat/your-change` or `fix/your-bug`).
4. Make your changes.
5. Test your changes (`npm run lint && npm run verify`).
6. Commit your changes with a clear, concise message.
7. Open a Pull Request.

## Code Guidelines

- Write clean, readable, and strongly typed code (TypeScript in `src/`).
- Follow existing coding conventions and preserve backward compatibility with existing public APIs.
- Keep financial calculations in exact integer minor units (`toCents` / `fromCents`).
- Never hardcode secrets, tokens, or credentials; read configuration from `process.env`.
- Never silently overwrite conflicting user data or report unconfirmed uploads as successful.
- Add comments where logic or invariants are non-obvious.
- Update documentation (`README.md`, `FAQ.md`, or `docs/`) when adding or changing public APIs.
- Test before submitting changes:
  - `npm run lint` — TypeScript strict type-check (`tsc --noEmit`)
  - `npm run verify` — compiles `dist/`, runs Vitest (`tests/`), and runs Node tests (`tests-js/`)
  - Optional: `node scripts/benchmark.cjs` and `node scripts/simulate_scenarios.cjs` when touching queue, search, note-merge, or sync hot paths.

## Reporting Issues

Use GitHub Issues with the [Bug Report Template](.github/ISSUE_TEMPLATE/bug_report.md) to report bugs or suggest features. Please redact any sensitive customer info, emails, or tokens from logs.

Thank you for helping improve this project!
