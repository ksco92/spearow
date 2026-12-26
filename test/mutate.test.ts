import type * as nodeChildProcess from 'node:child_process';
import {
    EventEmitter,
} from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    main,
} from '../src/cli';
import {
    ConfigError,
} from '../src/config';
import {
    runMutate,
} from '../src/mutate';
import {
    applyMutant,
    generateMutants,
} from '../src/mutators';
import {
    CJS_TSCONFIG,
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    makeConfig,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(30000);

const childProcess = jest.requireActual<typeof nodeChildProcess>('node:child_process');

const JEST_DECLS = [
    'declare function it(name: string, fn: () => void): void;',
    'declare function expect(actual: unknown): { toBe(expected: unknown): void };',
].join('\n');

function initGitRepo(cwd: string): void {
    const gitOpts = {
        cwd,
        stdio: 'ignore' as const,
    };
    childProcess.execFileSync('git', [
        'init',
    ], gitOpts);
    childProcess.execFileSync('git', [
        'config',
        'user.email',
        'test@example.com',
    ], gitOpts);
    childProcess.execFileSync('git', [
        'config',
        'user.name',
        'Test User',
    ], gitOpts);
    childProcess.execFileSync('git', [
        'add',
        '.',
    ], gitOpts);
    childProcess.execFileSync('git', [
        'commit',
        '-m',
        'initial',
    ], gitOpts);
}

afterEach(cleanupTempDirs);

describe('generateMutants and applyMutant', () => {
    it.each([
        [
            'export const v = a + b;',
            'arithmetic',
            '+',
            '-',
            'export const v = a - b;',
        ],
        [
            'export const v = a - b;',
            'arithmetic',
            '-',
            '+',
            'export const v = a + b;',
        ],
        [
            'export const v = a * b;',
            'arithmetic',
            '*',
            '/',
            'export const v = a / b;',
        ],
        [
            'export const v = a / b;',
            'arithmetic',
            '/',
            '*',
            'export const v = a * b;',
        ],
        [
            'export const v = a % b;',
            'arithmetic',
            '%',
            '*',
            'export const v = a * b;',
        ],
        [
            'export const v = a === b;',
            'equality',
            '===',
            '!==',
            'export const v = a !== b;',
        ],
        [
            'export const v = a !== b;',
            'equality',
            '!==',
            '===',
            'export const v = a === b;',
        ],
        [
            'export const v = a == b;',
            'equality',
            '==',
            '!=',
            'export const v = a != b;',
        ],
        [
            'export const v = a != b;',
            'equality',
            '!=',
            '==',
            'export const v = a == b;',
        ],
        [
            'export const v = a < b;',
            'comparison',
            '<',
            '<=',
            'export const v = a <= b;',
        ],
        [
            'export const v = a <= b;',
            'comparison',
            '<=',
            '<',
            'export const v = a < b;',
        ],
        [
            'export const v = a > b;',
            'comparison',
            '>',
            '>=',
            'export const v = a >= b;',
        ],
        [
            'export const v = a >= b;',
            'comparison',
            '>=',
            '>',
            'export const v = a > b;',
        ],
        [
            'export const v = a && b;',
            'logical',
            '&&',
            '||',
            'export const v = a || b;',
        ],
        [
            'export const v = a || b;',
            'logical',
            '||',
            '&&',
            'export const v = a && b;',
        ],
        [
            'export const v = a ?? b;',
            'logical',
            '??',
            '||',
            'export const v = a || b;',
        ],
        [
            'export const v = true;',
            'boolean',
            'true',
            'false',
            'export const v = false;',
        ],
        [
            'export const v = false;',
            'boolean',
            'false',
            'true',
            'export const v = true;',
        ],
        [
            'export const v = !flag;',
            'unary',
            '!flag',
            'flag',
            'export const v = flag;',
        ],
    ] as const)('mutates %s with %s operator', (source, operator, original, replacement, expected) => {
        const mutants = generateMutants(source, 'src/sample.ts');

        expect(mutants).toHaveLength(1);
        expect(mutants[0]).toMatchObject({
            id: 1,
            file: 'src/sample.ts',
            line: 1,
            operator,
            original,
            replacement,
        });
        expect(applyMutant(source, mutants[0])).toBe(expected);
    });

    it('skips type-only, import/export, enum, heritage, and ambient declare AST nodes', () => {
        const source = [
            "import type { Foo } from './foo';",
            "export { Foo } from './foo';",
            'export type Flag = true | false;',
            'export interface Box<T extends true = true> { ok: false; }',
            'export enum Kind { A = 1 + 1 }',
            'declare const ambient: true;',
            'export class Impl extends Base implements Box<true> {',
            '    public value(x: true | false): Foo {',
            '        return x as unknown as Foo;',
            '    }',
            '}',
        ].join('\n');

        expect(generateMutants(source, 'src/types.ts')).toEqual([]);
    });

    it('tracks 1-based line, column, startId, and TSX syntax accurately', () => {
        const source = [
            'export function render(ok: boolean) {',
            '    return <span data-ok={!ok}>{true}</span>;',
            '}',
        ].join('\n');

        const mutants = generateMutants(source, 'src/view.tsx', 10);

        expect(mutants.map((mutant) => ({
            id: mutant.id,
            line: mutant.line,
            column: mutant.column,
            original: mutant.original,
            replacement: mutant.replacement,
        }))).toEqual([
            {
                id: 10,
                line: 2,
                column: 27,
                original: '!ok',
                replacement: 'ok',
            },
            {
                id: 11,
                line: 2,
                column: 33,
                original: 'true',
                replacement: 'false',
            },
        ]);
    });

    it('throws RangeError from applyMutant on out-of-bounds spans', () => {
        const badMutant = {
            id: 1,
            file: 'src/a.ts',
            line: 1,
            column: 1,
            start: 5,
            end: 20,
            original: '+',
            replacement: '-',
            operator: 'arithmetic',
        };

        expect(() => applyMutant('short', badMutant)).toThrow(RangeError);
    });
});

describe('runMutate validation and edge cases', () => {
    it('rejects invalid diff, missing testPaths, missing/escaping paths, and non-git diff', async () => {
        const outside = createTempDir('max-lint-mutate-outside-');
        fs.writeFileSync(path.join(outside, 'secret.ts'), 'export const x = true;\n', 'utf8');

        const cwd = createTempProject(
            {
                name: 'validate-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/a.ts': 'export const a = 1 + 2;\n',
                'test/a.test.ts': 'export {};\n',
            },
            'max-lint-mutate-val-',
        );
        fs.symlinkSync(path.join(outside, 'secret.ts'), path.join(cwd, 'src', 'escape.ts'));
        fs.symlinkSync(path.join(outside, 'secret.ts'), path.join(cwd, 'test', 'escape.test.ts'));

        await expect(runMutate(makeConfig(), cwd, {
            paths: [
                'src/a.ts',
            ],
            diff: 'HEAD',
            tests: [],
            noCache: false,
        })).rejects.toThrow(ConfigError);

        await expect(runMutate(makeConfig(), cwd, {
            paths: [],
            diff: '-bad',
            tests: [],
            noCache: false,
        })).rejects.toThrow(ConfigError);

        await expect(runMutate(makeConfig({
            testPaths: [],
        }), cwd, {
            paths: [],
            tests: [],
            noCache: false,
        })).rejects.toThrow(ConfigError);

        await expect(runMutate(makeConfig(), cwd, {
            paths: [
                'src/missing.ts',
            ],
            tests: [],
            noCache: false,
        })).rejects.toThrow(ConfigError);

        await expect(runMutate(makeConfig(), cwd, {
            paths: [
                'src/escape.ts',
            ],
            tests: [],
            noCache: false,
        })).rejects.toThrow(ConfigError);

        await expect(runMutate(makeConfig(), cwd, {
            paths: [],
            tests: [
                'test/escape.test.ts',
            ],
            noCache: false,
        })).rejects.toThrow(ConfigError);

        await expect(runMutate(makeConfig(), cwd, {
            paths: [],
            diff: 'HEAD',
            tests: [],
            noCache: false,
        })).rejects.toThrow(ConfigError);
    });

    it('returns 0 with 0 mutants when targets only contain types, ignored files, excluded globs, or escaping symlinks', async () => {
        const outside = createTempDir('max-lint-mutate-outside-');
        fs.writeFileSync(path.join(outside, 'ext.ts'), 'export const ext = 1 + 2;\n', 'utf8');

        const cwd = createTempProject(
            {
                name: 'empty-mutants-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/notes.txt': 'not typescript\n',
                'src/types.ts': 'export type OnlyType = true;\n',
                'src/ambient.d.ts': 'export declare const n: number;\n',
                'src/sample.spec.ts': 'export const s = 1 + 1;\n',
                'src/dist/ignored.ts': 'export const d = 1 + 1;\n',
                'src/generated/gen.ts': 'export const g = 1 + 1;\n',
                'src/tests/nested.ts': 'export const t = 1 + 1;\n',
                'test/noop.test.ts': 'export {};\n',
            },
            'max-lint-mutate-empty-',
        );
        fs.symlinkSync(path.join(outside, 'ext.ts'), path.join(cwd, 'src', 'ext.ts'));
        fs.symlinkSync(path.join(outside, 'missing.ts'), path.join(cwd, 'src', 'broken.ts'));

        const {
            result,
            stdout,
        } = await withCapturedStdio(() => runMutate(
            makeConfig({
                testPaths: [
                    'test',
                    'src/tests',
                ],
                exclude: [
                    './',
                    'src/generated/**',
                ],
            }),
            cwd,
            {
                paths: [],
                tests: [],
                noCache: false,
            },
        ));

        expect(result).toBe(0);
        expect(stdout).toContain('mutation score 100.00% (0 killed, 0 survived, 0 timeout, 0 error out of 0).');
    });

    it('classifies spawn error and null exit code as ERROR and returns exit 1', async () => {
        const cwd = createTempProject(
            {
                name: 'error-outcome-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/a.ts': 'export const a = 1 + 2;\n',
                'src/b.ts': 'export const b = true;\n',
                'test/a.test.ts': 'export {};\n',
            },
            'max-lint-mutate-err-',
        );

        const makeMockChild = (behavior: 'pass' | 'error' | 'null-close'): ReturnType<typeof nodeChildProcess.spawn> => {
            const child = new EventEmitter() as EventEmitter & {
                stdout: EventEmitter & {
                    setEncoding: () => void;
                };
                stderr: EventEmitter & {
                    setEncoding: () => void;
                };
                kill: () => boolean;
                exitCode: number | null;
                signalCode: NodeJS.Signals | null;
            };
            child.stdout = Object.assign(new EventEmitter(), {
                setEncoding: (): void => undefined,
            });
            child.stderr = Object.assign(new EventEmitter(), {
                setEncoding: (): void => undefined,
            });
            child.kill = () => true;
            child.exitCode = null;
            child.signalCode = null;
            queueMicrotask(() => {
                if (behavior === 'error') {
                    child.emit('error', new Error('spawn ENOENT'));
                } else if (behavior === 'null-close') {
                    child.emit('close', null);
                } else {
                    child.emit('close', 0);
                }
            });
            return child as unknown as ReturnType<typeof nodeChildProcess.spawn>;
        };

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            spawnSpy
                .mockImplementationOnce(() => makeMockChild('pass'))
                .mockImplementationOnce(() => makeMockChild('error'))
                .mockImplementationOnce(() => makeMockChild('null-close'));

            const {
                result,
                stdout,
            } = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [],
                tests: [],
                failUnder: 0,
                noCache: true,
            }));

            expect(result).toBe(1);
            expect(stdout).toContain('ERROR');
            expect(stdout).toContain('2 error out of 2');
        } finally {
            spawnSpy.mockRestore();
        }
    });

    it('skips escaping or broken symlinks during staging and ignores non-object or escaping cache paths', async () => {
        const outside = createTempDir('max-lint-mutate-outside-');
        fs.writeFileSync(path.join(outside, 'secret.ts'), 'export const s = 1;\n', 'utf8');

        const cwd = createTempProject(
            {
                name: 'stage-safety-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/a.ts': 'export const a = 1 + 2;\n',
                'test/a.test.ts': 'export {};\n',
            },
            'max-lint-mutate-stage-',
        );
        fs.symlinkSync(path.join(outside, 'secret.ts'), path.join(cwd, 'escape.ts'));
        fs.symlinkSync(path.join(outside, 'missing.ts'), path.join(cwd, 'broken.ts'));
        fs.symlinkSync(outside, path.join(cwd, 'node_modules'));

        const makeFastChild = (code: number): ReturnType<typeof nodeChildProcess.spawn> => {
            const child = new EventEmitter() as EventEmitter & {
                stdout: EventEmitter & {
                    setEncoding: () => void;
                };
                stderr: EventEmitter & {
                    setEncoding: () => void;
                };
                kill: () => boolean;
                exitCode: number | null;
                signalCode: NodeJS.Signals | null;
            };
            child.stdout = Object.assign(new EventEmitter(), {
                setEncoding: (): void => undefined,
            });
            child.stderr = Object.assign(new EventEmitter(), {
                setEncoding: (): void => undefined,
            });
            child.kill = () => true;
            child.exitCode = null;
            child.signalCode = null;
            queueMicrotask(() => {
                child.stdout.emit('data', 'jest output\n');
                child.emit('close', code);
            });
            return child as unknown as ReturnType<typeof nodeChildProcess.spawn>;
        };

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            spawnSpy
                .mockImplementationOnce(() => makeFastChild(0))
                .mockImplementationOnce(() => makeFastChild(1));

            const escapingRun = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [],
                tests: [],
                noCache: false,
            }));
            expect(escapingRun.result).toBe(0);
            expect(fs.existsSync(path.join(outside, '.cache'))).toBe(false);

            fs.rmSync(path.join(cwd, 'node_modules'));
            const cachePath = path.join(cwd, 'node_modules', '.cache', 'max-lint', 'mutate-cache.json');
            fs.mkdirSync(path.dirname(cachePath), {
                recursive: true,
            });
            fs.writeFileSync(cachePath, '[]', 'utf8');

            spawnSpy
                .mockImplementationOnce(() => makeFastChild(0))
                .mockImplementationOnce(() => makeFastChild(1));

            const badCacheRun = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [],
                tests: [],
                noCache: false,
            }));
            expect(badCacheRun.result).toBe(0);
        } finally {
            spawnSpy.mockRestore();
        }
    });
});

