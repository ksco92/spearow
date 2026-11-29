# max-lint

[![CI](https://img.shields.io/github/actions/workflow/status/ksco92/spearow/ci.yml?branch=main&label=CI)](https://github.com/ksco92/spearow/actions/workflows/ci.yml)
[![coverage](https://codecov.io/gh/ksco92/spearow/branch/main/graph/badge.svg)](https://codecov.io/gh/ksco92/spearow)
[![last commit](https://img.shields.io/github/last-commit/ksco92/spearow.svg)](https://github.com/ksco92/spearow/commits/main)
[![license](https://img.shields.io/github/license/ksco92/spearow.svg)](LICENSE)

**One command that runs ESLint, TypeScript type-checking, and Jest with a single shared configuration.** Every tool is pinned to an exact version.

Status (November 2026): max-lint 0.1.0 is ready for initial npm release. The `lint` command runs ESLint and TypeScript strict type-checking with the bundled rules, the `test` command runs Jest with a 95% coverage floor, and a bare `max-lint` runs both.

## Contents

- [Install](#install)
- [Usage](#usage)
- [Configuration](#configuration)
- [Bundled style and rules](#bundled-style-and-rules)
- [Commands and exit codes](#commands-and-exit-codes)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

## Install

Requires Node.js 22.14 or newer.

```sh
npm install --save-dev max-lint
```

## Usage

Create `package.json`, `tsconfig.json`, `src/stock.ts`, and `test/stock.test.ts` in a project with `max-lint` installed:

`package.json`:

```json
{
  "name": "stock-demo",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "lint": "max-lint lint --check",
    "lint:fix": "max-lint lint",
    "test": "max-lint test"
  },
  "max-lint": {
    "paths": ["src"],
    "testPaths": ["test"],
    "coverageSource": ["src/**/*.ts"]
  }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["jest"]
  },
  "include": ["src/**/*.ts", "test/**/*.ts"]
}
```

`src/stock.ts`:

```ts
/**
 * Format a stock ticker and share count.
 *
 * @param symbol - Stock ticker symbol.
 * @param shares - Number of shares held.
 * @returns Formatted holding label.
 */
export function formatHolding(symbol: string, shares: number): string {
  const sep = ": ";
  return symbol + sep + String(shares);
}
```

`test/stock.test.ts`:

```ts
import {
    formatHolding,
} from '../src/stock';

describe('formatHolding', () => {
    it('formats symbol and share count', () => {
        expect(formatHolding('AAPL', 10)).toBe('AAPL: 10');
    });
});
```

Outputs shown here use `<project-dir>` for the absolute project directory and `<seconds>` for elapsed Jest runtime.

Check formatting and types without modifying files (`exit 1` when diagnostics exist):

```sh
npx max-lint lint --check
```

```text
<project-dir>/src/stock.ts
   9:1   error  Expected indentation of 4 spaces but found 2  indent
   9:15  error  Strings must use singlequote                  quotes
  10:1   error  Expected indentation of 4 spaces but found 2  indent

✖ 3 problems (3 errors, 0 warnings)
  3 errors and 0 warnings potentially fixable with the `--fix` option.
```

Apply autofixes and run `tsc` type-checking (`exit 0` with no output once clean):

```sh
npx max-lint lint
```

Run Jest with the 95% global coverage floor:

```sh
npx max-lint test
```

```text
PASS test/stock.test.ts
  formatHolding
    ✓ formats symbol and share count (1 ms)


=============================== Coverage summary ===============================
Statements   : 100% ( 3/3 )
Branches     : 100% ( 0/0 )
Functions    : 100% ( 1/1 )
Lines        : 100% ( 3/3 )
================================================================================
----------|---------|----------|---------|---------|-------------------
File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s 
----------|---------|----------|---------|---------|-------------------
All files |     100 |      100 |     100 |     100 |                   
 stock.ts |     100 |      100 |     100 |     100 |                   
----------|---------|----------|---------|---------|-------------------
Test Suites: 1 passed, 1 total
Tests:       1 passed, 1 total
Snapshots:   0 total
Time:        <seconds> s
Ran all test suites.
```

Run lint (with autofix) followed by tests in one command:

```sh
npx max-lint
```

```text
PASS test/stock.test.ts
  formatHolding
    ✓ formats symbol and share count (1 ms)


=============================== Coverage summary ===============================
Statements   : 100% ( 3/3 )
Branches     : 100% ( 0/0 )
Functions    : 100% ( 1/1 )
Lines        : 100% ( 3/3 )
================================================================================
----------|---------|----------|---------|---------|-------------------
File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s 
----------|---------|----------|---------|---------|-------------------
All files |     100 |      100 |     100 |     100 |                   
 stock.ts |     100 |      100 |     100 |     100 |                   
----------|---------|----------|---------|---------|-------------------
Test Suites: 1 passed, 1 total
Tests:       1 passed, 1 total
Snapshots:   0 total
Time:        <seconds> s
Ran all test suites.
```

## Configuration

Configure `max-lint` under the `"max-lint"` object in `package.json`. Unknown keys or paths escaping the project (including via symlinks) fail with exit code `2`.

| Key | Type | Required / Default | Meaning |
| --- | --- | --- | --- |
| `paths` | `string[]` | Required (non-empty) | Project-relative source directories or files passed to ESLint. |
| `testPaths` | `string[]` | Optional (`[]`); required for `test` and bare `max-lint` | Project-relative test files or directories passed to ESLint and Jest `testMatch`. |
| `coverageSource` | `string[]` | Optional (`[]`); required for `test` and bare `max-lint` | Glob patterns passed to Jest `collectCoverageFrom`. |
| `coverageOmit` | `string[]` | Optional (`[]`) | Glob patterns excluded from Jest coverage (`!<glob>`). |
| `coverageDir` | `string` | Optional (`"coverage"`) | Relative directory inside the project (no `..` traversal or root `.`) for coverage reports. |
| `exclude` | `string[]` | Optional (`[]`) | Extra ESLint `ignores` globs appended after built-in ignores. |
| `tsconfig` | `string` | Optional (`"tsconfig.json"`) | Project-relative TypeScript config inside the project, validated and passed to ESLint, `tsc`, and `ts-jest`. |
| `preset` | `"node" \| "react"` | Optional (`"node"`) | Selects Node rules/`node` Jest env or adds React ESLint/hooks rules, browser globals, and `jsdom`. |
| `assertFunctions` | `string[]` | Optional (`[]`) | Extra assertion function patterns allowed by `jest/expect-expect`. |
| `perFileIgnores` | `Record<string, string[]>` | Optional (`{}`) | Relative file globs mapped to non-empty lists of ESLint rule IDs to disable. |

## Bundled style and rules

`max-lint` pins ESLint 10, TypeScript `6.0.3`, `@typescript-eslint`, Jest 30, `ts-jest`, and all bundled plugins to exact versions in [`package.json`](package.json). Any `eslint.config.*`, `jest.config.*`, or `package.json` `"jest"` config in the target project is ignored, and built-in ignores skip `**/*.js`, `**/*.mjs`, `**/*.cjs`, `**/*.d.ts`, `node_modules/**`, `dist/**`, `build/**`, `coverage/**`, `cdk.out/**`, and `.cdk.staging/**`.

- **Formatting and JS rules:** 4-space indentation, single quotes, trailing commas on multiline syntax, multiline object/array rules (`array-bracket-newline` minItems 1, `array-element-newline` minItems 2, `object-curly-newline` minProperties 1, `object-property-newline`), `max-depth` 4, `no-warning-comments` (`todo`, `fixme`, `xxx`, `hack` in non-test files), and errors on unused `eslint-disable` directives.
- **TypeScript:** `@typescript-eslint` recommended rules plus `no-explicit-any`, `no-floating-promises`, `no-misused-promises`, `explicit-module-boundary-types`, and `no-unused-vars` allowing `_`-prefixed names, followed by `tsc --noEmit`.
- **Imports (`import-x`):** `no-cycle`, `no-duplicates`, and `order` with blank lines between `builtin`, `external`, `internal`, and relative groups.
- **JSDoc (`eslint-plugin-jsdoc`):** requires JSDoc blocks with `@param` and `@returns` descriptions on exported functions, classes, public methods, interfaces, type aliases, and enums.
- **Tests (`*.test.ts`, `*.test.tsx`):** `eslint-plugin-jest` recommended rules (`jest/expect-expect` with `assertFunctions`), with JSDoc requirements, `explicit-module-boundary-types`, and `no-warning-comments` relaxed.
- **React (`preset: "react"`):** adds browser globals, JSX parsing, `@eslint-react/eslint-plugin` `recommended-typescript`, `@eslint-react/no-class-component`, `eslint-plugin-react-hooks` (`rules-of-hooks`, `exhaustive-deps`), `{react,react-*,react-*/**}` import grouping, and `jest-environment-jsdom`.
- **Locked `tsconfig` flags:** rejects `false` anywhere in the `extends` chain (via TypeScript's config parser and AST) for `strict`, `noImplicitAny`, `strictNullChecks`, and `noImplicitReturns`, and enables all four during type-checking.
- **Coverage floor (`test`):** sets Jest `roots` to `['<rootDir>']` so unimported files matching `coverageSource` are measured, requires 95% global coverage across statements, branches, functions, and lines (`html`, `text-summary`, `text`, `lcov`, `json-summary`), and fails when zero statements are measured.

## Commands and exit codes

| Command | Behavior |
| --- | --- |
| `max-lint` | Run `lint` with autofix, then `test` if lint passes. |
| `max-lint --check` | Run `lint --check`, then `test` if lint passes. |
| `max-lint lint` | Run ESLint with autofix, then `tsc --noEmit`. |
| `max-lint lint --check` | Run ESLint without writing files, then `tsc --noEmit`. |
| `max-lint test` | Run Jest with coverage enforcement (`--no-cache`). |
| `max-lint -V`, `--version` | Print the installed version (for example `max-lint 0.1.0`). |
| `max-lint -h`, `--help` | Print CLI usage. |

Exit codes: `0` when all steps pass (or for `-V`/`-h`), `1` on lint, type, test, or coverage failure, and `2` on invalid CLI arguments, invalid `"max-lint"` config, or weakened `tsconfig` flags.

## Known limitations

- `eslint-plugin-jsx-a11y` is not bundled yet because its peer dependency caps at ESLint 9 while `max-lint` bundles ESLint 10.
- `max-lint test` executes project test code, and `tsconfig` files and `extends` targets are loaded as trusted project configuration.
- `typescript` is pinned at `6.0.3`, the maximum version supported by `@typescript-eslint` 8.x and `ts-jest` 29.x.

## Contributing

Maintained by Rodrigo Carvajal. See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, build, lint, test, and dependency-pinning rules, and open bug reports or feature requests on [GitHub issues](https://github.com/ksco92/spearow/issues).

## License

MIT. See [LICENSE](LICENSE).
