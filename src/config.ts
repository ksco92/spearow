import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ts from 'typescript';

/**
 * Error thrown when max-lint configuration or tsconfig validation fails.
 */
export class ConfigError extends Error {
    /**
     * Create a configuration error with an actionable message.
     *
     * @param message - Description of the configuration problem and how to fix it.
     */
    public constructor(message: string) {
        super(message);
        this.name = 'ConfigError';
    }
}

/**
 * Supported ESLint and runtime rule presets.
 */
export type Preset = 'node' | 'react';

/**
 * Validated configuration loaded from the `"max-lint"` section of `package.json`.
 */
export interface MaxLintConfig {
    paths: string[];
    testPaths: string[];
    coverageSource: string[];
    coverageOmit: string[];
    coverageDir: string;
    exclude: string[];
    tsconfig: string;
    preset: Preset;
    assertFunctions: string[];
    allowNetworkHosts: string[];
    perFileIgnores: Record<string, string[]>;
    mutateFailUnder: number;
}

const LOCKED_TSCONFIG_FLAGS = new Set<string>([
    'strict',
    'noImplicitAny',
    'strictNullChecks',
    'noImplicitReturns',
]);

const KNOWN_KEYS = new Set<string>([
    'paths',
    'testPaths',
    'coverageSource',
    'coverageOmit',
    'coverageDir',
    'exclude',
    'tsconfig',
    'preset',
    'assertFunctions',
    'allowNetworkHosts',
    'perFileIgnores',
    'mutateFailUnder',
]);

/**
 * Directory names excluded from linting, suite checks, and default ignores.
 *
 * @internal
 */
export const IGNORED_DIRS: readonly string[] = [
    'node_modules',
    'dist',
    'build',
    'coverage',
    'cdk.out',
    '.cdk.staging',
];

const KNOWN_KEYS_LIST = Array.from(KNOWN_KEYS).join(', ');
const TS_NO_INPUTS_CODE = 18003;

/**
 * Check whether a value is a non-null, non-array object.
 *
 * @internal
 * @param value - Value to check.
 * @returns True when `value` is a plain object record.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExistingFile(filePath: string): boolean {
    try {
        return fs.statSync(filePath).isFile();
    } catch {
        return false;
    }
}

/**
 * Check whether a `path.relative` result escapes its base directory.
 *
 * @internal
 * @param rel - Relative path produced by `path.relative`.
 * @returns True when `rel` traverses upward or is absolute.
 */
