import type { MaxLintConfig } from './config';

/**
 * Run ESLint and TypeScript type-checking for the configured project.
 *
 * @param _config - Loaded max-lint configuration.
 * @param _cwd - Project root directory.
 * @param _check - When true, report issues without autofixing.
 * @returns Exit code (`0` on success, `1` on lint or type errors, `2` on config errors).
 */
export async function runLint(
    _config: MaxLintConfig,
    _cwd: string,
    _check: boolean,
): Promise<number> {
    throw new Error('lint runner is not implemented yet');
}
