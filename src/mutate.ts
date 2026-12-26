import {
    type ChildProcessByStdio,
    execFileSync,
    spawn,
} from 'node:child_process';
import {
    createHash,
} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
    Readable,
} from 'node:stream';

import * as ts from 'typescript';

import {
    ConfigError,
    IGNORED_DIRS,
    type MaxLintConfig,
    assertContainedPathsExist,
    isEscapingRelative,
    isPlainObject,
    resolveContainedPath,
    resolveProjectRoot,
    toPosixRelative,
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
}

type MutantOutcome = 'killed' | 'survived' | 'timeout' | 'error';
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

interface WalkedEntry {
    realPath: string;
    logicalRel: string;
    stat: fs.Stats;
}

interface MutateContext {
    rootReal: string;
    config: MaxLintConfig;
    effectiveTestPaths: string[];
}

interface MutantRunnerContext {
    tempDir: string;
    jestConfigJson: string;
    allowNetworkHosts: string[];
    timeoutMs: number;
}

interface PreparedPlan {
    originalSources: Map<string, string>;
    mutants: Mutant[];
    outcomes: Map<number, MutantOutcome>;
    uncached: PreparedMutant[];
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

const CACHE_SEGMENTS = [
    '.cache',
    'max-lint',
    'mutate-cache.json',
] as const;

const BASELINE_TIMEOUT_MS = 60_000;
const MIN_MUTANT_TIMEOUT_MS = 5_000;
const MUTANT_TIMEOUT_MULTIPLIER = 4;
const KILL_GRACE_MS = 150;

/**
 * Validate positional mutate paths and `--diff` mutual exclusion and syntax.
 *
 * @internal
 * @param paths - Positional file or directory arguments.
 * @param diff - Optional git ref passed via `--diff`.
 */
export function validateMutateTargets(paths: string[], diff: string | undefined): void {
    for (const entry of paths) {
        if (entry.trim().length === 0) {
            throw new ConfigError('positional mutate path must be a non-empty relative path.');
        }
    }
    if (diff === undefined) {
        return;
    }
    if (diff.trim().length === 0 || diff.startsWith('-')) {
        throw new ConfigError('option "--diff" requires a non-empty git ref not starting with "-".');
    }
    if (paths.length > 0) {
        throw new ConfigError('cannot combine positional paths with "--diff".');
    }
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
    if (excludedRoots.some((root) => realPath === root || realPath.startsWith(`${root}${path.sep}`))) {
        return false;
    }
    const relPosix = toPosixRelative(rootReal, realPath);
    if (relPosix.split('/').some((segment) => STAGE_SKIP_DIRS.has(segment))) {
        return false;
    }
    return !isExcludedByPatterns(relPosix, excludePatterns);
}

function walkContainedTree(
    rootReal: string,
    absPath: string,
    logicalRel: string,
    ancestors: Set<string>,
    onEntry: (entry: WalkedEntry) => void,
): void {
    let realPath: string;
    try {
        realPath = fs.realpathSync(absPath);
    } catch {
        return;
    }
    if (isEscapingRelative(path.relative(rootReal, realPath))) {
        return;
    }
    const stat = fs.statSync(realPath);
    if (stat.isFile()) {
        onEntry({
            realPath,
            logicalRel,
            stat,
        });
        return;
    }
    if (!stat.isDirectory() || ancestors.has(realPath)) {
        return;
    }
    onEntry({
        realPath,
        logicalRel,
        stat,
    });
    ancestors.add(realPath);
    try {
        for (const child of fs.readdirSync(realPath, {
            withFileTypes: true,
        })) {
            if (STAGE_SKIP_DIRS.has(child.name)) {
                continue;
            }
            const nextLogical = logicalRel === '' ? child.name : path.join(logicalRel, child.name);
            walkContainedTree(rootReal, path.join(realPath, child.name), nextLogical, ancestors, onEntry);
        }
    } finally {
        ancestors.delete(realPath);
    }
}

function collectContainedFiles(
    rootReal: string,
    entries: string[],
    includeFile: (realPath: string) => boolean,
): string[] {
    const out = new Set<string>();
    for (const entry of entries) {
        const absPath = path.resolve(rootReal, entry);
        walkContainedTree(rootReal, absPath, path.relative(rootReal, absPath), new Set<string>(), (walked) => {
            if (walked.stat.isFile() && includeFile(walked.realPath)) {
                out.add(walked.realPath);
            }
        });
    }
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
        try {
            changed.add(fs.realpathSync(path.resolve(gitRootReal, rel)));
        } catch {
            continue;
        }
    }
    return changed;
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

    validateMutateTargets(options.paths, options.diff);

    const effectiveTestPaths = options.tests.length > 0 ? options.tests : config.testPaths;
    if (effectiveTestPaths.length === 0) {
        throw new ConfigError(
            '"testPaths" must be configured to run mutation tests (or pass "--tests <path>").',
        );
    }

