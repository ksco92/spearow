import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    type CliIo,
    type CliRunners,
    PACKAGE_VERSION,
    main,
} from '../src/cli';
import { ConfigError } from '../src/config';
import { runLint } from '../src/lint';
import { runTests } from '../src/test-step';

const tempDirs: string[] = [];

interface CapturedIo {
    io: CliIo;
    stdout: string[];
    stderr: string[];
}

function createCapturedIo(): CapturedIo {
    const stdout: string[] = [];
    const stderr: string[] = [];
    return {
        io: {
            stdout: (chunk: string): void => {
                stdout.push(chunk);
            },
            stderr: (chunk: string): void => {
                stderr.push(chunk);
            },
        },
        stdout,
        stderr,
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-lint-cli-'));
    tempDirs.push(dir);

    fs.mkdirSync(path.join(dir, 'src'), {
        recursive: true,
    });
    fs.mkdirSync(path.join(dir, 'test'), {
        recursive: true,
    });
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const n = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'test', 'index.test.ts'), 'export {};\n', 'utf8');
    fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
            name: 'cli-fixture',
            'max-lint': maxLint,
        }),
        'utf8',
    );
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig), 'utf8');

    return dir;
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

describe('CLI version and help flags', () => {
    it.each([
        '--version',
        '-V',
    ])('prints version and exits 0 for %s', async (flag) => {
        const captured = createCapturedIo();
        const code = await main([
            flag,
        ], undefined, undefined, captured.io);

        expect(code).toBe(0);
        expect(captured.stdout.join('')).toBe(`max-lint ${PACKAGE_VERSION}\n`);
        expect(captured.stderr.join('')).toBe('');
    });

    it.each([
        '--help',
        '-h',
    ])('prints usage and exits 0 for %s', async (flag) => {
        const captured = createCapturedIo();
        const code = await main([
            flag,
        ], undefined, undefined, captured.io);

        expect(code).toBe(0);
        expect(captured.stdout.join('')).toContain('Usage: max-lint [command] [options]');
        expect(captured.stderr.join('')).toBe('');
    });

    it('uses process stdout and stderr defaults when io is omitted', async () => {
        const stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

        try {
            const versionCode = await main([
                '--version',
            ]);
            const errorCode = await main([
                '--unknown-flag',
            ]);

            expect(versionCode).toBe(0);
            expect(errorCode).toBe(2);
            expect(stdoutSpy).toHaveBeenCalledWith(`max-lint ${PACKAGE_VERSION}\n`);
            expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining('unknown option "--unknown-flag"'));
        } finally {
            stdoutSpy.mockRestore();
            stderrSpy.mockRestore();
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
        const captured = createCapturedIo();
        const code = await main(argv, undefined, undefined, captured.io);

        expect(code).toBe(2);
        expect(captured.stderr.join('')).toMatch(pattern);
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

        const code = await main([], cwd, runners, createCapturedIo().io);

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
        ], cwd, runners, createCapturedIo().io);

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

        const code = await main([], cwd, runners, createCapturedIo().io);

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
        ], cwd, runners, createCapturedIo().io)).toBe(0);
        expect(runners.runLint).toHaveBeenLastCalledWith(expect.anything(), cwd, false);
        expect(runners.runTests).not.toHaveBeenCalled();

        expect(await main([
            'lint',
            '--check',
        ], cwd, runners, createCapturedIo().io)).toBe(0);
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
        ], cwd, runners, createCapturedIo().io);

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
        const captured = createCapturedIo();
        const runners: CliRunners = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const code = await main([], cwd, runners, captured.io);

        expect(code).toBe(2);
        expect(runners.runLint).not.toHaveBeenCalled();
        expect(runners.runTests).not.toHaveBeenCalled();
        expect(captured.stderr.join('')).toContain('max-lint: "testPaths"');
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
        const directCaptured = createCapturedIo();
        const directRunners: CliRunners = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const directCode = await main([
            'lint',
        ], directCwd, directRunners, directCaptured.io);

        expect(directCode).toBe(2);
        expect(directRunners.runLint).not.toHaveBeenCalled();
        expect(directCaptured.stderr.join('')).toContain(`"${flag}: false"`);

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
        const extendedCaptured = createCapturedIo();
        const extendedRunners: CliRunners = {
            runLint: jest.fn(async () => 0),
            runTests: jest.fn(async () => 0),
        };

        const extendedCode = await main([
            'lint',
        ], extendedCwd, extendedRunners, extendedCaptured.io);

        expect(extendedCode).toBe(2);
        expect(extendedRunners.runLint).not.toHaveBeenCalled();
        expect(extendedCaptured.stderr.join('')).toContain(`"${flag}: false"`);
    });

    it('returns exit code 2 when a runner throws ConfigError and rethrows unexpected errors', async () => {
        const cwd = createProject(fullConfig);
        const captured = createCapturedIo();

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
            captured.io,
        );
        expect(configErrCode).toBe(2);
        expect(captured.stderr.join('')).toBe('max-lint: bad runner config\n');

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
                captured.io,
            ),
        ).rejects.toThrow('unexpected crash');
    });

    it('uses default argv when called with no arguments', async () => {
        const originalArgv = process.argv;
        const captured = createCapturedIo();
        process.argv = [
            'node',
            'max-lint',
            '--version',
        ];
        try {
            const code = await main(undefined, undefined, undefined, captured.io);
            expect(code).toBe(0);
            expect(captured.stdout.join('')).toBe(`max-lint ${PACKAGE_VERSION}\n`);
        } finally {
            process.argv = originalArgv;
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

    it('executes bin/max-lint.js for --version', () => {
        const binPath = path.resolve(__dirname, '..', 'bin', 'max-lint.js');
        const output = execFileSync(process.execPath, [
            binPath,
            '--version',
        ], {
            encoding: 'utf8',
        });

        expect(output).toBe(`max-lint ${PACKAGE_VERSION}\n`);
    });
});
