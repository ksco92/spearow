import {
    execFileSync,
} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    type CliRunners,
    main,
} from '../src/cli';
import {
    ConfigError,
} from '../src/config';
import {
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    withCapturedStdio,
} from './helpers';

const pkgVersion = (
    JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'),
    ) as {
        version: string;
    }
).version;

function createProject(
    maxLint: Record<string, unknown>,
    tsconfig: Record<string, unknown> = {
        compilerOptions: {
            strict: true,
        },
    },
): string {
    return createTempProject(
        {
            name: 'cli-fixture',
            'max-lint': maxLint,
        },
        {
            'src/index.ts': 'export const n = 1;\n',
            'test/index.test.ts': 'export {};\n',
            'tsconfig.json': JSON.stringify(tsconfig),
        },
        'max-lint-cli-',
    );
}

afterEach(cleanupTempDirs);

describe('CLI version and help flags', () => {
    it.each([
        '--version',
        '-V',
    ])('prints version and exits 0 for %s', async (flag) => {
        const {
            result: code,
            stdout,
            stderr,
        } = await withCapturedStdio(() => main([
            flag,
        ]));

        expect(code).toBe(0);
        expect(stdout).toBe(`max-lint ${pkgVersion}\n`);
        expect(stderr).toBe('');
    });

    it.each([
        '--help',
        '-h',
    ])('prints usage and exits 0 for %s', async (flag) => {
        const {
            result: code,
            stdout,
            stderr,
        } = await withCapturedStdio(() => main([
            flag,
        ]));

        expect(code).toBe(0);
        expect(stdout).toContain('Usage: max-lint [command] [options]');
        expect(stderr).toBe('');
    });
});

describe('CLI argument validation', () => {
    it.each([
        [
            [
                'bogus',
            ],
            /unknown command "bogus"/,
        ],
        [
            [
                'toString',
            ],
            /unknown command "toString"/,
        ],
        [
            [
                '--bogus',
            ],
            /unknown option "--bogus"/,
        ],
        [
            [
                'test',
                '--check',
            ],
            /option "--check" is not valid with "test"/,
        ],
        [
            [
                'lint',
                'extra',
            ],
            /invalid arguments "lint extra"/,
        ],
        [
            [
                'lint',
                '--check',
                '--check',
            ],
            /invalid arguments/,
        ],
        [
            [
                'mutate',
                '--check',
            ],
            /option "--check" is not valid with "mutate"/,
        ],
        [
            [
                'mutate',
                '--unknown-flag',
            ],
            /unknown option "--unknown-flag" for "mutate"/,
        ],
        [
            [
                'mutate',
                '--diff',
            ],
            /option "--diff" requires a git ref value/,
        ],
        [
            [
                'mutate',
                '--diff',
                '-bad',
            ],
            /not starting with "-"/,
        ],
        [
            [
                'mutate',
                '--diff',
                '   ',
            ],
            /non-empty git ref/,
        ],
        [
            [
                'mutate',
                '--tests',
            ],
            /option "--tests" requires a non-empty path value/,
        ],
        [
            [
                'mutate',
                '--tests',
                '--no-cache',
            ],
            /option "--tests" requires a non-empty path value/,
        ],
        [
            [
                'mutate',
                '--fail-under',
            ],
            /option "--fail-under" requires a numeric score/,
        ],
        [
            [
                'mutate',
                '--fail-under',
                'abc',
            ],
            /"--fail-under" must be a finite number between 0 and 100/,
        ],
        [
            [
                'mutate',
                '--fail-under',
                '   ',
            ],
            /"--fail-under" must be a finite number between 0 and 100/,
        ],
        [
            [
                'mutate',
                '--fail-under',
                '101',
            ],
            /"--fail-under" must be a finite number between 0 and 100/,
        ],
        [
            [
                'mutate',
                '--fail-under',
                '-1',
            ],
            /"--fail-under" must be a finite number between 0 and 100/,
        ],
        [
            [
                'mutate',
                'src',
                '--diff',
                'HEAD',
            ],
            /cannot combine positional paths with "--diff"/,
        ],
        [
            [
                'mutate',
                '',
            ],
            /positional mutate path must be a non-empty relative path/,
        ],
        [
            [
                'mutate',
                '   ',
            ],
            /positional mutate path must be a non-empty relative path/,
        ],
    ])('returns exit code 2 for invalid argv %j', async (argv, pattern) => {
        const {
            result: code,
            stderr,
        } = await withCapturedStdio(() => main(argv));

        expect(code).toBe(2);
        expect(stderr).toMatch(pattern);
    });
});