    assertContainedPathsExist(rootReal, cwd, options.tests, '--tests');
    assertContainedPathsExist(rootReal, cwd, options.paths, 'mutate path');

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

function collectTsconfigChain(rootReal: string, tsconfigRel: string): string[] {
    const resolved = path.resolve(rootReal, tsconfigRel);
    if (!fs.existsSync(resolved)) {
        return [];
    }
    const real = fs.realpathSync(resolved);
    const configFile = ts.readJsonConfigFile(real, ts.sys.readFile);
    ts.parseJsonSourceFileConfigFileContent(configFile, ts.sys, path.dirname(real), undefined, real);
    return [
        real,
        ...(configFile.extendedSourceFiles ?? []),
    ].filter((filePath) => fs.existsSync(filePath));
}

function computeSharedInputsHash(ctx: MutateContext): string {
    const testAndRootFiles = collectContainedFiles(
        ctx.rootReal,
        [
            'package.json',
            ...ctx.config.testPaths,
            ...ctx.effectiveTestPaths,
        ],
        () => true,
    );
    const allFiles = Array.from(new Set<string>([
        ...testAndRootFiles,
        ...collectTsconfigChain(ctx.rootReal, ctx.config.tsconfig),
    ])).sort();

    const hash = createHash('sha256');
    for (const filePath of allFiles) {
        hash.update(toPosixRelative(ctx.rootReal, filePath));
        hash.update('\0');
        hash.update(fs.readFileSync(filePath));
        hash.update('\0');
    }
    return hash.digest('hex');
}

function computeSourceFileDigests(ctx: MutateContext): [string, string][] {
    const sourceFiles = collectContainedFiles(ctx.rootReal, ctx.config.paths, () => true);
    return sourceFiles.map((filePath) => {
        const rel = toPosixRelative(ctx.rootReal, filePath);
        const digest = createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
        return [
            rel,
            digest,
        ];
    });
}

function hasInvalidCacheSegment(realNm: string): boolean {
    let probe = realNm;
    for (let i = 0; i < CACHE_SEGMENTS.length; i += 1) {
        probe = path.join(probe, CACHE_SEGMENTS[i]);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(probe);
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                return false;
            }
            return true;
        }
        if (stat.isSymbolicLink()) {
            return true;
        }
        const isLast = i === CACHE_SEGMENTS.length - 1;
        if (isLast ? !stat.isFile() : !stat.isDirectory()) {
            return true;
        }
    }
    return false;
}

function resolveCacheFilePath(rootReal: string): string | undefined {
    const nodeModulesPath = path.join(rootReal, 'node_modules');
    if (!fs.existsSync(nodeModulesPath)) {
        return undefined;
    }
    try {
        const realNm = fs.realpathSync(nodeModulesPath);
        const nmRel = path.relative(rootReal, realNm);
        if (nmRel === '' || isEscapingRelative(nmRel) || !fs.statSync(realNm).isDirectory()) {
            return undefined;
        }
        if (hasInvalidCacheSegment(realNm)) {
            return undefined;
        }
        return resolveContainedPath(realNm, path.join(...CACHE_SEGMENTS), 'mutate cache', false);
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
    rootReal: string,
    cacheFile: string | undefined,
    cache: Record<string, CachedOutcome>,
): void {
    if (cacheFile === undefined || resolveCacheFilePath(rootReal) !== cacheFile) {
        return;
    }
    try {
        fs.mkdirSync(path.dirname(cacheFile), {
            recursive: true,
        });
        if (resolveCacheFilePath(rootReal) !== cacheFile) {
            return;
        }
        const noFollow = fs.constants.O_NOFOLLOW ?? 0;
        const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollow;
        const fd = fs.openSync(cacheFile, flags, 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(cache), 'utf8');
        } finally {
            fs.closeSync(fd);
        }
    } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EACCES' && code !== 'EROFS' && code !== 'EPERM') {
            throw error;
        }
    }
}

