import type * as nodeChildProcess from 'node:child_process';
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
    JEST_SHIM_DTS,
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    makeConfig,
    makeMockChild,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(30000);

const childProcess = jest.requireActual<typeof nodeChildProcess>('node:child_process');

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

    it.each([
        [
            'export function f(flag: boolean): boolean { return!flag; }',
            'export function f(flag: boolean): boolean { return flag; }',
        ],
        [
            'export function f(a: number, b: number): number { return a+-b; }',
            'export function f(a: number, b: number): number { return a- -b; }',
        ],
        [
            'export function f(a: number, b: number): number { return a-+b; }',
            'export function f(a: number, b: number): number { return a+ +b; }',
        ],
        [
            'export function f(a: number): number { return a*/1/.source.length; }',
            'export function f(a: number): number { return a/ /1/.source.length; }',
        ],
    ] as const)('pads adjacent characters to avoid token gluing for %s', (source, expected) => {
        const mutants = generateMutants(source, 'src/glue.ts');

        expect(mutants).toHaveLength(1);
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

describe('runMutate validation, security, and edge cases', () => {
    it('rejects invalid diff, blank paths, missing testPaths, escaping paths, and non-git diff', async () => {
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
            paths: [
                '',
            ],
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

    it('skips types, ignored dirs, node_modules symlinks, excluded globs, and escaping symlinks', async () => {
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
                'node_modules/pkg/dep.ts': 'export const dep = 1 + 1;\n',
                'test/noop.test.ts': 'export {};\n',
            },
            'max-lint-mutate-empty-',
        );
        fs.symlinkSync(path.join(outside, 'ext.ts'), path.join(cwd, 'src', 'ext.ts'));
        fs.symlinkSync(path.join(outside, 'missing.ts'), path.join(cwd, 'src', 'broken.ts'));
        fs.symlinkSync(path.join(cwd, 'node_modules', 'pkg', 'dep.ts'), path.join(cwd, 'src', 'nm-link.ts'));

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
        expect(fs.readFileSync(path.join(cwd, 'node_modules/pkg/dep.ts'), 'utf8')).toBe('export const dep = 1 + 1;\n');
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

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    error: new Error('spawn ENOENT'),
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: null,
                }));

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

    it('prevents escaping files, node_modules -> . symlink, and intra-project cache symlink overwrites', async () => {
        const outside = createTempDir('max-lint-mutate-outside-');
        fs.writeFileSync(path.join(outside, 'secret.ts'), 'export const s = 1;\n', 'utf8');

        const cwd = createTempProject(
            {
                name: 'stage-safety-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/a.ts': 'export const a = 1 + 2;\n',
                'src/victim.ts': 'export const untouched = "sentinel";\n',
                'test/a.test.ts': 'export {};\n',
            },
            'max-lint-mutate-stage-',
        );
        fs.symlinkSync(path.join(outside, 'secret.ts'), path.join(cwd, 'escape.ts'));
        fs.symlinkSync(path.join(outside, 'missing.ts'), path.join(cwd, 'broken.ts'));
        fs.symlinkSync('.', path.join(cwd, 'node_modules'));

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            let stagedTempDir = '';
            spawnSpy
                .mockImplementationOnce((_cmd, _args, opts) => {
                    stagedTempDir = String(opts?.cwd ?? '');
                    expect(fs.existsSync(path.join(stagedTempDir, 'escape.ts'))).toBe(false);
                    expect(fs.existsSync(path.join(stagedTempDir, 'node_modules'))).toBe(false);
                    return makeMockChild({
                        exitCode: 0,
                        stdout: 'ok\n',
                    });
                })
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }));

            const dotNmRun = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [
                    'src/a.ts',
                ],
                tests: [],
                noCache: false,
            }));
            expect(dotNmRun.result).toBe(0);
            expect(fs.existsSync(path.join(cwd, '.cache'))).toBe(false);

            fs.rmSync(path.join(cwd, 'node_modules'));
            const cacheDir = path.join(cwd, 'node_modules', '.cache', 'max-lint');
            fs.mkdirSync(cacheDir, {
                recursive: true,
            });
            fs.symlinkSync(path.join(cwd, 'src', 'victim.ts'), path.join(cacheDir, 'mutate-cache.json'));

            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }));

            const symlinkCacheRun = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [
                    'src/a.ts',
                ],
                tests: [],
                noCache: false,
            }));
            expect(symlinkCacheRun.result).toBe(0);
            expect(fs.readFileSync(path.join(cwd, 'src', 'victim.ts'), 'utf8')).toBe(
                'export const untouched = "sentinel";\n',
            );

            fs.rmSync(path.join(cacheDir, 'mutate-cache.json'));
            fs.writeFileSync(path.join(cacheDir, 'mutate-cache.json'), '[]', 'utf8');

            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }));

            const badCacheRun = await withCapturedStdio(() => runMutate(makeConfig(), cwd, {
                paths: [
                    'src/a.ts',
                ],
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
    it('passes with exit 0 and 100.00% when all mutants are killed, including with sibling dir symlink', async () => {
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
                    JEST_SHIM_DTS,
                    "import { add } from '../src/math';",
                    "it('kills arithmetic mutant', () => { expect(add(2, 3)).toBe(5); });",
                ].join('\n'),
            },
            'max-lint-mutate-killed-',
        );
        // Symlink sorting before "src" ensures per-branch cycle tracking does not shadow tempDir/src.
        fs.symlinkSync('src', path.join(cwd, 'a-link'));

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

    it('reports surviving mutants, enforces failUnder, caches, and invalidates on sibling source, test helper, or base tsconfig edits', async () => {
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
                'tsconfig.base.json': CJS_TSCONFIG,
                'tsconfig.json': JSON.stringify({
                    extends: './tsconfig.base.json',
                }),
                'src/math.ts': [
                    "import { factor } from './helper';",
                    'export function add(a: number, b: number): number { return (a + b) * factor; }',
                    'export function isPos(x: number): boolean { return x > 0; }',
                ].join('\n'),
                'src/helper.ts': 'export const factor = 1;\n',
                'test/util.ts': 'export const expected = 5;\n',
                'test/math.test.ts': [
                    JEST_SHIM_DTS,
                    "import { add, isPos } from '../src/math';",
                    "import { expected } from './util';",
                    "it('tests add and non-boundary isPos', () => {",
                    '    expect(add(2, 3)).toBe(expected);',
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
            'src/math.ts',
            '--tests',
            'test/math.test.ts',
        ], cwd));
        expect(firstRun.result).toBe(1);
        expect(firstRun.stdout).toContain('SURVIVED src/math.ts:3:54 (comparison): > -> >=');
        expect(firstRun.stdout).toContain('max-lint: mutation score 33.33% (1 killed, 2 survived, 0 timeout, 0 error out of 3).');

        const cacheFile = path.join(cwd, 'node_modules', '.cache', 'max-lint', 'mutate-cache.json');
        expect(fs.existsSync(cacheFile)).toBe(true);

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            const cachedPass = await withCapturedStdio(() => main([
                'mutate',
                'src/math.ts',
                '--tests',
                'test/math.test.ts',
                '--fail-under',
                '33',
            ], cwd));
            expect(cachedPass.result).toBe(0);
            expect(spawnSpy).not.toHaveBeenCalled();

            const cachedFail = await withCapturedStdio(() => main([
                'mutate',
                'src/math.ts',
                '--tests',
                'test/math.test.ts',
                '--fail-under',
                '34',
            ], cwd));
            expect(cachedFail.result).toBe(1);
            expect(spawnSpy).not.toHaveBeenCalled();

            // Editing sibling source file must invalidate cache for src/math.ts.
            fs.writeFileSync(path.join(cwd, 'src/helper.ts'), 'export const factor = 1; // v2\n', 'utf8');
            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }));
            const siblingInvalidated = await withCapturedStdio(() => main([
                'mutate',
                'src/math.ts',
                '--tests',
                'test/math.test.ts',
                '--fail-under',
                '33',
            ], cwd));
            expect(siblingInvalidated.result).toBe(0);
            expect(spawnSpy).toHaveBeenCalledTimes(4);

            // Editing a shared test helper under testPaths must invalidate even when --tests targets one file.
            spawnSpy.mockClear();
            fs.writeFileSync(path.join(cwd, 'test/util.ts'), 'export const expected = 5; // v2\n', 'utf8');
            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }));
            await withCapturedStdio(() => main([
                'mutate',
                'src/math.ts',
                '--tests',
                'test/math.test.ts',
                '--fail-under',
                '33',
            ], cwd));
            expect(spawnSpy).toHaveBeenCalledTimes(4);

            // Editing extended tsconfig.base.json must invalidate cache.
            spawnSpy.mockClear();
            fs.writeFileSync(
                path.join(cwd, 'tsconfig.base.json'),
                JSON.stringify({
                    compilerOptions: {
                        strict: true,
                        target: 'ES2022',
                        module: 'CommonJS',
                        esModuleInterop: true,
                    },
                }),
                'utf8',
            );
            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }));
            await withCapturedStdio(() => main([
                'mutate',
                'src/math.ts',
                '--tests',
                'test/math.test.ts',
                '--fail-under',
                '33',
            ], cwd));
            expect(spawnSpy).toHaveBeenCalledTimes(4);

            // --no-cache bypasses cache hits.
            spawnSpy.mockClear();
            spawnSpy
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 1,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }))
                .mockImplementationOnce(() => makeMockChild({
                    exitCode: 0,
                }));
            const noCacheRun = await withCapturedStdio(() => main([
                'mutate',
                'src/math.ts',
                '--tests',
                'test/math.test.ts',
                '--fail-under',
                '33',
                '--no-cache',
            ], cwd));
            expect(noCacheRun.result).toBe(0);
            expect(spawnSpy).toHaveBeenCalledTimes(4);
        } finally {
            spawnSpy.mockRestore();
        }
    });

    it('compiles and detects surviving compact-syntax mutants without lexical token gluing', async () => {
        const cwd = createTempProject(
            {
                name: 'glue-fixture',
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
                'src/compact.ts': 'export function invert(flag: boolean): boolean { return!flag; }\n',
                'test/compact.test.ts': [
                    JEST_SHIM_DTS,
                    "import { invert } from '../src/compact';",
                    "it('calls invert without asserting result', () => { expect(typeof invert(true)).toBe('boolean'); });",
                ].join('\n'),
            },
            'max-lint-mutate-glue-',
        );

        const {
            result,
            stdout,
        } = await withCapturedStdio(() => main([
            'mutate',
        ], cwd));

        expect(result).toBe(1);
        expect(stdout).toContain('SURVIVED src/compact.ts:1:56 (unary): !flag -> flag');
    });

    it('terminates timed-out mutants and their spawned grandchildren promptly without hanging', async () => {
        const pidFile = path.join(createTempDir('max-lint-mutate-pid-'), 'grandchild.pid');
        const cwd = createTempProject(
            {
                name: 'timeout-fixture',
            },
            {
                'tsconfig.json': CJS_TSCONFIG,
                'src/loop.ts': [
                    'declare const process: { execPath: string };',
                    'declare function require(id: string): {',
                    '    spawn(cmd: string, args: string[], opts: { stdio: string }): { pid?: number };',
                    '    existsSync(p: string): boolean;',
                    '    writeFileSync(p: string, data: string, enc: string): void;',
                    '};',
                    'export function spin(pidPath: string): number {',
                    "    const cp = require('node:child_process');",
                    "    const fsMod = require('node:fs');",
                    '    let n = 0;',
                    '    while (n < 1) {',
                    '        if (n) {',
                    '            if (fsMod.existsSync(pidPath)) {',
                    '                // already spawned',
                    '            } else {',
                    "                const child = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'inherit' });",
                    "                fsMod.writeFileSync(pidPath, String(child.pid), 'utf8');",
                    '            }',
                    '        }',
                    '        n = 1;',
                    '    }',
                    '    return n;',
                    '}',
                ].join('\n'),
                'test/loop.test.ts': [
                    JEST_SHIM_DTS,
                    "import { spin } from '../src/loop';",
                    `it('terminates on baseline', () => { expect(spin(${JSON.stringify(pidFile)})).toBe(1); });`,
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
        }));

        expect(result).toBe(1);
        expect(stdout).toContain('TIMEOUT  src/loop.ts:11:14 (comparison): < -> <=');
        expect(stdout).toContain('1 timeout');
        expect(fs.existsSync(pidFile)).toBe(true);
        const grandchildPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
        let alive = true;
        for (let attempt = 0; attempt < 20; attempt += 1) {
            try {
                process.kill(grandchildPid, 0);
            } catch {
                alive = false;
                break;
            }
            await new Promise((resolve) => {
                setTimeout(resolve, 50);
            });
        }
        expect(alive).toBe(false);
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
                    JEST_SHIM_DTS,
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
                    JEST_SHIM_DTS,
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
                    JEST_SHIM_DTS,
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
