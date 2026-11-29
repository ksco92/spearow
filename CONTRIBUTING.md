# Contributing to max-lint

## Prerequisites

- Node.js `>=22.14` (see `.nvmrc` for the repository's default runtime, Node 24).
- npm (included with Node.js).

## Local setup

```sh
npm ci
npm run build
```

## Development workflow

Run the build, lint, and test checks before opening or updating a pull request:

```sh
npm run build
npm run lint
npm test
npm pack --dry-run
```

Available npm scripts:

- `npm run build` — Compile `src/**/*.ts` into `dist/` using `tsconfig.build.json`.
- `npm run lint` — Run `node bin/max-lint.js lint --check` (ESLint and `tsc` type-checking without writing fixes).
- `npm run lint:fix` — Run `node bin/max-lint.js lint` to apply ESLint autofixes and re-run type-checking.
- `npm test` — Run `node bin/max-lint.js test` (Jest with the 95% global coverage floor).
- `npm run clean` — Remove generated `dist/` and `coverage/` directories.
- `npm pack --dry-run` — Inspect the files included in the published package tarball.

`spearow` self-hosts `max-lint` via the `"max-lint"` section in `package.json`, so there are no separate root `eslint.config.*` or `jest.config.*` files.

## Dependency policy

Every dependency and devDependency in `package.json` must be pinned to an exact version (no `^` or `~` ranges). When adding or updating a package, install with `--save-exact` and commit the updated `package-lock.json`.