describe('CLI command routing and validation order', () => {
    const fullConfig = {
        paths: [
            'src',
        ],
        testPaths: [
            'test',
        ],
        coverageSource: [
            'src',
        ],
    };

    it('runs lint (autofix) then test on bare invocation', async () => {
        const cwd = createProject(fullConfig);
        const order: string[] = [];
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async (_config, _dir, check) => {
                order.push(`lint:${String(check)}`);
                return 0;
            }),
            runTests: jest.fn(async () => {
                order.push('test');
                return 0;
            }),
        };

        const code = await main([], cwd, runners);

        expect(code).toBe(0);
        expect(order).toEqual([
            'lint:false',
            'test',
        ]);
    });

    it('runs lint in check mode then test on --check', async () => {
        const cwd = createProject(fullConfig);
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const code = await main([
            '--check',
        ], cwd, runners);

        expect(code).toBe(0);
        expect(runners.runLint).toHaveBeenCalledWith(expect.anything(), cwd, true);
        expect(runners.runTests).toHaveBeenCalledWith(expect.anything(), cwd);
    });

    it('stops after lint fails without running tests', async () => {
        const cwd = createProject(fullConfig);
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 1),
            runTests: jest.fn(async () => 0),
        };

        const code = await main([], cwd, runners);

        expect(code).toBe(1);
        expect(runners.runLint).toHaveBeenCalledTimes(1);
        expect(runners.runTests).not.toHaveBeenCalled();
    });

    it('runs only lint for lint and lint --check without requiring test config', async () => {
        const cwd = createProject({
            paths: [
                'src',
            ],
        });
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        expect(await main([
            'lint',
        ], cwd, runners)).toBe(0);
        expect(runners.runLint).toHaveBeenLastCalledWith(expect.anything(), cwd, false);
        expect(runners.runTests).not.toHaveBeenCalled();

        expect(await main([
            'lint',
            '--check',
        ], cwd, runners)).toBe(0);
        expect(runners.runLint).toHaveBeenLastCalledWith(expect.anything(), cwd, true);
        expect(runners.runTests).not.toHaveBeenCalled();
    });

    it('runs only tests for test subcommand and propagates exit code', async () => {
        const cwd = createProject(fullConfig);
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 1),
        };

        const code = await main([
            'test',
        ], cwd, runners);

        expect(code).toBe(1);
        expect(runners.runLint).not.toHaveBeenCalled();
        expect(runners.runTests).toHaveBeenCalledTimes(1);
    });

    it('routes mutate subcommand with positional paths, repeatable --tests, --fail-under, --diff, and --no-cache', async () => {
        const cwd = createProject(fullConfig);
        const runMutate = jest.fn(async () => 0);
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
            runMutate,
        };

        const codeA = await main([
            'mutate',
            'src/index.ts',
            '--tests',
            'test/a.test.ts',
            '--tests',
            'test/b.test.ts',
            '--fail-under',
            '85.5',
            '--no-cache',
        ], cwd, runners);
        expect(codeA).toBe(0);
        expect(runMutate).toHaveBeenLastCalledWith(expect.anything(), cwd, {
            paths: [
                'src/index.ts',
            ],
            diff: undefined,
            tests: [
                'test/a.test.ts',
                'test/b.test.ts',
            ],
            failUnder: 85.5,
            noCache: true,
        });

        const codeB = await main([
            'mutate',
            '--diff',
            'origin/main',
        ], cwd, runners);
        expect(codeB).toBe(0);
        expect(runMutate).toHaveBeenLastCalledWith(expect.anything(), cwd, {
            paths: [],
            diff: 'origin/main',
            tests: [],
            failUnder: undefined,
            noCache: false,
        });
        expect(runners.runLint).not.toHaveBeenCalled();
        expect(runners.runTests).not.toHaveBeenCalled();
    });

    it('validates test config before invoking lint on bare command', async () => {
        const cwd = createProject({
            paths: [
                'src',
            ],
        });
        const runners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const {
            result: code,
            stderr,
        } = await withCapturedStdio(() => main([], cwd, runners));

        expect(code).toBe(2);
        expect(runners.runLint).not.toHaveBeenCalled();
        expect(runners.runTests).not.toHaveBeenCalled();
        expect(stderr).toContain('max-lint: "testPaths"');
    });

    it.each([
        'strict',
        'noImplicitAny',
        'strictNullChecks',
        'noImplicitReturns',
    ])('exits 2 before invoking lint when %s is false directly or in extended base', async (flag) => {
        const directCwd = createProject(fullConfig, {
            compilerOptions: {
                [flag]: false,
            },
        });
        const directRunners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const directOutput = await withCapturedStdio(() => main([
            'lint',
        ], directCwd, directRunners));

        expect(directOutput.result).toBe(2);
        expect(directRunners.runLint).not.toHaveBeenCalled();
        expect(directOutput.stderr).toContain(`"${flag}: false"`);

        const extendedCwd = createProject(fullConfig, {
            extends: './tsconfig.base.json',
        });
        fs.writeFileSync(
            path.join(extendedCwd, 'tsconfig.base.json'),
            JSON.stringify({
                compilerOptions: {
                    [flag]: false,
                },
            }),
            'utf8',
        );
        const extendedRunners: Partial<CliRunners> = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const extendedOutput = await withCapturedStdio(() => main([
            'lint',
        ], extendedCwd, extendedRunners));

        expect(extendedOutput.result).toBe(2);
        expect(extendedRunners.runLint).not.toHaveBeenCalled();
        expect(extendedOutput.stderr).toContain(`"${flag}: false"`);
    });

    it('returns exit code 2 when a runner throws ConfigError and rethrows unexpected errors', async () => {
        const cwd = createProject(fullConfig);

        const configErrOutput = await withCapturedStdio(() => main(
            [
                'lint',
            ],
            cwd,
            {
                runLint: async () => {
                    throw new ConfigError('bad runner config');
                },
            },
        ));
        expect(configErrOutput.result).toBe(2);
        expect(configErrOutput.stderr).toBe('max-lint: bad runner config\n');

        await expect(withCapturedStdio(() => main(
            [
                'test',
            ],
            cwd,
            {
                runTests: async () => {
                    throw new Error('unexpected crash');
                },
            },
        ))).rejects.toThrow('unexpected crash');
    });

    it('uses default argv when called with no arguments', async () => {
        const originalArgv = process.argv;
        process.argv = [
            'node',
            'max-lint',
            '--version',
        ];
        try {
            const {
                result: code,
                stdout,
            } = await withCapturedStdio(() => main());
            expect(code).toBe(0);
            expect(stdout).toBe(`max-lint ${pkgVersion}\n`);
        } finally {
            process.argv = originalArgv;
        }
    });
});

describe('bin entry point', () => {
    it('compiles cleanly into a temp package layout and executes bin/max-lint.js', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const tempPkg = createTempDir('max-lint-bin-');
        const tscBin = require.resolve('typescript/bin/tsc');

        execFileSync(
            process.execPath,
            [
                tscBin,
                '-p',
                path.join(repoRoot, 'tsconfig.build.json'),
                '--outDir',
                path.join(tempPkg, 'dist'),
            ],
            {
                cwd: repoRoot,
            },
        );

        fs.mkdirSync(path.join(tempPkg, 'bin'), {
            recursive: true,
        });
        fs.copyFileSync(path.join(repoRoot, 'bin', 'max-lint.js'), path.join(tempPkg, 'bin', 'max-lint.js'));
        fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(tempPkg, 'package.json'));

        const output = execFileSync(
            process.execPath,
            [
                path.join(tempPkg, 'bin', 'max-lint.js'),
                '--version',
            ],
            {
                encoding: 'utf8',
                env: {
                    ...process.env,
                    NODE_PATH: path.join(repoRoot, 'node_modules'),
                },
            },
        );

        expect(output).toBe(`max-lint ${pkgVersion}\n`);
    });
});
