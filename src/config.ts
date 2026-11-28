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
    perFileIgnores: Record<string, string[]>;
}

/**
 * TypeScript compiler flags that max-lint refuses to allow disabled.
 */
export const LOCKED_TSCONFIG_FLAGS = [
    'strict',
    'noImplicitAny',
    'strictNullChecks',
    'noImplicitReturns',
] as const;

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
    'perFileIgnores',
]);

const KNOWN_KEYS_LIST = Array.from(KNOWN_KEYS).join(', ');
const TS_NO_INPUTS_CODE = 18003;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExistingFile(filePath: string): boolean {
    try {
        return fs.statSync(filePath).isFile();
    } catch {
        return false;
    }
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

function assertPathsExist(cwd: string, entries: string[], key: string): void {
    for (const entry of entries) {
        const resolved = path.resolve(cwd, entry);
        if (!fs.existsSync(resolved)) {
            throw new ConfigError(
                `path "${entry}" in "${key}" does not exist relative to ${cwd}.`,
            );
        }
    }
}

function resolveExtendsPath(fromFile: string, specifier: string): string | undefined {
    const dir = path.dirname(fromFile);
    if (specifier.startsWith('./') || specifier.startsWith('../') || path.isAbsolute(specifier)) {
        const base = path.resolve(dir, specifier);
        return isExistingFile(base) ? base : `${base}.json`;
    }

    const pkgCandidates = [
        specifier,
        `${specifier}.json`,
        `${specifier}/tsconfig.json`,
    ];
    for (const candidate of pkgCandidates) {
        try {
            return require.resolve(candidate, {
                paths: [
                    dir,
                ],
            });
        } catch {
            // Try the next candidate form.
        }
    }

    return undefined;
}

function checkExtendsChain(
    cwd: string,
    filePath: string,
    visited: Set<string>,
): void {
    const canonical = path.resolve(filePath);
    if (visited.has(canonical)) {
        return;
    }
    visited.add(canonical);

    const readResult = ts.readConfigFile(canonical, ts.sys.readFile);
    const configObj = readResult.config as Record<string, unknown>;
    const rawOptions = configObj.compilerOptions;
    if (isPlainObject(rawOptions)) {
        const rel = path.relative(cwd, canonical);
        const displayPath = rel.startsWith('..') ? canonical : rel;
        for (const flag of LOCKED_TSCONFIG_FLAGS) {
            if (rawOptions[flag] === false) {
                throw new ConfigError(
                    `tsconfig "${displayPath}" sets "${flag}: false", which is forbidden by max-lint; remove "${flag}" or set it to true.`,
                );
            }
        }
    }

    const rawExtends = configObj.extends;
    const extendsList = typeof rawExtends === 'string'
        ? [
            rawExtends,
        ]
        : Array.isArray(rawExtends)
            ? rawExtends.filter((item): item is string => typeof item === 'string')
            : [];

    for (const specifier of extendsList) {
        const target = resolveExtendsPath(canonical, specifier);
        if (target !== undefined) {
            checkExtendsChain(cwd, target, visited);
        }
    }
}

/**
 * Load and validate the `"max-lint"` configuration from `package.json` in `cwd`.
 *
 * @param cwd - Project root directory containing `package.json`.
 * @returns Validated configuration with defaults applied.
 */
export function loadConfig(cwd: string): MaxLintConfig {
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

    const paths = parseStringArray(rawSection.paths, 'paths', true);
    const testPaths = parseStringArray(rawSection.testPaths, 'testPaths', false);
    const coverageSource = parseStringArray(rawSection.coverageSource, 'coverageSource', false);
    const coverageOmit = parseStringArray(rawSection.coverageOmit, 'coverageOmit', false);
    const exclude = parseStringArray(rawSection.exclude, 'exclude', false);
    const assertFunctions = parseStringArray(rawSection.assertFunctions, 'assertFunctions', false);
    const coverageDir = parseOptionalString(rawSection.coverageDir, 'coverageDir', 'coverage');
    const tsconfig = parseOptionalString(rawSection.tsconfig, 'tsconfig', 'tsconfig.json');
    const preset = parsePreset(rawSection.preset);
    const perFileIgnores = parsePerFileIgnores(rawSection.perFileIgnores);

    assertPathsExist(cwd, paths, 'paths');
    assertPathsExist(cwd, testPaths, 'testPaths');

    if (
        path.isAbsolute(coverageDir) ||
        coverageDir.split(/[\\/]/).includes('..') ||
        path.relative(path.resolve(cwd), path.resolve(cwd, coverageDir)) === ''
    ) {
        throw new ConfigError(
            `"coverageDir" must be a relative path inside the project without ".." traversal (got "${coverageDir}").`,
        );
    }

    if (!isExistingFile(path.resolve(cwd, tsconfig))) {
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
        perFileIgnores,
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

/**
 * Parse a tsconfig file and verify no locked strictness flag is disabled anywhere in its extends chain.
 *
 * @param cwd - Project root directory.
 * @param relPath - Path to the tsconfig file relative to `cwd`.
 * @returns Parsed TypeScript command line with locked strictness options enabled.
 */
export function validateTsconfig(cwd: string, relPath: string): ts.ParsedCommandLine {
    const configPath = path.resolve(cwd, relPath);
    const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
    if (readResult.error) {
        const message = ts.flattenDiagnosticMessageText(readResult.error.messageText, '\n');
        throw new ConfigError(`failed to read tsconfig "${relPath}": ${message}`);
    }

    const parsed = ts.parseJsonConfigFileContent(
        readResult.config,
        ts.sys,
        path.dirname(configPath),
        undefined,
        configPath,
    );

    const errors = parsed.errors.filter((diag) => diag.code !== TS_NO_INPUTS_CODE);
    if (errors.length > 0) {
        const messages = errors
            .map((diag) => ts.flattenDiagnosticMessageText(diag.messageText, '\n'))
            .join('; ');
        throw new ConfigError(`invalid tsconfig "${relPath}": ${messages}`);
    }

    checkExtendsChain(cwd, configPath, new Set<string>());

    parsed.options.strict = true;
    parsed.options.noImplicitAny = true;
    parsed.options.strictNullChecks = true;
    parsed.options.noImplicitReturns = true;

    return parsed;
}
