import {
    execFileSync,
    spawn,
} from 'node:child_process';
import {
    createHash,
} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    ConfigError,
    IGNORED_DIRS,
    type MaxLintConfig,
    isEscapingRelative,
    isPlainObject,
    resolveContainedPath,
    resolveProjectRoot,
    validateFailUnder,
} from './config';
import {
    type Mutant,
    applyMutant,
    generateMutants,
} from './mutators';
import {
    RUN_JEST_SCRIPT,
    buildJestConfig,
} from './test-step';

/**
 * Options controlling `max-lint mutate` execution.
 */
export interface MutateOptions {
    paths: string[];
    diff?: string;
    tests: string[];
    failUnder?: number;
    noCache: boolean;
    timeoutMs?: number;
}

/**
 * Execution outcome recorded for a single mutant.
 */
export type MutantOutcome = 'killed' | 'survived' | 'timeout' | 'error';

type CachedOutcome = 'killed' | 'survived';

interface JestRunResult {
    status: 'passed' | 'failed' | 'timeout' | 'error';
    output: string;
}

interface PreparedMutant {
    mutant: Mutant;
    mutatedSource: string;
    cacheKey: string;
}

const STAGE_SKIP_DIRS = new Set<string>([
    '.git',
    ...IGNORED_DIRS,
]);

const NON_MUTABLE_SUFFIXES = [
    '.d.ts',
    '.test.ts',
    '.test.tsx',
    '.spec.ts',
    '.spec.tsx',
];

const BASELINE_TIMEOUT_MS = 60_000;
const MIN_MUTANT_TIMEOUT_MS = 5_000;
const MUTANT_TIMEOUT_MULTIPLIER = 4;
const KILL_GRACE_MS = 150;

function toPosixRelative(rootReal: string, filePath: string): string {
    return path.relative(rootReal, filePath).split(path.sep).join('/');
}

function isExcludedByPatterns(relPosix: string, patterns: string[]): boolean {
    for (const pattern of patterns) {
        const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
        if (normalized.length === 0) {
            continue;
        }
        if (
            path.posix.matchesGlob(relPosix, normalized) ||
            path.posix.matchesGlob(relPosix, `${normalized}/**`)
        ) {
            return true;
        }
    }
    return false;
}

function isUnderAnyRoot(realPath: string, excludedRoots: string[]): boolean {
    for (const excluded of excludedRoots) {
        if (realPath === excluded || realPath.startsWith(`${excluded}${path.sep}`)) {
            return true;
        }
    }
    return false;
}

function isMutableSourceFile(
    realPath: string,
    rootReal: string,
    excludePatterns: string[],
    excludedRoots: string[],
): boolean {
    if (!realPath.endsWith('.ts') && !realPath.endsWith('.tsx')) {
        return false;
    }
    if (NON_MUTABLE_SUFFIXES.some((suffix) => realPath.endsWith(suffix))) {
        return false;
    }
    if (isUnderAnyRoot(realPath, excludedRoots)) {
        return false;
    }
    return !isExcludedByPatterns(toPosixRelative(rootReal, realPath), excludePatterns);
}

function walkContainedEntries(
    rootReal: string,
    entries: string[],
    includeFile: (realPath: string) => boolean,
    visited: Set<string>,
    out: Set<string>,
): void {
    for (const entry of entries) {
        const resolved = path.resolve(rootReal, entry);
        let real: string;
        try {
            real = fs.realpathSync(resolved);
        } catch {
            continue;
        }
        if (isEscapingRelative(path.relative(rootReal, real))) {
            continue;
        }
        const stat = fs.statSync(real);
        if (stat.isFile()) {
            if (includeFile(real)) {
                out.add(real);
            }
            continue;
        }
        if (!stat.isDirectory() || visited.has(real)) {
            continue;
        }
        visited.add(real);
        const childPaths: string[] = [];
        for (const child of fs.readdirSync(real, {
            withFileTypes: true,
        })) {
            if (!STAGE_SKIP_DIRS.has(child.name)) {
                childPaths.push(path.join(real, child.name));
            }
        }
        walkContainedEntries(rootReal, childPaths, includeFile, visited, out);
    }
}

function collectContainedFiles(
    rootReal: string,
    entries: string[],
    includeFile: (realPath: string) => boolean,
): string[] {
    const out = new Set<string>();
    walkContainedEntries(rootReal, entries, includeFile, new Set<string>(), out);
    return Array.from(out).sort();
}

