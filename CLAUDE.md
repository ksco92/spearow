# spearow (`max-lint`)

## Verification before PRs

Run all checks locally before opening or updating a pull request:

```sh
npm run build && npm run lint && npm test && npm pack --dry-run
```

`max-lint` self-hosts on this repository via the `"max-lint"` section in `package.json`; do not add root `eslint.config.*` or `jest.config.*` files.

## Dependency pinning

Pin every entry in `dependencies` and `devDependencies` in `package.json` to an exact version with no `^` or `~` range specifiers (`npm install --save-exact`).

## Versioning (semver `0.y.z`)

While on `0.y.z`, never bump to `1.0.0` without explicit owner approval:

- Breaking changes, architectural changes, or new features bump minor (`0.(y+1).0`).
- Bug fixes, documentation, CI/tooling updates, dependency bumps, and internal refactors bump patch (`0.y.(z+1)`).

## Commit and PR authorship

Do not include AI-attribution strings (`Co-Authored-By`, session URLs, or "Generated with" footers) in commit messages or PR descriptions.