function stageTempWorkspace(rootReal: string): string {
    const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'max-lint-mutate-')));
    try {
        walkContainedTree(rootReal, rootReal, '', new Set<string>(), (walked) => {
            if (walked.logicalRel === '') {
                return;
            }
            const dstPath = path.join(tempDir, walked.logicalRel);
            if (walked.stat.isDirectory()) {
                fs.mkdirSync(dstPath, {
                    recursive: true,
                });
            } else if (walked.stat.isFile()) {
                fs.copyFileSync(walked.realPath, dstPath);
            }
        });

        const nodeModulesPath = path.join(rootReal, 'node_modules');
        if (fs.existsSync(nodeModulesPath)) {
            const realNm = fs.realpathSync(nodeModulesPath);
            const nmRel = path.relative(rootReal, realNm);
            if (nmRel !== '' && !isEscapingRelative(nmRel) && fs.statSync(realNm).isDirectory()) {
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

function signalProcessTree(
    child: ChildProcessByStdio<null, Readable, Readable>,
    useProcessGroup: boolean,
    signal: NodeJS.Signals,
): void {
    if (useProcessGroup && child.pid !== undefined) {
        try {
            process.kill(-child.pid, signal);
            return;
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
                return;
            }
        }
    }
    child.kill(signal);
}

function scheduleTimeoutKill(
    child: ChildProcessByStdio<null, Readable, Readable>,
    useProcessGroup: boolean,
    timeoutMs: number,
    onTimeoutTriggered: () => void,
    onForceKill: () => void,
): {
    clear: () => void;
} {
    let killTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
        onTimeoutTriggered();
        signalProcessTree(child, useProcessGroup, 'SIGTERM');
        killTimer = setTimeout(() => {
            signalProcessTree(child, useProcessGroup, 'SIGKILL');
            child.stdout.destroy();
            child.stderr.destroy();
            onForceKill();
        }, KILL_GRACE_MS);
        killTimer.unref();
    }, timeoutMs);

    return {
        clear: (): void => {
            clearTimeout(timer);
            if (killTimer !== undefined) {
                clearTimeout(killTimer);
            }
        },
    };
}