function runGit(rootReal: string, args: string[]): string {
    try {
        return execFileSync('git', args, {
            cwd: rootReal,
            encoding: 'utf8',
            stdio: [
                'ignore',
                'pipe',
                'pipe',
            ],
        });
    } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new ConfigError(`git command failed (${args.join(' ')}): ${detail}`);
    }
}

function resolveDiffChangedFiles(rootReal: string, diffRef: string): Set<string> {
    const rawTopLevel = runGit(rootReal, [
        'rev-parse',
        '--show-toplevel',
    ]).trim();
    const gitRootReal = fs.realpathSync(rawTopLevel);
    const diffOut = runGit(rootReal, [
        'diff',
        '--no-relative',
        '-z',
        '--name-only',
        '--diff-filter=ACMR',
        diffRef,
        '--',
    ]);

    const changed = new Set<string>();
    for (const rel of diffOut.split('\0')) {
        if (rel.length === 0) {
            continue;
        }
        const full = path.resolve(gitRootReal, rel);
        try {
            changed.add(fs.realpathSync(full));
        } catch {
            continue;
        }
    }
    return changed;
}

function validatePathList(
    rootReal: string,
    cwd: string,
    entries: string[],
    label: string,
): string[] {
    const resolvedList: string[] = [];
    for (const entry of entries) {
        const resolved = resolveContainedPath(rootReal, entry, label, true);
        if (!fs.existsSync(resolved)) {
            throw new ConfigError(
                `path "${entry}" in "${label}" does not exist relative to ${cwd}.`,
            );
        }
        resolvedList.push(fs.realpathSync(resolved));
    }
    return resolvedList;
}

function resolveTargetPaths(
    config: MaxLintConfig,
    cwd: string,
    rootReal: string,
    options: MutateOptions,
): {
    failUnder: number;
    effectiveTestPaths: string[];
    targetFiles: string[];
} {
    const failUnder = options.failUnder !== undefined
        ? validateFailUnder(options.failUnder, '"--fail-under"')
        : config.mutateFailUnder;

    if (options.diff !== undefined) {
        if (options.paths.length > 0) {
            throw new ConfigError('cannot combine positional paths with "--diff".');
        }
        if (options.diff.trim().length === 0 || options.diff.startsWith('-')) {
            throw new ConfigError('option "--diff" requires a non-empty git ref not starting with "-".');
        }
    }

    const effectiveTestPaths = options.tests.length > 0 ? options.tests : config.testPaths;
    if (effectiveTestPaths.length === 0) {
        throw new ConfigError(
            '"testPaths" must be configured to run mutation tests (or pass "--tests <path>").',
        );
    }

    validatePathList(rootReal, cwd, options.tests, '--tests');
    validatePathList(rootReal, cwd, options.paths, 'mutate path');

    const excludedRoots = [
        ...config.testPaths,
        ...options.tests,
    ]
        .map((entry) => path.resolve(rootReal, entry))
        .filter((resolved) => fs.existsSync(resolved))
        .map((resolved) => fs.realpathSync(resolved));

    const sourceEntries = options.paths.length > 0 ? options.paths : config.paths;
    let targetFiles = collectContainedFiles(
        rootReal,
        sourceEntries,
        (realPath) => isMutableSourceFile(realPath, rootReal, config.exclude, excludedRoots),
    );
    if (options.diff !== undefined) {
        const changed = resolveDiffChangedFiles(rootReal, options.diff);
        targetFiles = targetFiles.filter((filePath) => changed.has(filePath));
    }

    return {
        failUnder,
        effectiveTestPaths,
        targetFiles,
    };
}

function computeTestInputsHash(
    rootReal: string,
    config: MaxLintConfig,
    effectiveTestPaths: string[],
): string {
    const files = collectContainedFiles(
        rootReal,
        [
            'package.json',
            config.tsconfig,
            ...effectiveTestPaths,
        ],
        () => true,
    );

    const hash = createHash('sha256');
    for (const filePath of files) {
        hash.update(toPosixRelative(rootReal, filePath));
        hash.update('\0');
        hash.update(fs.readFileSync(filePath));
        hash.update('\0');
    }
    return hash.digest('hex');
}

function resolveCacheFilePath(rootReal: string): string | undefined {
    const nodeModulesPath = path.join(rootReal, 'node_modules');
    if (!fs.existsSync(nodeModulesPath)) {
        return undefined;
    }
    try {
        const realNm = fs.realpathSync(nodeModulesPath);
        if (!fs.statSync(realNm).isDirectory()) {
            return undefined;
        }
        return resolveContainedPath(
            rootReal,
            path.join('node_modules', '.cache', 'max-lint', 'mutate-cache.json'),
            'mutate cache',
            false,
        );
    } catch {
        return undefined;
    }
}

