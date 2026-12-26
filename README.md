# max-lint

[![CI](https://img.shields.io/github/actions/workflow/status/ksco92/spearow/ci.yml?branch=main&label=CI)](https://github.com/ksco92/spearow/actions/workflows/ci.yml)
[![coverage](https://codecov.io/gh/ksco92/spearow/branch/main/graph/badge.svg)](https://codecov.io/gh/ksco92/spearow)
[![npm](https://img.shields.io/npm/v/max-lint.svg)](https://www.npmjs.com/package/max-lint)
[![last commit](https://img.shields.io/github/last-commit/ksco92/spearow.svg)](https://github.com/ksco92/spearow/commits/main)
[![license](https://img.shields.io/github/license/ksco92/spearow.svg)](LICENSE)

**One command that runs ESLint, TypeScript type-checking, and Jest with a single shared configuration.**

Every tool is pinned to an exact version.

Status (December 2026): max-lint is published on [npm](https://www.npmjs.com/package/max-lint) (0.2.0 added test network isolation and suite/lockfile checks; 0.3.0 added bundled code-health ESLint rules; 0.4.0 adds TypeScript mutation testing via `max-lint mutate`). The `lint` command runs ESLint (including the bundled `max-lint/*` rules), TypeScript strict type-checking, suite hygiene checks (`MXL024`, `MXL026`–`MXL028`), and `package-lock.json` sync (`MXL029`); the `test` command runs Jest with outbound network blocking and a 95% coverage floor; `mutate` runs AST-based mutation testing against an isolated copy of the project with a default 100% score floor; and a bare `max-lint` runs `lint` followed by `test`.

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

Run lint (with autofix) followed by tests in one command (exits `0` with the same Jest summary once lint passes):

```sh
npx max-lint
```

## Configuration

Configure `max-lint` under the `"max-lint"` object in `package.json`. Unknown keys or paths escaping the project (including via symlinks) fail with exit code `2`.

| Key | Type | Required / Default | Meaning |
| --- | --- | --- | --- |
| `paths` | `string[]` | Required (non-empty) | Project-relative source directories or files passed to ESLint, and default targets and `--diff` scope for `max-lint mutate`. |
| `testPaths` | `string[]` | Optional (`[]`); required for `test`, bare `max-lint`, and `mutate` (unless `--tests` is passed) | Project-relative test files or directories passed to ESLint, suite hygiene checks, and Jest `testMatch` (excluded from mutation targets). |
| `coverageSource` | `string[]` | Optional (`[]`); required for `test` and bare `max-lint` | Glob patterns passed to Jest `collectCoverageFrom`. |
| `coverageOmit` | `string[]` | Optional (`[]`) | Glob patterns excluded from Jest coverage (`!<glob>`). |
| `coverageDir` | `string` | Optional (`"coverage"`) | Relative directory inside the project (no `..` traversal or root `.`) for coverage reports. |
| `exclude` | `string[]` | Optional (`[]`) | Extra ESLint `ignores` globs appended after built-in ignores (also skipped by suite hygiene checks and `max-lint mutate`). |
| `tsconfig` | `string` | Optional (`"tsconfig.json"`) | Project-relative TypeScript config inside the project, validated and passed to ESLint, `tsc`, and `ts-jest`. |
| `preset` | `"node" \| "react"` | Optional (`"node"`) | Selects Node rules/`node` Jest env or adds React ESLint/hooks rules, browser globals, and `jsdom`. |
| `assertFunctions` | `string[]` | Optional (`[]`) | Extra assertion function patterns allowed by `jest/expect-expect`. |
| `allowNetworkHosts` | `string[]` | Optional (`[]`) | Hostnames allowed for outbound TCP/HTTP/HTTPS/`fetch` calls during tests (case-insensitive exact match). |
| `perFileIgnores` | `Record<string, string[]>` | Optional (`{}`) | Relative file globs mapped to non-empty lists of ESLint rule IDs to disable. |
| `mutateFailUnder` | `number` | Optional (`100`) | Minimum mutation score in `[0, 100]` required by `max-lint mutate` (overridden by `--fail-under`). |

## Bundled style and rules

`max-lint` pins ESLint 10, TypeScript, `@typescript-eslint`, Jest 30, `ts-jest`, and all bundled plugins to exact versions in [`package.json`](package.json). Any `eslint.config.*`, `jest.config.*`, or `package.json` `"jest"` config in the target project is ignored, and built-in ignores skip `**/*.js`, `**/*.mjs`, `**/*.cjs`, `**/*.d.ts`, `node_modules/**`, `dist/**`, `build/**`, `coverage/**`, `cdk.out/**`, and `.cdk.staging/**`.

- **Formatting and JS rules:** 4-space indentation, single quotes, trailing commas on multiline syntax, multiline object/array rules (`array-bracket-newline` minItems 1, `array-element-newline` minItems 2, `object-curly-newline` minProperties 1, `object-property-newline`), `max-depth` 4, `no-empty`, `eqeqeq` (`always`), `no-warning-comments` (`todo`, `fixme`, `xxx`, `hack` in non-test files), and errors on unused `eslint-disable` directives.
- **TypeScript:** `@typescript-eslint` recommended rules plus `no-explicit-any`, `no-floating-promises`, `no-misused-promises`, `explicit-module-boundary-types`, `consistent-type-imports` (`type-imports` with `inline-type-imports`), `member-ordering` (`constructor`, `public-method`, `protected-method`, `private-method`), and `no-unused-vars` allowing `_`-prefixed names, followed by `tsc --noEmit`.
- **Code-health and structure (`max-lint`):** `max-comment-ratio` (files with at least 20 non-blank lines where pure comment and JSDoc prose lines exceed 40%, excluding JSDoc tags and delimiters), `max-function-lines` (non-test functions, methods, and arrow functions capped at 60 non-blank, non-comment body lines excluding nested functions and classes), `max-jsdoc-prose` (function/method JSDoc prose capped at 4 lines, and unexported helper prose capped at its body line count), `no-documented-absence` (rejects `@throws`/`@exception` absence tags and `Panics`/`Throws`/`Raises` absence comments), `no-single-use-helper` (unexported top-level non-recursive one-statement helpers referenced at most once), `no-constant-alias` (unexported top-level bare `UPPER_SNAKE` identifier aliases), and `no-stateless-wrapper-class` (`*Manager`/`*Helper`/`*Handler`/`*Service` classes with no constructor, no fields/properties, no `extends`, and 1–2 methods).
- **Imports (`import-x`):** `no-cycle`, `no-duplicates`, and `order` with blank lines between `builtin`, `external`, `internal`, and relative groups.
- **JSDoc (`eslint-plugin-jsdoc`):** requires JSDoc blocks with `@param` and `@returns` descriptions on exported functions, classes, public methods, interfaces, type aliases, and enums.
- **Tests (`*.test.ts`, `*.test.tsx`):** `eslint-plugin-jest` recommended rules (`jest/expect-expect` with `assertFunctions`), with JSDoc requirements, `explicit-module-boundary-types`, `no-warning-comments`, and `max-lint/max-function-lines` relaxed.
- **React (`preset: "react"`):** adds browser globals, JSX parsing, `@eslint-react/eslint-plugin` `recommended-typescript`, `@eslint-react/no-class-component`, `eslint-plugin-react-hooks` (`rules-of-hooks`, `exhaustive-deps`), `{react,react-*,react-*/**}` import grouping, and `jest-environment-jsdom`.
- **Locked `tsconfig` flags:** rejects `false` anywhere in the `extends` chain (via TypeScript's config parser and AST) for `strict`, `noImplicitAny`, `strictNullChecks`, and `noImplicitReturns`, and enables all four during type-checking.
- **Suite and lockfile checks (`lint`):** after ESLint and `tsc` pass, read-only AST/JSON checks report `MXL024` (vacuous assertions such as `expect(true).toBe(true)` or pure self-comparisons), `MXL026` (duplicate fully-qualified test names within a file or across `testPaths`), `MXL027` (duplicate top-level test helpers with `>= 5` statements or `>= 10` non-blank body lines across 2+ files), `MXL028` (loops over literal arrays of `>= 2` items containing `expect(...)`, or `>= 3` sibling tests with identical constant-normalized bodies), and `MXL029` (invalid/non-object `package-lock.json`, or `version`/`packages[""].version` mismatch against `package.json`).
- **Network isolation (`test`):** injects `bin/block-network.js` via `setupFilesAfterEnv` to block `net.Socket.prototype.connect`, `http.request`/`http.get`, `https.request`/`https.get`, and `globalThis.fetch` with `NetworkBlockedError`, while allowing Unix domain sockets and hostnames listed in `allowNetworkHosts`.
- **Coverage floor (`test`):** sets Jest `roots` to `['<rootDir>']` so unimported files matching `coverageSource` are measured, requires 95% global coverage across statements, branches, functions, and lines (`html`, `text-summary`, `text`, `lcov`, `json-summary`), and fails when zero statements are measured.
- **Mutation testing (`mutate`):** parses TypeScript/TSX ASTs with bundled TypeScript (skipping type-only nodes, `declare`/`import`/`export { ... }` re-export/`enum` declarations, `*.d.ts`/`*.test.*`/`*.spec.*` files, `testPaths`/`--tests`, and `exclude` patterns), mutates arithmetic/equality/comparison/logical/boolean/unary operators inside an isolated temporary workspace copy without modifying the working tree, runs bundled Jest with network isolation (failing fast on baseline test failure), caches per-mutant killed/survived outcomes under `node_modules/.cache/max-lint/mutate-cache.json` (when `node_modules` exists) unless `--no-cache` is passed, and fails on any timeout, execution error, or score below `mutateFailUnder` / `--fail-under`.

## Commands and exit codes

| Command | Behavior |
| --- | --- |
| `max-lint` | Run `lint` with autofix, then `test` if lint passes. |
| `max-lint --check` | Run `lint --check`, then `test` if lint passes. |
| `max-lint lint` | Run ESLint with autofix, `tsc --noEmit`, then suite and lockfile checks (`MXL024`, `MXL026`–`MXL029`). |
| `max-lint lint --check` | Run ESLint without writing files, `tsc --noEmit`, then suite and lockfile checks (`MXL024`, `MXL026`–`MXL029`). |
| `max-lint test` | Run Jest with outbound network blocking and coverage enforcement (`--no-cache`). |
| `max-lint mutate [paths... \| --diff <ref>] [--tests <path>...] [--fail-under <score>] [--no-cache]` | Run AST-based mutation testing on positional target paths or git-changed TypeScript files under the configured `"paths"` key against `<ref>` (repeatable `--tests`, score floor override, cache bypass). |
| `max-lint -V`, `--version` | Print the installed version (`max-lint <version>`). |
| `max-lint -h`, `--help` | Print CLI usage. |

Exit codes: `0` when all steps pass (or for `-V`/`-h`, or when `mutate --diff` finds no changed TypeScript files), `1` on lint, type, suite/lockfile, test, coverage, or mutation failure, and `2` on invalid CLI arguments, invalid `"max-lint"` config, git diff failure, or weakened `tsconfig` flags.

## Known limitations

- `eslint-plugin-jsx-a11y` is not bundled yet because its peer dependency caps at ESLint 9.
- `max-lint test` and `max-lint mutate` execute project test code, and `tsconfig` files and `extends` targets are loaded as trusted project configuration.
- `typescript` is pinned at `6.0.3`, the maximum version supported by `@typescript-eslint` 8.x and `ts-jest` 29.x.

## Contributing

Maintained by Rodrigo Carvajal. See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, build, lint, test, and dependency-pinning rules, and open bug reports or feature requests on [GitHub issues](https://github.com/ksco92/spearow/issues).

## License

MIT. See [LICENSE](LICENSE).
