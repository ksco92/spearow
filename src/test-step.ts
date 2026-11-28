import type { MaxLintConfig } from './config';

/**
 * Run Jest tests and coverage checks for the configured project.
 *
 * @param _config - Loaded max-lint configuration.
 * @param _cwd - Project root directory.
 * @returns Exit code (`0` on success, `1` on test or coverage failures, `2` on config errors).
 */
export async function runTests(
    _config: MaxLintConfig,
    _cwd: string,
): Promise<number> {
    throw new Error('test runner is not implemented yet');
}