function loadMutateCache(cacheFile: string | undefined): Record<string, CachedOutcome> {
    if (cacheFile === undefined) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (!isPlainObject(parsed)) {
            return {};
        }
        const clean: Record<string, CachedOutcome> = {};
        for (const [
            key,
            value,
        ] of Object.entries(parsed)) {
            if (value === 'killed' || value === 'survived') {
                clean[key] = value;
            }
        }
        return clean;
    } catch {
        return {};
    }
}

function saveMutateCache(
    cacheFile: string | undefined,
    cache: Record<string, CachedOutcome>,
): void {
    if (cacheFile === undefined) {
        return;
    }
    try {
        fs.mkdirSync(path.dirname(cacheFile), {
            recursive: true,
        });
        fs.writeFileSync(cacheFile, JSON.stringify(cache), 'utf8');
    } catch {
        // Cache writes are best-effort so read-only environments still complete mutation testing.
    }
}

function copyProjectDir(
    srcDir: string,
    dstDir: string,
    rootReal: string,
    visited: Set<string>,
): void {
    const entries = fs.readdirSync(srcDir, {
        withFileTypes: true,
    });
    for (const entry of entries) {
        if (STAGE_SKIP_DIRS.has(entry.name)) {
            continue;
        }
        const srcPath = path.join(srcDir, entry.name);
        const dstPath = path.join(dstDir, entry.name);
        let realTarget: string;
        try {
            realTarget = fs.realpathSync(srcPath);
        } catch {
            continue;
        }
        if (isEscapingRelative(path.relative(rootReal, realTarget))) {
            continue;
        }
        const stat = fs.statSync(realTarget);
        if (stat.isDirectory()) {
            if (!visited.has(realTarget)) {
                visited.add(realTarget);
                fs.mkdirSync(dstPath, {
                    recursive: true,
                });
                copyProjectDir(realTarget, dstPath, rootReal, visited);
            }
        } else if (stat.isFile()) {
            fs.copyFileSync(realTarget, dstPath);
        }
    }
}

function stageTempWorkspace(rootReal: string): string {
    const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'max-lint-mutate-')));
    try {
        const visited = new Set<string>([
            rootReal,
        ]);
        copyProjectDir(rootReal, tempDir, rootReal, visited);

        const nodeModulesPath = path.join(rootReal, 'node_modules');
        if (fs.existsSync(nodeModulesPath)) {
            const realNm = fs.realpathSync(nodeModulesPath);
            if (!isEscapingRelative(path.relative(rootReal, realNm)) && fs.statSync(realNm).isDirectory()) {
                fs.symlinkSync(realNm, path.join(tempDir, 'node_modules'), 'dir');
            }
        }
        return tempDir;
    } catch (error: unknown) {
        fs.rmSync(tempDir, {
            recursive: true,
            force: true,
        });
        throw error;
    }
}

function runJestOnce(
    cwd: string,
    jestConfigJson: string,
    allowNetworkHosts: string[],
    timeoutMs: number,
): Promise<JestRunResult> {
    return new Promise<JestRunResult>((resolve) => {
        const chunks: string[] = [];
        let timedOut = false;
        let settled = false;
        let killTimer: NodeJS.Timeout | undefined;

        const child = spawn(
            process.execPath,
            [
                '--experimental-vm-modules',
                RUN_JEST_SCRIPT,
                '--config',
                jestConfigJson,
                '--no-cache',
                '--runInBand',
                '--bail',
            ],
            {
                cwd,
                env: {
                    ...process.env,
                    MAX_LINT_ALLOW_NETWORK_HOSTS: JSON.stringify(allowNetworkHosts),
                },
                stdio: [
                    'ignore',
                    'pipe',
                    'pipe',
                ],
            },
        );

        const finish = (status: JestRunResult['status'], extraOutput?: string): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (killTimer !== undefined) {
                clearTimeout(killTimer);
            }
            if (extraOutput !== undefined) {
                chunks.push(extraOutput);
            }
            resolve({
                status,
                output: chunks.join(''),
            });
        };

        const timer = setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            killTimer = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                    child.kill('SIGKILL');
                }
            }, KILL_GRACE_MS);
            killTimer.unref();
        }, timeoutMs);

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            chunks.push(chunk);
        });
        child.stderr.on('data', (chunk: string) => {
            chunks.push(chunk);
        });
        child.on('error', (error: Error) => {
            finish('error', error.message);
        });
        child.on('close', (code) => {
            if (timedOut) {
                finish('timeout');
            } else if (code === 0) {
                finish('passed');
            } else if (code === null) {
                finish('error');
            } else {
                finish('failed');
            }
        });
    });
}