export function isEscapingRelative(rel: string): boolean {
    return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/**
 * Convert an absolute path to a project-relative POSIX path.
 *
 * @internal
 * @param rootReal - Canonical project root directory.
 * @param filePath - Path inside `rootReal`.
 * @returns Forward-slash relative path.
 */
export function toPosixRelative(rootReal: string, filePath: string): string {
    return path.relative(rootReal, filePath).split(path.sep).join('/');
}

/**
 * Resolve a project directory to its canonical real path.
 *
 * @internal
 * @param cwd - Project directory path.
 * @returns Real canonical path of `cwd`.
 */
export function resolveProjectRoot(cwd: string): string {
    try {
        return fs.realpathSync(cwd);
    } catch {
        throw new ConfigError(`project directory "${cwd}" does not exist.`);
    }
}

function checkAncestorSymlinks(
    rootReal: string,
    resolved: string,
    rawPath: string,
    key: string,
    allowRoot: boolean,
): void {
    let probe = resolved;
    while (true) {
        let stat: fs.Stats | undefined;
        try {
            stat = fs.lstatSync(probe);
        } catch {
            stat = undefined;
        }
        if (stat !== undefined) {
            let realProbe: string;
            try {
                realProbe = fs.realpathSync(probe);
            } catch {
                throw new ConfigError(`"${key}" entry "${rawPath}" contains a broken symlink.`);
            }
            const realRel = path.relative(rootReal, realProbe);
            if (isEscapingRelative(realRel)) {
                throw new ConfigError(
                    `"${key}" entry "${rawPath}" resolves outside the project directory via symlink.`,
                );
            }
            if (!allowRoot && probe === resolved && realRel === '') {
                throw new ConfigError(
                    `"${key}" entry "${rawPath}" resolves to the project root via symlink.`,
                );
            }
            return;
        }
        probe = path.dirname(probe);
    }
}

function resolveContainedPath(
    rootReal: string,
    rawPath: string,
    key: string,
    allowRoot: boolean,
): string {
    if (
        rawPath.trim().length === 0 ||
        path.isAbsolute(rawPath) ||
        rawPath.split(/[\\/]/).includes('..') ||
        /^[A-Za-z]:/.test(rawPath)
    ) {
        throw new ConfigError(
            `"${key}" entry "${rawPath}" must be a non-empty relative path inside the project without ".." traversal.`,
        );
    }

    const resolved = path.resolve(rootReal, rawPath);
    const rel = path.relative(rootReal, resolved);
    if (isEscapingRelative(rel) || (!allowRoot && rel === '')) {
        throw new ConfigError(
            `"${key}" entry "${rawPath}" must stay inside the project directory.`,
        );
    }

    checkAncestorSymlinks(rootReal, resolved, rawPath, key, allowRoot);
    return resolved;
}

function parseStringArray(
    raw: unknown,
    key: string,
    required: boolean,
): string[] {
    if (raw === undefined) {
        if (required) {
            throw new ConfigError(
                `missing required key "${key}" in "max-lint" config (example: "${key}": ["src"]).`,
            );
        }
        return [];
    }

    if (!Array.isArray(raw)) {
        throw new ConfigError(`"${key}" must be an array of non-empty strings.`);
    }

    if (required && raw.length === 0) {
        throw new ConfigError(`"${key}" must be a non-empty array of strings.`);
    }

    const result: string[] = [];
    for (const entry of raw) {
        if (typeof entry !== 'string' || entry.trim().length === 0) {
            throw new ConfigError(`every entry in "${key}" must be a non-empty string.`);
        }
        result.push(entry);
    }

    return result;
}

function parseOptionalString(
    raw: unknown,
    key: string,
    fallback: string,
): string {
    if (raw === undefined) {
        return fallback;
    }

    if (typeof raw !== 'string' || raw.trim().length === 0) {
        throw new ConfigError(`"${key}" must be a non-empty string.`);
    }

    return raw;
}

function parsePreset(raw: unknown): Preset {
    if (raw === undefined) {
        return 'node';
    }

    if (raw === 'node' || raw === 'react') {
        return raw;
    }

    throw new ConfigError(`"preset" must be "node" or "react" (got ${JSON.stringify(raw)}).`);
}

/**
 * Validate a mutation score threshold between 0 and 100 inclusive.
 *
 * @param value - Raw value to validate.
 * @param fieldName - Config key or CLI option label used in error messages.
 * @returns Validated finite score threshold in `[0, 100]`.
 */
export function validateFailUnder(value: unknown, fieldName: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
        const formatted = typeof value === 'number' ? String(value) : JSON.stringify(value);
        throw new ConfigError(
            `${fieldName} must be a finite number between 0 and 100 (got ${formatted}).`,
        );
    }
    return value;
}

function parsePerFileIgnores(raw: unknown): Record<string, string[]> {
    if (raw === undefined) {
        return {};
    }

    if (!isPlainObject(raw)) {
        throw new ConfigError('"perFileIgnores" must be an object mapping globs to rule arrays.');
    }

    const entries: [string, string[]][] = [];
    for (const [
        glob,
        rules,
    ] of Object.entries(raw)) {
        if (
            glob.trim().length === 0 ||
            path.isAbsolute(glob) ||
            glob.startsWith('\\') ||
            glob.endsWith('/') ||
            glob.endsWith('\\')
        ) {
            throw new ConfigError(
                `invalid glob "${glob}" in "perFileIgnores": globs must be non-empty relative patterns not ending in "/".`,
            );
        }

        const parsedRules = parseStringArray(rules, `perFileIgnores["${glob}"]`, true);
        entries.push([
            glob,
            parsedRules,
        ]);
    }

    return Object.fromEntries(entries);
}

/**
 * Verify every path entry stays contained inside `rootReal` and exists on disk.
 *
 * @internal
 * @param rootReal - Canonical project root directory.
 * @param cwd - User-facing project root directory used in error messages.
 * @param entries - Relative paths to validate.
 * @param key - Config key or option label used in error messages.
 */
export function assertContainedPathsExist(
    rootReal: string,
    cwd: string,
    entries: string[],
    key: string,
): void {
    for (const entry of entries) {
        const resolved = resolveContainedPath(rootReal, entry, key, true);
        if (!fs.existsSync(resolved)) {
            throw new ConfigError(
                `path "${entry}" in "${key}" does not exist relative to ${cwd}.`,
            );
        }
    }
}

