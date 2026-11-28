import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    ConfigError,
    type MaxLintConfig,
    loadConfig,
    validateTestConfig,
    validateTsconfig,
} from './config';
import { runLint } from './lint';
import { runTests } from './test-step';

/**
 * Runner callbacks invoked by the CLI for lint and test steps.
 */
export interface CliRunners {
    runLint: (config: MaxLintConfig, cwd: string, check: boolean) => Promise<number>;
    runTests: (config: MaxLintConfig, cwd: string) => Promise<number>;
}

/**
 * Output writers used by the CLI.
 */
export interface CliIo {
    stdout: (chunk: string) => void;
    stderr: (chunk: string) => void;
}

type ParsedCommand =
    | {
        kind: 'version';
    }
    | {
        kind: 'help';
    }
    | {
        kind: 'run';
        runLint: boolean;
        runTests: boolean;
        check: boolean;
    }
    | {
        kind: 'error';
        message: string;
    };

const USAGE = [
    'Usage: max-lint [command] [options]',
    '',
    'Commands:',
    '  (default)        Run lint (autofix) followed by tests',
    '  lint             Run ESLint and TypeScript type-checking',
    '  test             Run Jest tests with coverage enforcement',
    '',
    'Options:',
    '  --check          Report lint issues without autofixing (valid for default and lint)',
    '  -V, --version    Print the max-lint version',
    '  -h, --help       Print this help message',
    '',
].join('\n');

const pkgJsonPath = path.resolve(__dirname, '..', 'package.json');
const pkgMeta = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
    version: string;
};

/**
 * Package version read from `package.json`.
 */
export const PACKAGE_VERSION: string = pkgMeta.version;

function parseArgs(argv: string[]): ParsedCommand {
    if (argv.length === 0) {
        return {
            kind: 'run',
            runLint: true,
            runTests: true,
            check: false,
        };
    }

    if (argv.length === 1) {
        const arg = argv[0];
        if (arg === '--version' || arg === '-V') {
            return {
                kind: 'version',
            };
        }
        if (arg === '--help' || arg === '-h') {
            return {
                kind: 'help',
            };
        }
        if (arg === '--check') {
            return {
                kind: 'run',
                runLint: true,
                runTests: true,
                check: true,
            };
        }
        if (arg === 'lint') {
            return {
                kind: 'run',
                runLint: true,
                runTests: false,
                check: false,
            };
        }
        if (arg === 'test') {
            return {
                kind: 'run',
                runLint: false,
                runTests: true,
                check: false,
            };
        }

        const label = arg.startsWith('-') ? 'option' : 'command';
        return {
            kind: 'error',
            message: `unknown ${label} "${arg}". Run "max-lint --help" for usage.`,
        };
    }

    if (argv.length === 2 && argv[0] === 'lint' && argv[1] === '--check') {
        return {
            kind: 'run',
            runLint: true,
            runTests: false,
            check: true,
        };
    }

    if (argv[0] === 'test' && argv.includes('--check')) {
        return {
            kind: 'error',
            message: 'option "--check" is not valid with "test". Run "max-lint --help" for usage.',
        };
    }

    return {
        kind: 'error',
        message: `invalid arguments "${argv.join(' ')}". Run "max-lint --help" for usage.`,
    };
}

/**
 * Execute the `max-lint` CLI.
 *
 * @param argv - Command-line arguments excluding node and script path.
 * @param cwd - Working directory containing `package.json`.
 * @param runners - Optional runner overrides for lint and test execution.
 * @param io - Optional stdout and stderr writers.
 * @returns Process exit code (`0` pass, `1` check failure, `2` usage or config error).
 */
export async function main(
    argv: string[] = process.argv.slice(2),
    cwd: string = process.cwd(),
    runners: Partial<CliRunners> = {},
    io: Partial<CliIo> = {},
): Promise<number> {
    const stdout = io.stdout ?? process.stdout.write.bind(process.stdout);
    const stderr = io.stderr ?? process.stderr.write.bind(process.stderr);

    const parsed = parseArgs(argv);
    if (parsed.kind === 'version') {
        stdout(`max-lint ${PACKAGE_VERSION}\n`);
        return 0;
    }

    if (parsed.kind === 'help') {
        stdout(USAGE);
        return 0;
    }

    if (parsed.kind === 'error') {
        stderr(`max-lint: ${parsed.message}\n`);
        return 2;
    }

    const activeRunners: CliRunners = {
        runLint: runners.runLint ?? runLint,
        runTests: runners.runTests ?? runTests,
    };

    try {
        const config = loadConfig(cwd);
        if (parsed.runTests) {
            validateTestConfig(config);
        }
        validateTsconfig(cwd, config.tsconfig);

        if (parsed.runLint) {
            const lintExit = await activeRunners.runLint(config, cwd, parsed.check);
            if (lintExit !== 0) {
                return lintExit;
            }
        }

        if (parsed.runTests) {
            return await activeRunners.runTests(config, cwd);
        }

        return 0;
    } catch (error: unknown) {
        if (error instanceof ConfigError) {
            stderr(`max-lint: ${error.message}\n`);
            return 2;
        }
        throw error;
    }
}
