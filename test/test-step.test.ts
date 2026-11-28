import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { main } from '../src/cli';
import { ConfigError, type MaxLintConfig } from '../src/config';
import {
    COVERAGE_THRESHOLD,
    buildJestConfig,
    runTests,
} from '../src/test-step';

jest.setTimeout(20000);

const ZERO_STATEMENTS_ERR =
    "max-lint: coverage measured no files that contain statements; check 'coverageSource' and 'coverageOmit' in package.json.\n";

const tempDirs: string[] = [];

function makeConfig(overrides: Partial<MaxLintConfig> = {}): MaxLintConfig {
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
        perFileIgnores: {},
        ...overrides,
    };
}

function createFixture(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-lint-test-step-'));
    tempDirs.push(dir);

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

async function withCapturedStdio<T>(
    fn: () => Promise<T>,
): Promise<{
    result: T;
    stderr: string;
}> {
    const stderrChunks: string[] = [];
    const stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
    });

    try {
        const result = await fn();
        return {
            result,
            stderr: stderrChunks.join(''),
        };
    } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
    }
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir !== undefined) {
            fs.rmSync(dir, {
                recursive: true,
                force: true,
            });
        }
    }
});

describe('buildJestConfig', () => {
    it('exports locked 95% threshold and builds node preset config', () => {
        expect(COVERAGE_THRESHOLD).toBe(95);

        const cwd = path.resolve('/tmp/sample-node-project');
        const config = makeConfig();
        const jestConfig = buildJestConfig(config, cwd);

        expect(jestConfig).toEqual({
            rootDir: cwd,
            testEnvironment: 'node',
            roots: [
                path.resolve(cwd, 'test'),
            ],
            testMatch: [
                '**/*.test.ts',
                '**/*.test.tsx',
            ],
            transform: {
                '^.+\\.tsx?$': [
                    require.resolve('ts-jest'),
                    {
                        tsconfig: path.resolve(cwd, 'tsconfig.json'),
                        diagnostics: {
                            ignoreCodes: [
                                151002,
                            ],
                        },
                    },
                ],
            },
            collectCoverage: true,
            collectCoverageFrom: [
                'src/**/*.ts',
            ],
            coverageDirectory: path.resolve(cwd, 'coverage'),
            coverageReporters: [
                'html',
                'text-summary',
                'text',
                'lcov',
                'json-summary',
            ],
            coverageThreshold: {
                global: {
                    statements: 95,
                    branches: 95,
                    functions: 95,
                    lines: 95,
                },
            },
        });
    });

    it('resolves jsdom for react preset and applies coverageOmit, custom coverageDir, and custom tsconfig', () => {
        const cwd = path.resolve('/tmp/sample-react-project');
        const config = makeConfig({
            preset: 'react',
            testPaths: [
                'test/unit',
                'test/ui',
            ],
            coverageSource: [
                'src/**/*.ts',
                'src/**/*.tsx',
            ],
            coverageOmit: [
                'src/generated/**',
                'src/**/*.d.ts',
            ],
            coverageDir: 'build/coverage',
            tsconfig: 'tsconfig.dev.json',
        });

        const jestConfig = buildJestConfig(config, cwd);

        expect(jestConfig.testEnvironment).toBe(require.resolve('jest-environment-jsdom'));
        expect(jestConfig.roots).toEqual([
            path.resolve(cwd, 'test/unit'),
            path.resolve(cwd, 'test/ui'),
        ]);
        expect(jestConfig.collectCoverageFrom).toEqual([
            'src/**/*.ts',
            'src/**/*.tsx',
            '!src/generated/**',
            '!src/**/*.d.ts',
        ]);
        expect(jestConfig.coverageDirectory).toBe(path.resolve(cwd, 'build/coverage'));
        expect(jestConfig.transform['^.+\\.tsx?$'][1]).toEqual({
            tsconfig: path.resolve(cwd, 'tsconfig.dev.json'),
            diagnostics: {
                ignoreCodes: [
                    151002,
                ],
            },
        });
        expect(jestConfig.coverageThreshold.global).toEqual({
            statements: 95,
            branches: 95,
            functions: 95,
            lines: 95,
        });
    });
});

