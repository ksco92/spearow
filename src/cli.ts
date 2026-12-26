import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    ConfigError,
    type MaxLintConfig,
    loadConfig,
    validateFailUnder,
    validateTestConfig,
    validateTsconfig,
} from './config';
import {
    runLint,
} from './lint';
import {
    type MutateOptions,
    runMutate,
} from './mutate';
import {
    runTests,
} from './test-step';

/**
 * Runner callbacks invoked by the CLI for lint, test, and mutate steps.
 */
export interface CliRunners {
    runLint: (config: MaxLintConfig, cwd: string, check: boolean) => Promise<number>;
    runTests: (config: MaxLintConfig, cwd: string) => Promise<number>;
    runMutate: (config: MaxLintConfig, cwd: string, options: MutateOptions) => Promise<number>;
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
        kind: 'mutate';
        options: MutateOptions;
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
    '  mutate           Run mutation testing on TypeScript source files',
    '',
    'Options:',
    '  --check              Report lint issues without autofixing (valid for default and lint)',
    '  --diff <ref>         Mutate only changed TS files against a git ref (mutate)',
    '  --tests <path>       Test file or directory to run (repeatable, mutate)',
    '  --fail-under <score> Minimum mutation score 0-100 (mutate, overrides mutateFailUnder)',
    '  --no-cache           Bypass the incremental mutation cache (mutate)',
    '  -V, --version        Print the max-lint version',
    '  -h, --help           Print this help message',
    '',
].join('\n');

const pkgJsonPath = path.resolve(__dirname, '..', 'package.json');
const PACKAGE_VERSION: string = (
    JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        version: string;
    }
).version;

function runCommand(
    shouldRunLint: boolean,
    shouldRunTests: boolean,
    check: boolean,
): ParsedCommand {
    return {
        kind: 'run',
        runLint: shouldRunLint,
        runTests: shouldRunTests,
        check,
    };
}

const SINGLE_ARG_COMMANDS: Record<string, ParsedCommand> = {
    '--version': {
        kind: 'version',
    },
    '-V': {
        kind: 'version',
    },
    '--help': {
        kind: 'help',
    },
    '-h': {
        kind: 'help',
    },
    '--check': runCommand(true, true, true),
    lint: runCommand(true, false, false),
    test: runCommand(false, true, false),
};

function parseMutateFlag(
    flag: string,
    value: string | undefined,
    options: MutateOptions,
): string | undefined {
    if (flag === '--diff') {
        if (value === undefined) {
            return 'option "--diff" requires a git ref value.';
        }
        if (value.trim().length === 0 || value.startsWith('-')) {
            return 'option "--diff" requires a non-empty git ref not starting with "-".';
        }
        options.diff = value;
        return undefined;
    }
    if (flag === '--tests') {
        if (value === undefined || value.trim().length === 0 || value.startsWith('-')) {
            return 'option "--tests" requires a non-empty path value.';
        }
        options.tests.push(value);
        return undefined;
    }
    if (value === undefined) {
        return 'option "--fail-under" requires a numeric score between 0 and 100.';
    }
    const trimmed = value.trim();
    options.failUnder = validateFailUnder(
        trimmed.length > 0 ? Number(trimmed) : Number.NaN,
        '"--fail-under"',
    );
    return undefined;
}

function parseMutateArgs(args: string[]): ParsedCommand {
    const options: MutateOptions = {
        paths: [],
        tests: [],
        noCache: false,
    };

    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (arg === '--check') {
            return {
                kind: 'error',
                message: 'option "--check" is not valid with "mutate". Run "max-lint --help" for usage.',
            };
        }
        if (arg === '--no-cache') {
            options.noCache = true;
            continue;
        }
        if (arg === '--diff' || arg === '--tests' || arg === '--fail-under') {
            const flagError = parseMutateFlag(arg, args[i + 1], options);
            if (flagError !== undefined) {
                return {
                    kind: 'error',
                    message: flagError,
                };
            }
            i += 1;
            continue;
        }
        if (arg.startsWith('-')) {
            return {
                kind: 'error',
                message: `unknown option "${arg}" for "mutate". Run "max-lint --help" for usage.`,
            };
        }
        options.paths.push(arg);
    }

    if (options.paths.length > 0 && options.diff !== undefined) {
        return {
            kind: 'error',
            message: 'cannot combine positional paths with "--diff". Run "max-lint --help" for usage.',
        };
    }

    return {
        kind: 'mutate',
        options,
    };
}

function parseArgs(argv: string[]): ParsedCommand {
    if (argv.length === 0) {
        return runCommand(true, true, false);
    }

    if (argv[0] === 'mutate') {
        return parseMutateArgs(argv.slice(1));
    }

    if (argv.length === 1) {
        const arg = argv[0];
        if (Object.hasOwn(SINGLE_ARG_COMMANDS, arg)) {
            return SINGLE_ARG_COMMANDS[arg];
        }
        const label = arg.startsWith('-') ? 'option' : 'command';
        return {
            kind: 'error',
            message: `unknown ${label} "${arg}". Run "max-lint --help" for usage.`,
        };
    }

    if (argv.length === 2 && argv[0] === 'lint' && argv[1] === '--check') {
        return runCommand(true, false, true);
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
 * @returns Process exit code (`0` pass, `1` check failure, `2` usage or config error).
 */
export async function main(
    argv: string[] = process.argv.slice(2),
    cwd: string = process.cwd(),
    runners: Partial<CliRunners> = {},
): Promise<number> {
    const activeRunners: CliRunners = {
        runLint: runners.runLint ?? runLint,
        runTests: runners.runTests ?? runTests,
        runMutate: runners.runMutate ?? runMutate,
    };

    try {
        const parsed = parseArgs(argv);
        if (parsed.kind === 'version') {
            process.stdout.write(`max-lint ${PACKAGE_VERSION}\n`);
            return 0;
        }

        if (parsed.kind === 'help') {
            process.stdout.write(USAGE);
            return 0;
        }

        if (parsed.kind === 'error') {
            process.stderr.write(`max-lint: ${parsed.message}\n`);
            return 2;
        }

        const config = loadConfig(cwd);
        if (parsed.kind === 'mutate') {
            validateTsconfig(cwd, config.tsconfig);
            return await activeRunners.runMutate(config, cwd, parsed.options);
        }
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
            process.stderr.write(`max-lint: ${error.message}\n`);
            return 2;
        }
        throw error;
    }
}
