import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { type MaxLintConfig, validateTestConfig } from './config';

/**
 * Minimum required global coverage percentage enforced across all metrics.
 */
export const COVERAGE_THRESHOLD: number = 95;

/**
 * Generated Jest configuration passed directly to the bundled Jest runner.
 */
export interface JestConfig {
    rootDir: string;
    testEnvironment: string;
    roots: string[];
    testMatch: string[];
    transform: Record<
        string,
        [
            string,
            {
                tsconfig: string;
                diagnostics: {
                    ignoreCodes: number[];
                };
            },
        ]
    >;
    collectCoverage: boolean;
    collectCoverageFrom: string[];
    coverageDirectory: string;
    coverageReporters: string[];
    coverageThreshold: {
        global: {
            statements: number;
            branches: number;
            functions: number;
            lines: number;
        };
    };
}

interface CoverageSummary {
    total?: {
        statements?: {
            total?: unknown;
        };
    };
}

const TS_JEST_HYBRID_MODULE_CODE = 151002;
const ZERO_STATEMENTS_MESSAGE =
    "max-lint: coverage measured no files that contain statements; check 'coverageSource' and 'coverageOmit' in package.json.\n";
// Clear -e from execArgv before Jest forks workers, and bypass jest/bin's import-local check.
const JEST_BOOTSTRAP_SCRIPT =
    'process.execArgv = []; if (process.env.NODE_ENV == null) { process.env.NODE_ENV = "test"; } require(process.argv[1]).run(process.argv.slice(2));';

/**
 * Build an isolated Jest configuration enforcing max-lint's coverage rules.
 *
 * @param config - Validated max-lint configuration.
 * @param cwd - Project root directory.
 * @returns Complete Jest configuration object.
 */
export function buildJestConfig(config: MaxLintConfig, cwd: string): JestConfig {
    return {
        rootDir: cwd,
        testEnvironment: config.preset === 'react'
            ? require.resolve('jest-environment-jsdom')
            : 'node',
        roots: config.testPaths.map((entry) => path.resolve(cwd, entry)),
        testMatch: [
            '**/*.test.ts',
            '**/*.test.tsx',
        ],
        transform: {
            '^.+\\.tsx?$': [
                require.resolve('ts-jest'),
                {
                    tsconfig: path.resolve(cwd, config.tsconfig),
                    diagnostics: {
                        ignoreCodes: [
                            TS_JEST_HYBRID_MODULE_CODE,
                        ],
                    },
                },
            ],
        },
        collectCoverage: true,
        collectCoverageFrom: [
            ...config.coverageSource,
            ...config.coverageOmit.map((pattern) => `!${pattern}`),
        ],
        coverageDirectory: path.resolve(cwd, config.coverageDir),
        coverageReporters: [
            'html',
            'text-summary',
            'text',
            'lcov',
            'json-summary',
        ],
        coverageThreshold: {
            global: {
                statements: COVERAGE_THRESHOLD,
                branches: COVERAGE_THRESHOLD,
                functions: COVERAGE_THRESHOLD,
                lines: COVERAGE_THRESHOLD,
            },
        },
    };
}

function runBundledJest(jestConfig: JestConfig, cwd: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const child = spawn(
            process.execPath,
            [
                '-e',
                JEST_BOOTSTRAP_SCRIPT,
                require.resolve('jest'),
                '--config',
                JSON.stringify(jestConfig),
                '--no-cache',
            ],
            {
                cwd,
                stdio: [
                    'ignore',
                    'pipe',
                    'pipe',
                ],
            },
        );

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            process.stdout.write(chunk);
        });
        child.stderr.on('data', (chunk: string) => {
            process.stderr.write(chunk);
        });
        child.on('error', reject);
        child.on('close', (code) => {
            resolve(code ?? 1);
        });
    });
}

function hasMeasuredStatements(summaryPath: string): boolean {
    try {
        const raw = fs.readFileSync(summaryPath, 'utf8');
        const summary = JSON.parse(raw) as CoverageSummary;
        const total = summary.total?.statements?.total;
        return typeof total === 'number' && total > 0;
    } catch {
        return false;
    }
}

/**
 * Run bundled Jest tests and enforce global coverage thresholds and non-zero statement measurement.
 *
 * @param config - Validated max-lint configuration.
 * @param cwd - Project root directory.
 * @returns Exit code (`0` on success, `1` on test, coverage, or zero-statement failure).
 */
export async function runTests(
    config: MaxLintConfig,
    cwd: string,
): Promise<number> {
    validateTestConfig(config);

    const jestConfig = buildJestConfig(config, cwd);
    const summaryPath = path.join(jestConfig.coverageDirectory, 'coverage-summary.json');
    fs.rmSync(summaryPath, {
        force: true,
    });

    const exitCode = await runBundledJest(jestConfig, cwd);
    if (exitCode !== 0) {
        return 1;
    }

    if (!hasMeasuredStatements(summaryPath)) {
        process.stderr.write(ZERO_STATEMENTS_MESSAGE);
        return 1;
    }

    return 0;
}