describe('runTests validation and summary edge cases', () => {
    it('throws ConfigError when testPaths or coverageSource is empty', async () => {
        const cwd = createFixture({});

        await expect(runTests(makeConfig({
            testPaths: [],
        }), cwd)).rejects.toThrow(ConfigError);

        await expect(runTests(makeConfig({
            coverageSource: [],
        }), cwd)).rejects.toThrow(ConfigError);
    });

    it('removes stale coverage-summary.json and returns 1 when summary is missing, malformed, or child exits null', async () => {
        const cwd = createFixture({});
        const summaryPath = path.join(cwd, 'coverage', 'coverage-summary.json');
        fs.mkdirSync(path.dirname(summaryPath), {
            recursive: true,
        });
        fs.writeFileSync(
            summaryPath,
            JSON.stringify({
                total: {
                    statements: {
                        total: 10,
                    },
                },
            }),
            'utf8',
        );

        const childProcess = jest.requireActual<typeof import('node:child_process')>('node:child_process');
        const makeMockChild = (emitCode: number | null): ReturnType<typeof childProcess.spawn> => {
            const child = new EventEmitter() as EventEmitter & {
                stdout: EventEmitter & {
                    setEncoding: () => void;
                };
                stderr: EventEmitter & {
                    setEncoding: () => void;
                };
            };
            child.stdout = Object.assign(new EventEmitter(), {
                setEncoding: (): void => undefined,
            });
            child.stderr = Object.assign(new EventEmitter(), {
                setEncoding: (): void => undefined,
            });
            queueMicrotask(() => {
                child.emit('close', emitCode);
            });
            return child as unknown as ReturnType<typeof childProcess.spawn>;
        };

        const spawnSpy = jest.spyOn(childProcess, 'spawn');
        try {
            spawnSpy.mockImplementationOnce(() => makeMockChild(0));
            const missingRun = await withCapturedStdio(() => runTests(makeConfig(), cwd));
            expect(missingRun.result).toBe(1);
            expect(missingRun.stderr).toBe(ZERO_STATEMENTS_ERR);
            expect(fs.existsSync(summaryPath)).toBe(false);

            fs.writeFileSync(summaryPath, '{ invalid json', 'utf8');
            spawnSpy.mockImplementationOnce(() => makeMockChild(0));
            const corruptRun = await withCapturedStdio(() => runTests(makeConfig(), cwd));
            expect(corruptRun.result).toBe(1);
            expect(corruptRun.stderr).toBe(ZERO_STATEMENTS_ERR);

            spawnSpy.mockImplementationOnce(() => makeMockChild(null));
            const signalRun = await withCapturedStdio(() => runTests(makeConfig(), cwd));
            expect(signalRun.result).toBe(1);
        } finally {
            spawnSpy.mockRestore();
        }
    });
});