function mapRunStatusToOutcome(status: JestRunResult['status']): MutantOutcome {
    if (status === 'passed') {
        return 'survived';
    }
    if (status === 'failed') {
        return 'killed';
    }
    return status;
}

function buildMutateJestConfigJson(
    config: MaxLintConfig,
    effectiveTestPaths: string[],
    dir: string,
): string {
    return JSON.stringify({
        ...buildJestConfig({
            ...config,
            testPaths: effectiveTestPaths,
        }, dir),
        collectCoverage: false,
    });
}

async function runSingleMutant(
    tempDir: string,
    jestConfigJson: string,
    allowNetworkHosts: string[],
    item: PreparedMutant,
    originalSource: string,
    timeoutMs: number,
): Promise<MutantOutcome> {
    const targetPath = path.join(tempDir, item.mutant.file);
    try {
        fs.writeFileSync(targetPath, item.mutatedSource, 'utf8');
        const run = await runJestOnce(tempDir, jestConfigJson, allowNetworkHosts, timeoutMs);
        return mapRunStatusToOutcome(run.status);
    } finally {
        fs.writeFileSync(targetPath, originalSource, 'utf8');
    }
}

async function executeUncachedMutants(
    rootReal: string,
    config: MaxLintConfig,
    effectiveTestPaths: string[],
    uncached: PreparedMutant[],
    originalSources: Map<string, string>,
    outcomes: Map<number, MutantOutcome>,
    cache: Record<string, CachedOutcome>,
    options: MutateOptions,
): Promise<{
    baselineFailed: boolean;
    cacheDirty: boolean;
}> {
    const tempDir = stageTempWorkspace(rootReal);
    let cacheDirty = false;
    try {
        const jestConfigJson = buildMutateJestConfigJson(config, effectiveTestPaths, tempDir);
        const baselineStart = Date.now();
        const baseline = await runJestOnce(
            tempDir,
            jestConfigJson,
            config.allowNetworkHosts,
            BASELINE_TIMEOUT_MS,
        );
        const baselineMs = Date.now() - baselineStart;
        if (baseline.status !== 'passed') {
            process.stderr.write(
                'max-lint: baseline test run failed; fix failing tests before running mutation testing.\n',
            );
            if (baseline.output.trim().length > 0) {
                process.stderr.write(`${baseline.output.trimEnd()}\n`);
            }
            return {
                baselineFailed: true,
                cacheDirty: false,
            };
        }

        const mutantTimeoutMs = options.timeoutMs ?? Math.max(
            MIN_MUTANT_TIMEOUT_MS,
            baselineMs * MUTANT_TIMEOUT_MULTIPLIER,
        );
        for (const item of uncached) {
            const originalSource = originalSources.get(item.mutant.file) as string;
            const outcome = await runSingleMutant(
                tempDir,
                jestConfigJson,
                config.allowNetworkHosts,
                item,
                originalSource,
                mutantTimeoutMs,
            );
            outcomes.set(item.mutant.id, outcome);
            if (!options.noCache && (outcome === 'killed' || outcome === 'survived')) {
                cache[item.cacheKey] = outcome;
                cacheDirty = true;
            }
        }

        return {
            baselineFailed: false,
            cacheDirty,
        };
    } finally {
        fs.rmSync(tempDir, {
            recursive: true,
            force: true,
        });
    }
}

function reportAndComputeExitCode(
    mutants: Mutant[],
    outcomes: Map<number, MutantOutcome>,
    failUnder: number,
): number {
    let killed = 0;
    let survived = 0;
    let timeout = 0;
    let error = 0;

    for (const mutant of mutants) {
        const outcome = outcomes.get(mutant.id) ?? 'error';
        if (outcome === 'killed') {
            killed += 1;
            continue;
        }
        if (outcome === 'survived') {
            survived += 1;
            process.stdout.write(
                `  SURVIVED ${mutant.file}:${mutant.line}:${mutant.column} (${mutant.operator}): ${mutant.original} -> ${mutant.replacement}\n`,
            );
        } else if (outcome === 'timeout') {
            timeout += 1;
            process.stdout.write(
                `  TIMEOUT  ${mutant.file}:${mutant.line}:${mutant.column} (${mutant.operator}): ${mutant.original} -> ${mutant.replacement}\n`,
            );
        } else {
            error += 1;
            process.stdout.write(
                `  ERROR    ${mutant.file}:${mutant.line}:${mutant.column} (${mutant.operator}): ${mutant.original} -> ${mutant.replacement}\n`,
            );
        }
    }

    const total = mutants.length;
    const score = total === 0 ? 100 : (killed / total) * 100;
    process.stdout.write(
        `max-lint: mutation score ${score.toFixed(2)}% (${killed} killed, ${survived} survived, ${timeout} timeout, ${error} error out of ${total}).\n`,
    );

    if (error > 0 || timeout > 0) {
        return 1;
    }
    if (total > 0 && ((failUnder === 100 && survived > 0) || score < failUnder)) {
        return 1;
    }
    return 0;
}