describe('runMutate integration', () => {
    it('passes with exit 0 and 100.00% when all mutants are killed without modifying project files', async () => {
        const sourceText = 'export function add(a: number, b: number): number { return a + b; }\n';
        const cwd = createTempProject(
            {
                name: 'killed-fixture',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        'test',
                    ],
                },
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/math.ts': sourceText,
                'test/math.test.ts': [
                    JEST_DECLS,
                    "import { add } from '../src/math';",
                    "it('kills arithmetic mutant', () => { expect(add(2, 3)).toBe(5); });",
                ].join('\n'),
            },
            'max-lint-mutate-killed-',
        );

        const {
            result,
            stdout,
        } = await withCapturedStdio(() => main([
            'mutate',
        ], cwd));

        expect(result).toBe(0);
        expect(stdout).toContain('max-lint: mutation score 100.00% (1 killed, 0 survived, 0 timeout, 0 error out of 1).');
        expect(fs.readFileSync(path.join(cwd, 'src/math.ts'), 'utf8')).toBe(sourceText);
    });

    it('reports surviving mutants, enforces failUnder thresholds, and uses incremental cache unless --no-cache is set', async () => {
        const cwd = createTempProject(
            {
                name: 'surviving-fixture',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        'test',
                    ],
                },
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/math.ts': [
                    'export function add(a: number, b: number): number { return a + b; }',
                    'export function isPos(x: number): boolean { return x > 0; }',
                ].join('\n'),
                'test/math.test.ts': [
                    JEST_DECLS,
                    "import { add, isPos } from '../src/math';",
                    "it('tests add and non-boundary isPos', () => {",
                    '    expect(add(2, 3)).toBe(5);',
                    '    expect(isPos(2)).toBe(true);',
                    '    expect(isPos(-1)).toBe(false);',
                    '});',
                ].join('\n'),
            },
            'max-lint-mutate-survive-',
        );
        fs.mkdirSync(path.join(cwd, 'node_modules'), {
            recursive: true,
        });

        const firstRun = await withCapturedStdio(() => main([
            'mutate',
        ], cwd));
        expect(firstRun.result).toBe(1);
        expect(firstRun.stdout).toContain('SURVIVED src/math.ts:2:54 (comparison): > -> >=');
        expect(firstRun.stdout).toContain('max-lint: mutation score 50.00% (1 killed, 1 survived, 0 timeout, 0 error out of 2).');

        const cacheFile = path.join(cwd, 'node_modules', '.cache', 'max-lint', 'mutate-cache.json');
        expect(fs.existsSync(cacheFile)).toBe(true);

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            const cachedPass = await withCapturedStdio(() => main([
                'mutate',
                '--fail-under',
                '50',
            ], cwd));
            expect(cachedPass.result).toBe(0);
            expect(spawnSpy).not.toHaveBeenCalled();

            const cachedFail = await withCapturedStdio(() => main([
                'mutate',
                '--fail-under',
                '51',
            ], cwd));
            expect(cachedFail.result).toBe(1);
            expect(spawnSpy).not.toHaveBeenCalled();

            const noCacheRun = await withCapturedStdio(() => main([
                'mutate',
                '--fail-under',
                '50',
                '--no-cache',
            ], cwd));
            expect(noCacheRun.result).toBe(0);
            expect(spawnSpy).toHaveBeenCalledTimes(3);
        } finally {
            spawnSpy.mockRestore();
        }
    });

    it('fails with exit 1 when a mutant times out even with failUnder 0', async () => {
        const cwd = createTempProject(
            {
                name: 'timeout-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/loop.ts': [
                    'export function step(target: number): number {',
                    '    let i = 0;',
                    '    while (i !== target) {',
                    '        i = i + 1;',
                    '    }',
                    '    return i;',
                    '}',
                ].join('\n'),
                'test/loop.test.ts': [
                    JEST_DECLS,
                    "import { step } from '../src/loop';",
                    "it('counts to target', () => { expect(step(2)).toBe(2); });",
                ].join('\n'),
            },
            'max-lint-mutate-timeout-',
        );

        const {
            result,
            stdout,
        } = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
            paths: [],
            tests: [],
            failUnder: 0,
            noCache: true,
            timeoutMs: 1800,
        }));

        expect(result).toBe(1);
        expect(stdout).toContain('TIMEOUT  src/loop.ts:4:15 (arithmetic): + -> -');
        expect(stdout).toContain('1 timeout');
    });

    it('fails fast with exit 1 on baseline test failure without running mutants', async () => {
        const cwd = createTempProject(
            {
                name: 'baseline-fail-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
                'test/math.test.ts': [
                    JEST_DECLS,
                    "import { add } from '../src/math';",
                    "it('fails baseline', () => { expect(add(2, 3)).toBe(99); });",
                ].join('\n'),
            },
            'max-lint-mutate-baseline-',
        );

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            const {
                result,
                stderr,
            } = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [],
                tests: [],
                noCache: true,
            }));

            expect(result).toBe(1);
            expect(stderr).toContain('baseline test run failed');
            expect(spawnSpy).toHaveBeenCalledTimes(1);
        } finally {
            spawnSpy.mockRestore();
        }
    });

    it('scopes --diff <ref> to changed TS files under paths and exits 0 when none changed', async () => {
        const cwd = createTempProject(
            {
                name: 'diff-fixture',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        'test',
                    ],
                },
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/a.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
                'src/b.ts': 'export function weak(x: number): boolean { return x > 0; }\n',
                'test/all.test.ts': [
                    JEST_DECLS,
                    "import { add } from '../src/a';",
                    "import { weak } from '../src/b';",
                    "it('covers a strongly and b weakly', () => {",
                    '    expect(add(2, 3)).toBe(5);',
                    '    expect(weak(2)).toBe(true);',
                    '});',
                ].join('\n'),
            },
            'max-lint-mutate-diff-',
        );
        initGitRepo(cwd);

        const unchanged = await withCapturedStdio(() => main([
            'mutate',
            '--diff',
            'HEAD',
        ], cwd));
        expect(unchanged.result).toBe(0);
        expect(unchanged.stdout).toBe(
            "max-lint: no TypeScript files under 'paths' changed against 'HEAD'.\n",
        );

        fs.writeFileSync(
            path.join(cwd, 'src/a.ts'),
            'export function add(a: number, b: number): number { return a + b; }\n// touched\n',
            'utf8',
        );

        const changed = await withCapturedStdio(() => main([
            'mutate',
            '--diff',
            'HEAD',
        ], cwd));
        expect(changed.result).toBe(0);
        expect(changed.stdout).toContain('1 killed, 0 survived, 0 timeout, 0 error out of 1');
    });

    it('supports explicit positional paths and --tests override when config.testPaths is empty', async () => {
        const cwd = createTempProject(
            {
                name: 'tests-override-fixture',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                },
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/a.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
                'src/untested.ts': 'export const flag = true;\n',
                'test/a.test.ts': [
                    JEST_DECLS,
                    "import { add } from '../src/a';",
                    "it('kills add mutant', () => { expect(add(4, 5)).toBe(9); });",
                ].join('\n'),
            },
            'max-lint-mutate-tests-opt-',
        );

        const {
            result,
            stdout,
        } = await withCapturedStdio(() => main([
            'mutate',
            'src/a.ts',
            '--tests',
            'test/a.test.ts',
        ], cwd));

        expect(result).toBe(0);
        expect(stdout).toContain('100.00% (1 killed, 0 survived, 0 timeout, 0 error out of 1)');
    });
});