function readMaxLintSection(cwd: string): Record<string, unknown> {
    const pkgPath = path.join(cwd, 'package.json');
    let rawText: string;
    try {
        rawText = fs.readFileSync(pkgPath, 'utf8');
    } catch {
        throw new ConfigError(
            `could not read ${pkgPath}; run max-lint from a directory containing package.json.`,
        );
    }

    let pkg: unknown;
    try {
        pkg = JSON.parse(rawText);
    } catch (error: unknown) {
        throw new ConfigError(`invalid JSON in ${pkgPath}: ${(error as SyntaxError).message}`);
    }

    if (!isPlainObject(pkg)) {
        throw new ConfigError(`${pkgPath} must contain a JSON object.`);
    }

    const rawSection = pkg['max-lint'];
    if (rawSection === undefined) {
        throw new ConfigError(
            `missing "max-lint" object in ${pkgPath}; add a "max-lint" section with at least "paths".`,
        );
    }

    if (!isPlainObject(rawSection)) {
        throw new ConfigError(`"max-lint" in ${pkgPath} must be a JSON object.`);
    }

    for (const key of Object.keys(rawSection)) {
        if (!KNOWN_KEYS.has(key)) {
            throw new ConfigError(
                `unknown key "${key}" in "max-lint" config; supported keys are: ${KNOWN_KEYS_LIST}.`,
            );
        }
    }

    return rawSection;
}

/**
 * Load and validate the `"max-lint"` configuration from `package.json` in `cwd`.
 *
 * @param cwd - Project root directory containing `package.json`.
 * @returns Validated configuration with defaults applied.
 */
export function loadConfig(cwd: string): MaxLintConfig {
    const rawSection = readMaxLintSection(cwd);
    const rootReal = resolveProjectRoot(cwd);

    const paths = parseStringArray(rawSection.paths, 'paths', true);
    const testPaths = parseStringArray(rawSection.testPaths, 'testPaths', false);
    const coverageSource = parseStringArray(rawSection.coverageSource, 'coverageSource', false);
    const coverageOmit = parseStringArray(rawSection.coverageOmit, 'coverageOmit', false);
    const exclude = parseStringArray(rawSection.exclude, 'exclude', false);
    const assertFunctions = parseStringArray(rawSection.assertFunctions, 'assertFunctions', false);
    const allowNetworkHosts = parseStringArray(rawSection.allowNetworkHosts, 'allowNetworkHosts', false);
    const coverageDir = parseOptionalString(rawSection.coverageDir, 'coverageDir', 'coverage');
    const tsconfig = parseOptionalString(rawSection.tsconfig, 'tsconfig', 'tsconfig.json');
    const preset = parsePreset(rawSection.preset);
    const perFileIgnores = parsePerFileIgnores(rawSection.perFileIgnores);
    const mutateFailUnder = rawSection.mutateFailUnder === undefined
        ? 100
        : validateFailUnder(rawSection.mutateFailUnder, '"mutateFailUnder"');

    assertContainedPathsExist(rootReal, cwd, paths, 'paths');
    assertContainedPathsExist(rootReal, cwd, testPaths, 'testPaths');
    resolveContainedPath(rootReal, coverageDir, 'coverageDir', false);

    const resolvedTsconfig = resolveContainedPath(rootReal, tsconfig, 'tsconfig', false);
    if (!isExistingFile(resolvedTsconfig)) {
        throw new ConfigError(
            `tsconfig file "${tsconfig}" does not exist relative to ${cwd}.`,
        );
    }

    return {
        paths,
        testPaths,
        coverageSource,
        coverageOmit,
        coverageDir,
        exclude,
        tsconfig,
        preset,
        assertFunctions,
        allowNetworkHosts,
        perFileIgnores,
        mutateFailUnder,
    };
}

/**
 * Ensure test and coverage configuration is present before running tests.
 *
 * @param config - Validated max-lint configuration.
 */
export function validateTestConfig(config: MaxLintConfig): void {
    if (config.testPaths.length === 0) {
        throw new ConfigError(
            '"testPaths" must be configured to run tests (example: "testPaths": ["test"] in "max-lint").',
        );
    }

    if (config.coverageSource.length === 0) {
        throw new ConfigError(
            '"coverageSource" must be configured to run tests (example: "coverageSource": ["src"] in "max-lint").',
        );
    }
}