function prepareMutants(
    targetFiles: string[],
    rootReal: string,
    config: MaxLintConfig,
    effectiveTestPaths: string[],
    cache: Record<string, CachedOutcome>,
    noCache: boolean,
): {
    originalSources: Map<string, string>;
    mutants: Mutant[];
    outcomes: Map<number, MutantOutcome>;
    uncached: PreparedMutant[];
} {
    const originalSources = new Map<string, string>();
    const mutants: Mutant[] = [];
    let nextId = 1;
    for (const filePath of targetFiles) {
        const relFile = toPosixRelative(rootReal, filePath);
        const source = fs.readFileSync(filePath, 'utf8');
        originalSources.set(relFile, source);
        const fileMutants = generateMutants(source, relFile, nextId);
        mutants.push(...fileMutants);
        nextId += fileMutants.length;
    }

    const outcomes = new Map<number, MutantOutcome>();
    const uncached: PreparedMutant[] = [];
    if (mutants.length === 0) {
        return {
            originalSources,
            mutants,
            outcomes,
            uncached,
        };
    }

    const testInputsHash = computeTestInputsHash(rootReal, config, effectiveTestPaths);
    const jestConfigHash = createHash('sha256')
        .update(buildMutateJestConfigJson(config, effectiveTestPaths, rootReal))
        .update('\0')
        .update(JSON.stringify(config.allowNetworkHosts))
        .digest('hex');

    for (const mutant of mutants) {
        const originalSource = originalSources.get(mutant.file) as string;
        const mutatedSource = applyMutant(originalSource, mutant);
        const cacheKey = createHash('sha256')
            .update(JSON.stringify([
                mutant.file,
                mutatedSource,
                testInputsHash,
                jestConfigHash,
            ]))
            .digest('hex');
        const cached = noCache ? undefined : cache[cacheKey];
        if (cached !== undefined) {
            outcomes.set(mutant.id, cached);
        } else {
            uncached.push({
                mutant,
                mutatedSource,
                cacheKey,
            });
        }
    }

    return {
        originalSources,
        mutants,
        outcomes,
        uncached,
    };
}

/**
 * Run AST-based mutation testing against an isolated copy of the project using bundled Jest.
 *
 * @param config - Validated max-lint configuration.
 * @param cwd - Project root directory.
 * @param options - Mutation CLI options controlling target scope, test paths, threshold, and caching.
 * @returns Exit code (`0` when threshold met with zero timeouts/errors, `1` on mutation or baseline failure).
 */
export async function runMutate(
    config: MaxLintConfig,
    cwd: string,
    options: MutateOptions,
): Promise<number> {
    const rootReal = resolveProjectRoot(cwd);
    const {
        failUnder,
        effectiveTestPaths,
        targetFiles,
    } = resolveTargetPaths(config, cwd, rootReal, options);

    if (options.diff !== undefined && targetFiles.length === 0) {
        process.stdout.write(
            `max-lint: no TypeScript files under 'paths' changed against '${options.diff}'.\n`,
        );
        return 0;
    }

    const cacheFile = options.noCache ? undefined : resolveCacheFilePath(rootReal);
    const cache = loadMutateCache(cacheFile);
    const {
        originalSources,
        mutants,
        outcomes,
        uncached,
    } = prepareMutants(targetFiles, rootReal, config, effectiveTestPaths, cache, options.noCache);

    if (mutants.length === 0) {
        return reportAndComputeExitCode(mutants, outcomes, failUnder);
    }

    if (uncached.length > 0) {
        const run = await executeUncachedMutants(
            rootReal,
            config,
            effectiveTestPaths,
            uncached,
            originalSources,
            outcomes,
            cache,
            options,
        );
        if (run.baselineFailed) {
            return 1;
        }
        if (run.cacheDirty) {
            saveMutateCache(cacheFile, cache);
        }
    }

    return reportAndComputeExitCode(mutants, outcomes, failUnder);
}
