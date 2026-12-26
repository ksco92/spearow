import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    ESLint,
} from 'eslint';
import * as ts from 'typescript';

import {
    ConfigError,
    type MaxLintConfig,
    isEscapingRelative,
    validateTsconfig,
} from './config';
import {
    buildEslintConfig,
} from './eslint-config';
import {
    runSuiteChecks,
} from './suite';

function runTypeCheck(cwd: string, tsconfig: string): number {
    const parsed = validateTsconfig(cwd, tsconfig);
    const program = ts.createProgram(parsed.fileNames, {
        ...parsed.options,
        noEmit: true,
    });
    const diagnostics = ts.getPreEmitDiagnostics(program);

    if (diagnostics.length === 0) {
        return 0;
    }

    const formatHost: ts.FormatDiagnosticsHost = {
        getCurrentDirectory: () => cwd,
        getCanonicalFileName: (fileName) => fileName,
        getNewLine: () => ts.sys.newLine,
    };
    process.stderr.write(ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost));
    return 1;
}

/**
 * Run ESLint, TypeScript type-checking, and read-only suite/lockfile checks for the project.
 *
 * @param config - Loaded max-lint configuration.
 * @param cwd - Project root directory.
 * @param check - When true, report issues without autofixing.
 * @returns Exit code (`0` on success, `1` on lint, type, suite, or lockfile errors).
 */
export async function runLint(
    config: MaxLintConfig,
    cwd: string,
    check: boolean,
): Promise<number> {
    const resolvedCwd = fs.realpathSync(cwd);
    const overrideConfig = await buildEslintConfig(config, resolvedCwd);

    const eslint = new ESLint({
        cwd: resolvedCwd,
        overrideConfigFile: true,
        overrideConfig,
        fix: !check,
        globInputPaths: false,
        errorOnUnmatchedPattern: false,
        warnIgnored: false,
    });

    const results = await eslint.lintFiles([
        ...config.paths,
        ...config.testPaths,
    ]);

    if (results.length === 0) {
        throw new ConfigError(
            'no TypeScript files found under "paths" and "testPaths"; check your "max-lint" config.',
        );
    }

    const lintedFiles = new Set<string>();
    for (const result of results) {
        const realPath = fs.realpathSync(result.filePath);
        const rel = path.relative(resolvedCwd, realPath);
        if (isEscapingRelative(rel)) {
            throw new ConfigError(
                `file "${result.filePath}" resolves outside project root ${resolvedCwd}.`,
            );
        }
        lintedFiles.add(realPath);
    }

    if (!check) {
        await ESLint.outputFixes(results);
    }

    const formatter = await eslint.loadFormatter('stylish');
    const formatted = await formatter.format(results);
    if (formatted.length > 0) {
        process.stdout.write(formatted);
    }

    const hasLintProblems = results.some(
        (result) => result.errorCount > 0 || result.fatalErrorCount > 0 || result.warningCount > 0,
    );
    if (hasLintProblems) {
        return 1;
    }

    const tscExit = runTypeCheck(resolvedCwd, config.tsconfig);
    if (tscExit !== 0) {
        return tscExit;
    }

    const violations = runSuiteChecks(config, resolvedCwd, lintedFiles);
    for (const violation of violations) {
        process.stdout.write(`${violation.file}:${violation.line}:1: ${violation.code} ${violation.message}\n`);
    }
    return violations.length > 0 ? 1 : 0;
}