function getPropertyNameText(name: ts.PropertyName): string | undefined {
    if (ts.isStringLiteral(name) || ts.isIdentifier(name)) {
        return name.text;
    }
    return undefined;
}

function assertNoDisabledLockedFlags(rootReal: string, filePath: string): void {
    const raw = ts.sys.readFile(filePath);
    if (raw === undefined) {
        throw new ConfigError(`failed to read tsconfig "${filePath}".`);
    }

    const sourceFile = ts.parseJsonText(filePath, raw) as ts.JsonSourceFile & {
        parseDiagnostics?: readonly ts.Diagnostic[];
    };
    if (sourceFile.parseDiagnostics && sourceFile.parseDiagnostics.length > 0) {
        const detail = sourceFile.parseDiagnostics
            .map((diag) => ts.flattenDiagnosticMessageText(diag.messageText, '\n'))
            .join('; ');
        throw new ConfigError(`failed to parse tsconfig "${filePath}": ${detail}`);
    }

    const rootExpr = sourceFile.statements[0]?.expression;
    if (!rootExpr || !ts.isObjectLiteralExpression(rootExpr)) {
        throw new ConfigError(`failed to read tsconfig "${filePath}": config must be a JSON object.`);
    }

    const rel = path.relative(rootReal, filePath);
    const displayPath = isEscapingRelative(rel) ? filePath : rel;

    for (const prop of rootExpr.properties) {
        if (
            !ts.isPropertyAssignment(prop) ||
            getPropertyNameText(prop.name) !== 'compilerOptions' ||
            !ts.isObjectLiteralExpression(prop.initializer)
        ) {
            continue;
        }

        for (const opt of prop.initializer.properties) {
            if (!ts.isPropertyAssignment(opt)) {
                continue;
            }
            const optName = getPropertyNameText(opt.name);
            if (
                optName !== undefined &&
                LOCKED_TSCONFIG_FLAGS.has(optName) &&
                opt.initializer.kind === ts.SyntaxKind.FalseKeyword
            ) {
                throw new ConfigError(
                    `tsconfig "${displayPath}" sets "${optName}: false", which is forbidden by max-lint; remove "${optName}" or set it to true.`,
                );
            }
        }
    }
}

/**
 * Parse a resolved tsconfig file and return its command line together with its extends file chain.
 *
 * @internal
 * @param configPath - Canonical real path to the tsconfig file.
 * @returns Parsed TypeScript command line and unique file paths in the extends chain.
 */
export function readTsconfigWithChain(configPath: string): {
    parsed: ts.ParsedCommandLine;
    chain: string[];
} {
    const configSourceFile = ts.readJsonConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonSourceFileConfigFileContent(
        configSourceFile,
        ts.sys,
        path.dirname(configPath),
        undefined,
        configPath,
    );
    const chain = Array.from(new Set<string>([
        configPath,
        ...(configSourceFile.extendedSourceFiles ?? []),
    ]));
    return {
        parsed,
        chain,
    };
}

/**
 * Parse a tsconfig file and verify no locked strictness flag is disabled anywhere in its extends chain.
 *
 * @param cwd - Project root directory.
 * @param relPath - Path to the tsconfig file relative to `cwd`.
 * @returns Parsed TypeScript command line with locked strictness options enabled.
 */
export function validateTsconfig(cwd: string, relPath: string): ts.ParsedCommandLine {
    const rootReal = resolveProjectRoot(cwd);
    const resolvedPath = resolveContainedPath(rootReal, relPath, 'tsconfig', false);
    if (!isExistingFile(resolvedPath)) {
        throw new ConfigError(`failed to read tsconfig "${relPath}": file does not exist.`);
    }

    const configPath = fs.realpathSync(resolvedPath);
    const {
        parsed,
        chain,
    } = readTsconfigWithChain(configPath);

    const errors = parsed.errors.filter((diag) => diag.code !== TS_NO_INPUTS_CODE);
    if (errors.length > 0) {
        const messages = errors
            .map((diag) => ts.flattenDiagnosticMessageText(diag.messageText, '\n'))
            .join('; ');
        throw new ConfigError(`invalid tsconfig "${relPath}": ${messages}`);
    }

    for (const filePath of chain) {
        assertNoDisabledLockedFlags(rootReal, filePath);
    }

    parsed.options.strict = true;
    parsed.options.noImplicitAny = true;
    parsed.options.strictNullChecks = true;
    parsed.options.noImplicitReturns = true;

    return parsed;
}