function runJestOnce(runner: MutantRunnerContext): Promise<JestRunResult> {
    const useProcessGroup = process.platform !== 'win32';
    return new Promise<JestRunResult>((resolve) => {
        const chunks: string[] = [];
        let timedOut = false;
        let settled = false;

        const child = spawn(
            process.execPath,
            [
                '--experimental-vm-modules',
                RUN_JEST_SCRIPT,
                '--config',
                runner.jestConfigJson,
                '--no-cache',
                '--runInBand',
                '--bail',
            ],
            {
                cwd: runner.tempDir,
                detached: useProcessGroup,
                env: {
                    ...process.env,
                    MAX_LINT_ALLOW_NETWORK_HOSTS: JSON.stringify(runner.allowNetworkHosts),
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
            timeoutGuard.clear();
            if (extraOutput !== undefined) {
                chunks.push(extraOutput);
            }
            resolve({
                status,
                output: chunks.join(''),
            });
        };

        const timeoutGuard = scheduleTimeoutKill(
            child,
            useProcessGroup,
            runner.timeoutMs,
            () => {
                timedOut = true;
            },
            () => {
                finish('timeout');
            },
        );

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
        child.on('exit', () => {
            if (timedOut) {
                signalProcessTree(child, useProcessGroup, 'SIGKILL');
                child.stdout.destroy();
                child.stderr.destroy();
                finish('timeout');
            }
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
    runner: MutantRunnerContext,
    item: PreparedMutant,
    originalSource: string,
): Promise<MutantOutcome> {
    const targetPath = path.join(runner.tempDir, item.mutant.file);
    const targetStat = fs.lstatSync(targetPath);
    const realTarget = fs.realpathSync(targetPath);
    const targetRel = path.relative(runner.tempDir, realTarget);
    if (!targetStat.isFile() || targetRel === '' || isEscapingRelative(targetRel)) {
        throw new ConfigError(`refusing to mutate non-regular or escaping target "${item.mutant.file}".`);
    }

    try {
        fs.writeFileSync(targetPath, item.mutatedSource, 'utf8');
        const run = await runJestOnce(runner);
        if (run.status === 'passed') {
            return 'survived';
        }
        return run.status === 'failed' ? 'killed' : run.status;
    } finally {
        fs.writeFileSync(targetPath, originalSource, 'utf8');
    }
}

async function runBaselineJest(runner: MutantRunnerContext): Promise<number | undefined> {
    const baselineStart = Date.now();
    const baseline = await runJestOnce(runner);
    if (baseline.status === 'passed') {
        return Date.now() - baselineStart;
    }
    process.stderr.write(
        'max-lint: baseline test run failed; fix failing tests before running mutation testing.\n',
    );
    if (baseline.output.trim().length > 0) {
        process.stderr.write(`${baseline.output.trimEnd()}\n`);
    }
    return undefined;
}

async function executeUncachedMutants(
    ctx: MutateContext,
    plan: PreparedPlan,
    cache: Record<string, CachedOutcome>,
    noCache: boolean,
): Promise<{
    baselineFailed: boolean;
    cacheDirty: boolean;
}> {
    const tempDir = stageTempWorkspace(ctx.rootReal);
    let cacheDirty = false;
    try {
        const jestConfigJson = buildMutateJestConfigJson(ctx.config, ctx.effectiveTestPaths, tempDir);
        const baselineMs = await runBaselineJest({
            tempDir,
            jestConfigJson,
            allowNetworkHosts: ctx.config.allowNetworkHosts,
            timeoutMs: BASELINE_TIMEOUT_MS,
        });
        if (baselineMs === undefined) {
            return {
                baselineFailed: true,
                cacheDirty: false,
            };
        }

        const runner: MutantRunnerContext = {
            tempDir,
            jestConfigJson,
            allowNetworkHosts: ctx.config.allowNetworkHosts,
            timeoutMs: Math.max(MIN_MUTANT_TIMEOUT_MS, baselineMs * MUTANT_TIMEOUT_MULTIPLIER),
        };
        // ponytail: sequential --runInBand runs in one staged dir, parallelize if multi-hundred-mutant targets bottleneck.
        for (const item of plan.uncached) {
            const originalSource = plan.originalSources.get(item.mutant.file) as string;
            const outcome = await runSingleMutant(runner, item, originalSource);
            plan.outcomes.set(item.mutant.id, outcome);
            if (!noCache && (outcome === 'killed' || outcome === 'survived')) {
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
    const counts: Record<MutantOutcome, number> = {
        killed: 0,
        survived: 0,
        timeout: 0,
        error: 0,
    };

    for (const mutant of mutants) {
        const outcome = outcomes.get(mutant.id) ?? 'error';
        counts[outcome] += 1;
        if (outcome !== 'killed') {
            const tag = outcome.toUpperCase().padEnd(8);
            process.stdout.write(
                `  ${tag} ${mutant.file}:${mutant.line}:${mutant.column} (${mutant.operator}): ${mutant.original} -> ${mutant.replacement}\n`,
            );
        }
    }

    const total = mutants.length;
    const score = total === 0 ? 100 : (counts.killed / total) * 100;
    process.stdout.write(
        `max-lint: mutation score ${score.toFixed(2)}% (${counts.killed} killed, ${counts.survived} survived, ${counts.timeout} timeout, ${counts.error} error out of ${total}).\n`,
    );

    if (counts.error > 0 || counts.timeout > 0) {
        return 1;
    }
    if (total > 0 && ((failUnder === 100 && counts.survived > 0) || score < failUnder)) {
        return 1;
    }
    return 0;
}

function collectFileMutants(
    targetFiles: string[],
    rootReal: string,
): {
    originalSources: Map<string, string>;
    mutants: Mutant[];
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
    return {
        originalSources,
        mutants,
    };
}

function partitionCachedMutants(
    ctx: MutateContext,
    originalSources: Map<string, string>,
    mutants: Mutant[],
    cache: Record<string, CachedOutcome>,
    noCache: boolean,
): PreparedPlan {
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

    const sharedInputsHash = computeSharedInputsHash(ctx);
    const sourceDigests = computeSourceFileDigests(ctx);
    const otherSourcesHashes = new Map<string, string>();
    const jestConfigHash = createHash('sha256')
        .update(buildMutateJestConfigJson(ctx.config, ctx.effectiveTestPaths, ctx.rootReal))
        .update('\0')
        .update(JSON.stringify(ctx.config.allowNetworkHosts))
        .digest('hex');

    for (const mutant of mutants) {
        let otherHash = otherSourcesHashes.get(mutant.file);
        if (otherHash === undefined) {
            const hasher = createHash('sha256');
            for (const [
                rel,
                digest,
            ] of sourceDigests) {
                if (rel !== mutant.file) {
                    hasher.update(`${rel}\0${digest}\0`);
                }
            }
            otherHash = hasher.digest('hex');
            otherSourcesHashes.set(mutant.file, otherHash);
        }

        const mutatedSource = applyMutant(originalSources.get(mutant.file) as string, mutant);
        const cacheKey = createHash('sha256')
            .update(JSON.stringify([
                mutant.file,
                mutatedSource,
                sharedInputsHash,
                otherHash,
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

    const ctx: MutateContext = {
        rootReal,
        config,
        effectiveTestPaths,
    };
    const cacheFile = options.noCache ? undefined : resolveCacheFilePath(rootReal);
    const cache = loadMutateCache(cacheFile);
    const {
        originalSources,
        mutants,
    } = collectFileMutants(targetFiles, rootReal);
    const plan = partitionCachedMutants(ctx, originalSources, mutants, cache, options.noCache);

    if (plan.mutants.length === 0) {
        return reportAndComputeExitCode(plan.mutants, plan.outcomes, failUnder);
    }

    if (plan.uncached.length > 0) {
        const run = await executeUncachedMutants(ctx, plan, cache, options.noCache);
        if (run.baselineFailed) {
            return 1;
        }
        if (run.cacheDirty) {
            saveMutateCache(rootReal, cacheFile, cache);
        }
    }

    return reportAndComputeExitCode(plan.mutants, plan.outcomes, failUnder);
}
