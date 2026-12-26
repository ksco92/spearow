import type * as nodeChildProcess from 'node:child_process';
import {
    EventEmitter,
} from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type {
    MaxLintConfig,
} from '../src/config';

/**
 * Minimal CommonJS TypeScript configuration shared by Jest integration fixtures.
 */
export const CJS_TSCONFIG: string = JSON.stringify({
    compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'CommonJS',
    },
});

const tempDirs: string[] = [];

/**
 * Default strict TypeScript config fixture shared across lint and rule tests.
 */
export const DEFAULT_TSCONFIG: Record<string, unknown> = {
    compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        lib: [
            'ES2022',
        ],
        strict: true,
        noImplicitAny: true,
        strictNullChecks: true,
        noImplicitReturns: true,
        noEmit: true,
    },
    include: [
        'src/**/*.ts',
        'test/**/*.ts',
    ],
};

/**
 * Minimal Jest ambient declarations for temporary TypeScript test fixtures.
 */
export const JEST_SHIM_DTS: string = [
    'declare function describe(name: string, fn: () => void): void;',
    'declare const it: {',
    '    (name: string, fn: () => void): void;',
    '    skip(name: string, fn: () => void): void;',
    '};',
    'declare function expect(value: unknown): { toBe(expected: unknown): void };',
    '',
].join('\n');

/**
 * Create a tracked temporary project containing `tsconfig.json` and the given files.
 *
 * @param files - Map of relative file paths to file contents.
 * @param tsconfig - TypeScript configuration object written to `tsconfig.json`.
 * @param prefix - Temporary directory name prefix.
 * @returns Path to the created fixture directory.
 */
export function createTsFixture(
    files: Record<string, string>,
    tsconfig: Record<string, unknown> = DEFAULT_TSCONFIG,
    prefix = 'max-lint-lint-',
): string {
    return createTempProject(
        undefined,
        {
            'tsconfig.json': JSON.stringify(tsconfig, null, 2),
            ...files,
        },
        prefix,
    );
}

/**
 * Create a tracked temporary directory cleaned up by `cleanupTempDirs`.
 *
 * @param prefix - Prefix passed to `fs.mkdtempSync`.
 * @returns Path to the created temporary directory.
 */
export function createTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

/**
 * Create a tracked temporary project directory populated with optional `package.json` and files.
 *
 * @param pkgContent - Object or raw string written to `package.json`, or `undefined` to omit it.
 * @param files - Map of relative file paths to file contents.
 * @param prefix - Temporary directory name prefix.
 * @returns Path to the created project directory.
 */
export function createTempProject(
    pkgContent: unknown,
    files: Record<string, string> = {},
    prefix = 'max-lint-test-',
): string {
    const dir = createTempDir(prefix);

    if (pkgContent !== undefined) {
        const serialized = typeof pkgContent === 'string'
            ? pkgContent
            : JSON.stringify(pkgContent, null, 2);
        fs.writeFileSync(path.join(dir, 'package.json'), serialized, 'utf8');
    }

    for (const [
        relPath,
        content,
    ] of Object.entries(files)) {
        const fullPath = path.join(dir, relPath);
        fs.mkdirSync(path.dirname(fullPath), {
            recursive: true,
        });
        fs.writeFileSync(fullPath, content, 'utf8');
    }

    return dir;
}

/**
 * Remove every temporary directory created since the previous cleanup.
 */
export function cleanupTempDirs(): void {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir !== undefined) {
            fs.rmSync(dir, {
                recursive: true,
                force: true,
            });
        }
    }
}

/**
 * Build a default `MaxLintConfig` for tests with optional field overrides.
 *
 * @param overrides - Partial configuration fields to merge over the defaults.
 * @returns Complete `MaxLintConfig` object.
 */
export function makeConfig(overrides: Partial<MaxLintConfig> = {}): MaxLintConfig {
    return {
        paths: [
            'src',
        ],
        testPaths: [
            'test',
        ],
        coverageSource: [
            'src/**/*.ts',
        ],
        coverageOmit: [],
        coverageDir: 'coverage',
        exclude: [],
        tsconfig: 'tsconfig.json',
        preset: 'node',
        assertFunctions: [],
        allowNetworkHosts: [],
        perFileIgnores: {},
        mutateFailUnder: 100,
        ...overrides,
    };
}

/**
 * Options controlling a synthetic `ChildProcess` created by `makeMockChild`.
 */
export interface MockChildOptions {
    exitCode?: number | null;
    error?: Error;
    stdout?: string;
    stderr?: string;
}

/**
 * Create a synthetic `ChildProcess` for unit tests spying on `child_process.spawn`.
 *
 * @param options - Exit code, error event, or stdio payloads emitted asynchronously.
 * @returns Mock child process compatible with `spawn` return type.
 */
export function makeMockChild(
    options: MockChildOptions = {},
): ReturnType<typeof nodeChildProcess.spawn> {
    const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter & {
            setEncoding: () => void;
            destroy: () => void;
        };
        stderr: EventEmitter & {
            setEncoding: () => void;
            destroy: () => void;
        };
        kill: () => boolean;
        exitCode: number | null;
        signalCode: NodeJS.Signals | null;
    };
    child.stdout = Object.assign(new EventEmitter(), {
        setEncoding: (): void => undefined,
        destroy: (): void => undefined,
    });
    child.stderr = Object.assign(new EventEmitter(), {
        setEncoding: (): void => undefined,
        destroy: (): void => undefined,
    });
    child.kill = () => true;
    child.exitCode = null;
    child.signalCode = null;
    queueMicrotask(() => {
        if (options.stdout !== undefined) {
            child.stdout.emit('data', options.stdout);
        }
        if (options.stderr !== undefined) {
            child.stderr.emit('data', options.stderr);
        }
        if (options.error !== undefined) {
            child.emit('error', options.error);
        } else {
            child.emit('close', options.exitCode === undefined ? 0 : options.exitCode);
        }
    });
    return child as unknown as ReturnType<typeof nodeChildProcess.spawn>;
}

/**
 * Capture `process.stdout` and `process.stderr` writes while running an async callback.
 *
 * @param fn - Asynchronous operation to run with captured output streams.
 * @returns Callback result together with captured `stdout` and `stderr` text.
 */
export async function withCapturedStdio<T>(
    fn: () => Promise<T>,
): Promise<{
    result: T;
    stdout: string;
    stderr: string;
}> {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
    });
    const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
    });

    try {
        const result = await fn();
        return {
            result,
            stdout: stdoutChunks.join(''),
            stderr: stderrChunks.join(''),
        };
    } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
    }
}