describe('runTests real-fixture integration', () => {
    const testHelpers = [
        'declare function it(name: string, fn: () => void): void;',
        'declare function expect(actual: unknown): { toBe(expected: unknown): void };',
    ].join('\n');

    it('returns 0 and writes lcov.info and coverage-summary.json when coverage meets 95%', async () => {
        const cwd = createFixture({
            'package.json': JSON.stringify({
                name: 'passing-fixture',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        'test',
                    ],
                    coverageSource: [
                        'src/**/*.ts',
                    ],
                },
            }),
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'CommonJS',
                },
            }),
            'src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
            'test/math.test.ts': [
                testHelpers,
                "import { add } from '../src/math';",
                "it('adds numbers', () => { expect(add(2, 3)).toBe(5); });",
            ].join('\n'),
        });

        const { result, stderr } = await withCapturedStdio(() => main([
            'test',
        ], cwd));

        expect(result).toBe(0);
        expect(stderr).not.toContain('coverage measured no files');
        expect(fs.existsSync(path.join(cwd, 'coverage', 'lcov.info'))).toBe(true);
        const summaryPath = path.join(cwd, 'coverage', 'coverage-summary.json');
        expect(fs.existsSync(summaryPath)).toBe(true);
        const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) as {
            total: {
                statements: {
                    total: number;
                };
            };
        };
        expect(summary.total.statements.total).toBeGreaterThan(0);
    });

    it('returns 1 when global coverage falls below 95%', async () => {
        const cwd = createFixture({
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'CommonJS',
                },
            }),
            'src/math.ts': [
                'export function add(a: number, b: number): number { return a + b; }',
                'export function sub(a: number, b: number): number { return a - b; }',
            ].join('\n'),
            'test/math.test.ts': [
                testHelpers,
                "import { add } from '../src/math';",
                "it('only tests add', () => { expect(add(1, 2)).toBe(3); });",
            ].join('\n'),
        });

        const { result } = await withCapturedStdio(() => runTests(makeConfig(), cwd));

        expect(result).toBe(1);
    });

    it('returns 1 when a test assertion fails', async () => {
        const cwd = createFixture({
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'CommonJS',
                },
            }),
            'src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
            'test/math.test.ts': [
                testHelpers,
                "import { add } from '../src/math';",
                "it('fails assertion', () => { expect(add(1, 2)).toBe(99); });",
            ].join('\n'),
        });

        const { result } = await withCapturedStdio(() => runTests(makeConfig(), cwd));

        expect(result).toBe(1);
    });

    it('returns 1 and prints zero-statements error when coverageOmit or coverageSource matches no statements', async () => {
        const cwd = createFixture({
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'CommonJS',
                },
            }),
            'src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
            'test/math.test.ts': [
                testHelpers,
                "import { add } from '../src/math';",
                "it('adds numbers', () => { expect(add(1, 2)).toBe(3); });",
            ].join('\n'),
        });

        const omitAllRun = await withCapturedStdio(() =>
            runTests(
                makeConfig({
                    coverageOmit: [
                        'src/**/*.ts',
                    ],
                }),
                cwd,
            ),
        );
        expect(omitAllRun.result).toBe(1);
        expect(omitAllRun.stderr).toContain(ZERO_STATEMENTS_ERR);

        const positiveRun = await withCapturedStdio(() => runTests(makeConfig(), cwd));
        expect(positiveRun.result).toBe(0);

        const nonMatchingRun = await withCapturedStdio(() =>
            runTests(
                makeConfig({
                    coverageSource: [
                        'src/nonexistent/**/*.ts',
                    ],
                }),
                cwd,
            ),
        );
        expect(nonMatchingRun.result).toBe(1);
        expect(nonMatchingRun.stderr).toContain(ZERO_STATEMENTS_ERR);
    });

    it('supports custom coverageDir and custom tsconfig end-to-end', async () => {
        const cwd = createFixture({
            'tsconfig.dev.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'NodeNext',
                    moduleResolution: 'NodeNext',
                },
            }),
            'src/greet.ts': 'export function greet(name: string): string { return `hi ${name}`; }\n',
            'test/greet.test.ts': [
                testHelpers,
                "import { greet } from '../src/greet';",
                "it('greets', () => { expect(greet('world')).toBe('hi world'); });",
            ].join('\n'),
        });

        const { result } = await withCapturedStdio(() =>
            runTests(
                makeConfig({
                    coverageDir: 'build/coverage',
                    tsconfig: 'tsconfig.dev.json',
                }),
                cwd,
            ),
        );

        expect(result).toBe(0);
        expect(fs.existsSync(path.join(cwd, 'build', 'coverage', 'lcov.info'))).toBe(true);
        expect(fs.existsSync(path.join(cwd, 'build', 'coverage', 'coverage-summary.json'))).toBe(true);
    });

    it('runs react preset tests in jsdom with document and window globals', async () => {
        const cwd = createFixture({
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'CommonJS',
                },
            }),
            'src/title.ts': 'export function setTitle(title: string): string { document.title = title; return document.title; }\n',
            'test/title.test.tsx': [
                testHelpers,
                "import { setTitle } from '../src/title';",
                "it('provides jsdom globals', () => {",
                "    expect(typeof document).toBe('object');",
                "    expect(typeof window).toBe('object');",
                "    expect(setTitle('spearow')).toBe('spearow');",
                '});',
            ].join('\n'),
        });

        const { result } = await withCapturedStdio(() =>
            runTests(
                makeConfig({
                    preset: 'react',
                }),
                cwd,
            ),
        );

        expect(result).toBe(0);
    });

    it('ignores project jest.config.js, package.json jest config, and local jest installs', async () => {
        const cwd = createFixture({
            'package.json': JSON.stringify({
                name: 'hostile-fixture',
                jest: {
                    collectCoverage: false,
                    coverageThreshold: {
                        global: {
                            statements: 0,
                            branches: 0,
                            functions: 0,
                            lines: 0,
                        },
                    },
                },
            }),
            'jest.config.js': [
                'module.exports = {',
                '    coverageThreshold: {',
                '        global: { statements: 0, branches: 0, functions: 0, lines: 0 },',
                '    },',
                '};',
            ].join('\n'),
            'node_modules/jest/package.json': JSON.stringify({
                name: 'jest',
                version: '0.0.0',
            }),
            'node_modules/jest/bin/jest.js': 'throw new Error("local jest must not be invoked");\n',
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                    target: 'ES2022',
                    module: 'CommonJS',
                },
            }),
            'src/math.ts': [
                'export function add(a: number, b: number): number { return a + b; }',
                'export function sub(a: number, b: number): number { return a - b; }',
            ].join('\n'),
            'test/math.test.ts': [
                testHelpers,
                "import { add } from '../src/math';",
                "it('leaves sub uncovered', () => { expect(add(2, 2)).toBe(4); });",
            ].join('\n'),
        });

        const { result } = await withCapturedStdio(() => runTests(makeConfig(), cwd));

        expect(result).toBe(1);
    });
});
