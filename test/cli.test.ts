import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    type CliRunners,
    main,
} from '../src/cli';
import { ConfigError } from '../src/config';
import { runLint } from '../src/lint';
import { runTests } from '../src/test-step';
import {
    cleanupTempDirs,
    createTempDir,
    createTempProject,
} from './helpers';

const pkgVersion = (
    JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'),
    ) as {
        version: string;
    }
).version;

interface CapturedOutput {
    stdout: string[];
    stderr: string[];
    restore: () => void;
}

function captureOutput(): CapturedOutput {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        stdout.push(String(chunk));
        return true;
    });
    const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        stderr.push(String(chunk));
        return true;
    });

    return {
        stdout,
        stderr,
        restore: (): void => {
            stdoutSpy.mockRestore();
            stderrSpy.mockRestore();
        },
    };
}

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
        const output = captureOutput();
        try {
            const code = await main([
                flag,
            ]);

            expect(code).toBe(0);
            expect(output.stdout.join('')).toBe(`max-lint ${pkgVersion}\n`);
            expect(output.stderr.join('')).toBe('');
        } finally {
            output.restore();
        }
    });

    it.each([
        '--help',
        '-h',
    ])('prints usage and exits 0 for %s', async (flag) => {
        const output = captureOutput();
        try {
            const code = await main([
                flag,
            ]);

            expect(code).toBe(0);
            expect(output.stdout.join('')).toContain('Usage: max-lint [command] [options]');
            expect(output.stderr.join('')).toBe('');
        } finally {
            output.restore();
        }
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
    ])('returns exit code 2 for invalid argv %j', async (argv, pattern) => {
        const output = captureOutput();
        try {
            const code = await main(argv);

            expect(code).toBe(2);
            expect(output.stderr.join('')).toMatch(pattern);
        } finally {
            output.restore();
        }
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
        const runners: CliRunners = {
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
        const runners: CliRunners = {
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
        const runners: CliRunners = {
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
        const runners: CliRunners = {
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
        const runners: CliRunners = {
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

    it('validates test config before invoking lint on bare command', async () => {
        const cwd = createProject({
            paths: [
                'src',
            ],
        });
        const output = captureOutput();
        const runners: CliRunners = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        try {
            const code = await main([], cwd, runners);

            expect(code).toBe(2);
            expect(runners.runLint).not.toHaveBeenCalled();
            expect(runners.runTests).not.toHaveBeenCalled();
            expect(output.stderr.join('')).toContain('max-lint: "testPaths"');
        } finally {
            output.restore();
        }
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
        const directOutput = captureOutput();
        const directRunners: CliRunners = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        try {
            const directCode = await main([
                'lint',
            ], directCwd, directRunners);

            expect(directCode).toBe(2);
            expect(directRunners.runLint).not.toHaveBeenCalled();
            expect(directOutput.stderr.join('')).toContain(`"${flag}: false"`);
        } finally {
            directOutput.restore();
        }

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
        const extendedOutput = captureOutput();
        const extendedRunners: CliRunners = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        try {
            const extendedCode = await main([
                'lint',
            ], extendedCwd, extendedRunners);

            expect(extendedCode).toBe(2);
            expect(extendedRunners.runLint).not.toHaveBeenCalled();
            expect(extendedOutput.stderr.join('')).toContain(`"${flag}: false"`);
        } finally {
            extendedOutput.restore();
        }
    });

    it('returns exit code 2 when a runner throws ConfigError and rethrows unexpected errors', async () => {
        const cwd = createProject(fullConfig);
        const output = captureOutput();

        try {
            const configErrCode = await main(
                [
                    'lint',
                ],
                cwd,
                {
                    runLint: async () => {
                        throw new ConfigError('bad runner config');
                    },
                },
            );
            expect(configErrCode).toBe(2);
            expect(output.stderr.join('')).toBe('max-lint: bad runner config\n');

            await expect(
                main(
                    [
                        'test',
                    ],
                    cwd,
                    {
                        runTests: async () => {
                            throw new Error('unexpected crash');
                        },
                    },
                ),
            ).rejects.toThrow('unexpected crash');
        } finally {
            output.restore();
        }
    });

    it('uses default argv when called with no arguments', async () => {
        const originalArgv = process.argv;
        const output = captureOutput();
        process.argv = [
            'node',
            'max-lint',
            '--version',
        ];
        try {
            const code = await main();
            expect(code).toBe(0);
            expect(output.stdout.join('')).toBe(`max-lint ${pkgVersion}\n`);
        } finally {
            process.argv = originalArgv;
            output.restore();
        }
    });
});

describe('placeholder runners and bin entry point', () => {
    const sampleConfig = {
        paths: [
            'src',
        ],
        testPaths: [
            'test',
        ],
        coverageSource: [
            'src',
        ],
        coverageOmit: [],
        coverageDir: 'coverage',
        exclude: [],
        tsconfig: 'tsconfig.json',
        preset: 'node' as const,
        assertFunctions: [],
        perFileIgnores: {},
    };

    it('default lint and test placeholders reject clearly until implemented', async () => {
        await expect(runLint(sampleConfig, process.cwd(), false)).rejects.toThrow(
            'lint runner is not implemented yet',
        );
        await expect(runTests(sampleConfig, process.cwd())).rejects.toThrow(
            'test runner is not implemented yet',
        );
    });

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
