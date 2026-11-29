import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    main,
} from '../src/cli';
import {
    ConfigError,
    type MaxLintConfig,
} from '../src/config';
import {
    buildEslintConfig,
} from '../src/eslint-config';
import {
    runLint,
} from '../src/lint';
import {
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    makeConfig,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(20000);

interface LintResult {
    code: number;
    stdout: string;
    stderr: string;
}

const DEFAULT_TSCONFIG = {
    compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        lib: [
            'ES2022',
        ],
        strict: true,
        noImplicitAny: true,
        strictNullChecks: true,
        noImplicitReturns: true,
        noEmit: true,
    },
    include: [
        'src/**/*.ts',
        'test/**/*.ts',
    ],
};

const REACT_TSCONFIG = {
    compilerOptions: {
        ...DEFAULT_TSCONFIG.compilerOptions,
        lib: [
            'ES2022',
            'DOM',
        ],
        jsx: 'react',
    },
    include: [
        'src/**/*.ts',
        'src/**/*.tsx',
        'test/**/*.ts',
        'test/**/*.tsx',
        'types/**/*.d.ts',
    ],
};

const REACT_SHIM_DTS = [
    'declare namespace JSX {',
    '    interface IntrinsicElements {',
    '        div: { children?: unknown };',
    '        button: { onClick?: () => void; children?: unknown };',
    '        span: { children?: unknown };',
    '    }',
    '}',
    "declare module 'react' {",
    '    export interface ReactElement {',
    '        type: unknown;',
    '    }',
    '    export class Component<P = Record<string, never>> {',
    '        props: P;',
    '        constructor(props: P);',
    '        render(): ReactElement;',
    '    }',
    '    export function createElement(type: unknown, props: unknown, ...children: unknown[]): ReactElement;',
    '    export function useState<T>(initial: T): [T, (next: T) => void];',
    '    export function useEffect(effect: () => void, deps?: readonly unknown[]): void;',
    '    const React: {',
    '        createElement: typeof createElement;',
    '        Component: typeof Component;',
    '    };',
    '    export default React;',
    '}',
    "declare module 'react-dom' {",
    '    export function createPortal(children: unknown, container: unknown): unknown;',
    '}',
    "declare module 'react-dom/client' {",
    '    export function createRoot(container: unknown): { render(node: unknown): void };',
    '}',
    "declare module 'other-pkg' {",
    '    export function formatLabel(text: string): string;',
    '}',
    '',
].join('\n');

const JEST_SHIM_DTS = [
    'declare function describe(name: string, fn: () => void): void;',
    'declare const it: {',
    '    (name: string, fn: () => void): void;',
    '    skip(name: string, fn: () => void): void;',
    '};',
    'declare function expect(value: unknown): { toBe(expected: unknown): void };',
    '',
].join('\n');

const CLEAN_NODE_SOURCE = [
    '/**',
    ' * Add two numbers together.',
    ' *',
    ' * @param a - First operand.',
    ' * @param b - Second operand.',
    ' * @returns Sum of both operands.',
    ' */',
    'export function add(a: number, b: number): number {',
    '    const pair = {',
    '        a,',
    '        b,',
    '    };',
    '    return pair.a + pair.b;',
    '}',
    '',
].join('\n');

function createFixture(
    files: Record<string, string>,
    tsconfig: Record<string, unknown> = DEFAULT_TSCONFIG,
): string {
    return createTempProject(
        undefined,
        {
            'tsconfig.json': JSON.stringify(tsconfig, null, 2),
            ...files,
        },
        'max-lint-lint-',
    );
}

async function runCaptured(
    config: MaxLintConfig,
    cwd: string,
    check: boolean,
): Promise<LintResult> {
    const {
        result: code,
        stdout,
        stderr,
    } = await withCapturedStdio(() => runLint(config, cwd, check));
    return {
        code,
        stdout,
        stderr: stderr
            .split('\n')
            .filter((line) => !line.includes('ExperimentalWarning: VM Modules') && !line.includes('--trace-warnings'))
            .join('\n')
            .trim(),
    };
}

afterEach(cleanupTempDirs);

describe('buildEslintConfig', () => {
    it('includes React rules only when preset is react', async () => {
        const nodeConfigs = await buildEslintConfig(makeConfig({
            preset: 'node',
        }), process.cwd());
        const reactConfigs = await buildEslintConfig(makeConfig({
            preset: 'react',
        }), process.cwd());

        const hasReactPlugin = (configs: Awaited<ReturnType<typeof buildEslintConfig>>): boolean => configs.some(
            (cfg) => cfg.plugins !== undefined && '@eslint-react' in cfg.plugins,
        );

        expect(hasReactPlugin(nodeConfigs)).toBe(false);
        expect(hasReactPlugin(reactConfigs)).toBe(true);
    });
});

describe('runLint core behavior', () => {
    it('passes on a clean Node TypeScript project', async () => {
        const cwd = createFixture({
            'src/index.ts': CLEAN_NODE_SOURCE,
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
    });

    it('fails on debugger statement proving js.configs.recommended rules are active', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                '/**',
                ' * Trigger a debugger probe.',
                ' *',
                ' * @returns Constant numeric result.',
                ' */',
                'export function probe(): number {',
                '    debugger;',
                '    return 1;',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('no-debugger');
    });

    it('autofixes formatting violations on disk when check is false and leaves files untouched when check is true', async () => {
        const unformatted = [
            'import { helper } from "./helper";',
            'import * as path from "node:path";',
            '',
            '/**',
            ' * Join a path with helper suffix.',
            ' *',
            ' * @param name - Input name.',
            ' * @returns Combined label.',
            ' */',
            'export function build(name: string): string {',
            '  const opts = { a: 1, b: 2 };',
            '  return path.join(helper(name), String(opts.a + opts.b));',
            '}',
            '',
        ].join('\n');
        const helperSource = [
            '/**',
            ' * Return the input value.',
            ' *',
            ' * @param value - Text to return.',
            ' * @returns Same text.',
            ' */',
            'export function helper(value: string): string {',
            '    return value;',
            '}',
            '',
        ].join('\n');

        const cwd = createFixture(
            {
                'src/index.ts': unformatted,
                'src/helper.ts': helperSource,
                'types/node-path.d.ts': "declare module 'node:path' {\n    export function join(...parts: string[]): string;\n}\n",
            },
            {
                ...DEFAULT_TSCONFIG,
                include: [
                    'src/**/*.ts',
                    'types/**/*.d.ts',
                ],
            },
        );
        const indexPath = path.join(cwd, 'src', 'index.ts');

        const checkResult = await runCaptured(makeConfig(), cwd, true);
        expect(checkResult.code).toBe(1);
        expect(fs.readFileSync(indexPath, 'utf8')).toBe(unformatted);

        const fixResult = await runCaptured(makeConfig(), cwd, false);
        expect(fixResult.code).toBe(0);

        const fixed = fs.readFileSync(indexPath, 'utf8');
        expect(fixed).not.toBe(unformatted);
        expect(fixed.indexOf("import * as path from 'node:path';")).toBeLessThan(
            fixed.indexOf("from './helper';"),
        );
        expect(fixed).toMatch(/ {4}const opts = \{\n {8}a: 1,\n {8}b: 2,\s*\n {4}\};/);

        const recheckResult = await runCaptured(makeConfig(), cwd, true);
        expect(recheckResult.code).toBe(0);
    });

    it('ignores a hostile eslint.config.js in the target project', async () => {
        const cwd = createFixture({
            'eslint.config.js': 'module.exports = [{ rules: { "no-debugger": "off" } }];\n',
            'src/index.ts': [
                '/**',
                ' * Probe debugger under hostile config.',
                ' *',
                ' * @returns One.',
                ' */',
                'export function probe(): number {',
                '    debugger;',
                '    return 1;',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('no-debugger');
    });

    it('throws ConfigError when zero lintable TypeScript files are found and exits 2 via CLI', async () => {
        const cwd = createFixture({
            'src/ignored.js': 'const x = 1;\n',
            'package.json': JSON.stringify({
                name: 'empty-ts-fixture',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                },
            }),
        });

        await expect(runLint(makeConfig(), cwd, true)).rejects.toThrow(ConfigError);

        const {
            result: cliCode,
            stderr,
        } = await withCapturedStdio(() => main([
            'lint',
            '--check',
        ], cwd));
        expect(cliCode).toBe(2);
        expect(stderr).toContain('no TypeScript files found');
    });

    it('ignores .mjs and .cjs files and throws ConfigError when no TypeScript files exist', async () => {
        const cwd = createFixture({
            'src/esm.mjs': 'export const a = 1;\n',
            'src/cjs.cjs': 'module.exports = { a: 1 };\n',
        });

        await expect(runLint(makeConfig(), cwd, true)).rejects.toThrow(ConfigError);
    });

    it('rejects symlinks resolving outside project root without modifying the external target', async () => {
        const externalDir = createTempDir('max-lint-ext-');
        const externalContent = 'export const secret = "unformatted";\n';
        const externalFile = path.join(externalDir, 'external.ts');
        fs.writeFileSync(externalFile, externalContent, 'utf8');

        const cwd = createFixture({
            'src/index.ts': CLEAN_NODE_SOURCE,
        });
        fs.symlinkSync(externalFile, path.join(cwd, 'src', 'linked.ts'));

        await expect(runLint(makeConfig(), cwd, false)).rejects.toThrow(ConfigError);
        expect(fs.readFileSync(externalFile, 'utf8')).toBe(externalContent);
    });

    it('autofixes multi-pass lint rules under CI=true without crashing type-aware parsing', async () => {
        const cwd = createFixture({
            'src/helper.ts': [
                '/**',
                ' * Wrap a formatted string.',
                ' *',
                ' * @param text - Input text.',
                ' * @returns Wrapped text.',
                ' */',
                'export function wrap(text: string): string {',
                '    return text;',
                '}',
                '',
            ].join('\n'),
            'src/index.ts': [
                'import { wrap } from "./helper";',
                '',
                '/**',
                ' * Format a promise result with autofixable style violations.',
                ' *',
                ' * @returns Promise resolving to formatted text.',
                ' */',
                'export async function loadLabel(): Promise<string> {',
                '  const parts = ["a", "b"];',
                '  await Promise.resolve();',
                '  return wrap(parts.join("-"));',
                '}',
                '',
            ].join('\n'),
        });
        const previousCi = process.env.CI;
        process.env.CI = 'true';
        try {
            const result = await runCaptured(makeConfig(), cwd, false);
            expect(result.code).toBe(0);
            expect(fs.readFileSync(path.join(cwd, 'src', 'index.ts'), 'utf8')).toContain("    return wrap(parts.join('-'));");
        } finally {
            if (previousCi === undefined) {
                delete process.env.CI;
            } else {
                process.env.CI = previousCi;
            }
        }
    });
});

describe('runLint rule categories', () => {
    it('fails on missing JSDoc for exported function', async () => {
        const cwd = createFixture({
            'src/index.ts': 'export function undocumented(x: number): number {\n    return x;\n}\n',
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('jsdoc/require-jsdoc');
    });

    it('exempts non-exported helper class methods from public param/returns rules while enforcing them on exported classes', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                'class InternalHelper {',
                '    /**',
                '     * Brief internal note.',
                '     */',
                '    public compute(value: number): number {',
                '        return value + 1;',
                '    }',
                '}',
                '',
                '/**',
                ' * Delegate to internal helper.',
                ' *',
                ' * @param value - Input value.',
                ' * @returns Incremented value.',
                ' */',
                'export function run(value: number): number {',
                '    return new InternalHelper().compute(value);',
                '}',
                '',
            ].join('\n'),
        });

        const internalResult = await runCaptured(makeConfig(), cwd, true);
        expect(internalResult.code).toBe(0);

        fs.writeFileSync(
            path.join(cwd, 'src', 'index.ts'),
            [
                '/**',
                ' * Public service class.',
                ' */',
                'export class PublicService {',
                '    /**',
                '     * Missing param and returns tags.',
                '     */',
                '    public compute(value: number): number {',
                '        return value + 1;',
                '    }',
                '}',
                '',
            ].join('\n'),
            'utf8',
        );
        const exportedResult = await runCaptured(makeConfig(), cwd, true);

        expect(exportedResult.code).toBe(1);
        expect(exportedResult.stdout).toContain('jsdoc/require-param');
        expect(exportedResult.stdout).toContain('jsdoc/require-returns');
    });

    it('fails on circular imports between TypeScript files', async () => {
        const cwd = createFixture({
            'src/a.ts': [
                'import {',
                '    b,',
                "} from './b';",
                '',
                '/**',
                ' * Value derived from b.',
                ' */',
                'export const a: number = b + 1;',
                '',
            ].join('\n'),
            'src/b.ts': [
                'import {',
                '    a,',
                "} from './a';",
                '',
                '/**',
                ' * Value derived from a.',
                ' */',
                'export const b: number = a + 1;',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('import-x/no-cycle');
    });

    it('fails on duplicate imports', async () => {
        const cwd = createFixture({
            'src/helper.ts': [
                '/**',
                ' * First constant.',
                ' */',
                'export const one = 1;',
                '/**',
                ' * Second constant.',
                ' */',
                'export const two = 2;',
                '',
            ].join('\n'),
            'src/index.ts': [
                'import {',
                '    one,',
                "} from './helper';",
                'import {',
                '    two,',
                "} from './helper';",
                '',
                '/**',
                ' * Sum constants.',
                ' *',
                ' * @returns Sum.',
                ' */',
                'export function total(): number {',
                '    return one + two;',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('import-x/no-duplicates');
    });

    it('fails on unsorted imports', async () => {
        const cwd = createFixture({
            'src/helper.ts': 'export const value = 1;\n',
            'src/index.ts': [
                'import {',
                '    value,',
                "} from './helper';",
                "import * as path from 'node:path';",
                '',
                '/**',
                ' * Format path with value.',
                ' *',
                ' * @returns Formatted string.',
                ' */',
                'export function format(): string {',
                '    return path.join(String(value));',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('import-x/order');
    });

    it('fails on floating promises', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                'async function work(): Promise<void> {',
                '    await Promise.resolve();',
                '}',
                '',
                '/**',
                ' * Trigger background work without awaiting.',
                ' */',
                'export function trigger(): void {',
                '    work();',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('@typescript-eslint/no-floating-promises');
    });

    it('fails on untyped exported module boundary', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                '/**',
                ' * Double a number without an explicit return type.',
                ' *',
                ' * @param n - Input number.',
                ' * @returns Doubled value.',
                ' */',
                'export function double(n: number) {',
                '    return n * 2;',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('@typescript-eslint/explicit-module-boundary-types');
    });

    it('fails on unused variables while allowing underscore-prefixed names', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                '/**',
                ' * Accept an intentionally unused parameter.',
                ' *',
                ' * @param _ignored - Ignored argument.',
                ' * @returns Constant value.',
                ' */',
                'export function allowed(_ignored: number): number {',
                '    const _temp = 1;',
                '    return 2;',
                '}',
                '',
            ].join('\n'),
        });

        const passResult = await runCaptured(makeConfig(), cwd, true);
        expect(passResult.code).toBe(0);

        fs.writeFileSync(
            path.join(cwd, 'src', 'index.ts'),
            [
                '/**',
                ' * Contain an unused local variable.',
                ' *',
                ' * @returns Constant value.',
                ' */',
                'export function broken(): number {',
                '    const unused = 1;',
                '    return 2;',
                '}',
                '',
            ].join('\n'),
            'utf8',
        );
        const failResult = await runCaptured(makeConfig(), cwd, true);

        expect(failResult.code).toBe(1);
        expect(failResult.stdout).toContain('@typescript-eslint/no-unused-vars');
    });

    it('fails when nesting exceeds max-depth 4', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                '/**',
                ' * Exceed maximum block nesting depth.',
                ' *',
                ' * @param x - Input flag.',
                ' * @returns Result number.',
                ' */',
                'export function deep(x: boolean): number {',
                '    if (x) {',
                '        if (x) {',
                '            if (x) {',
                '                if (x) {',
                '                    if (x) {',
                '                        return 1;',
                '                    }',
                '                }',
                '            }',
                '        }',
                '    }',
                '    return 0;',
                '}',
                '',
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('max-depth');
    });

    it('forbids TODO comments in src/ but allows them in *.test.ts', async () => {
        const cwd = createFixture(
            {
                'src/index.ts': CLEAN_NODE_SOURCE,
                'test/index.test.ts': [
                    '// TODO: add edge case coverage',
                    "describe('add', () => {",
                    "    it('adds numbers', () => {",
                    '        expect(1 + 1).toBe(2);',
                    '    });',
                    '});',
                    '',
                ].join('\n'),
                'types/jest.d.ts': JEST_SHIM_DTS,
            },
            {
                ...DEFAULT_TSCONFIG,
                include: [
                    'src/**/*.ts',
                    'test/**/*.ts',
                    'types/**/*.d.ts',
                ],
            },
        );
        const cfg = makeConfig({
            testPaths: [
                'test',
            ],
        });

        const testAllowed = await runCaptured(cfg, cwd, true);
        expect(testAllowed.code).toBe(0);

        fs.writeFileSync(
            path.join(cwd, 'src', 'index.ts'),
            `// TODO: clean up\n${CLEAN_NODE_SOURCE}`,
            'utf8',
        );
        const srcBlocked = await runCaptured(cfg, cwd, true);

        expect(srcBlocked.code).toBe(1);
        expect(srcBlocked.stdout).toContain('no-warning-comments');
    });

    it('fails with exit code 1 on warning-only ESLint diagnostics', async () => {
        const cwd = createFixture(
            {
                'src/index.ts': CLEAN_NODE_SOURCE,
                'test/skipped.test.ts': [
                    "describe('skipped', () => {",
                    "    it.skip('is disabled', () => {",
                    '        expect(1).toBe(1);',
                    '    });',
                    '});',
                    '',
                ].join('\n'),
                'types/jest.d.ts': JEST_SHIM_DTS,
            },
            {
                ...DEFAULT_TSCONFIG,
                include: [
                    'src/**/*.ts',
                    'test/**/*.ts',
                    'types/**/*.d.ts',
                ],
            },
        );

        const result = await runCaptured(
            makeConfig({
                testPaths: [
                    'test',
                ],
            }),
            cwd,
            true,
        );

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('jest/no-disabled-tests');
    });

    it('fails on unused eslint-disable directives', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                '// eslint-disable-next-line no-debugger',
                CLEAN_NODE_SOURCE,
            ].join('\n'),
        });

        const result = await runCaptured(makeConfig(), cwd, true);

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('Unused eslint-disable directive');
    });

    it('fails with tsc diagnostics when TypeScript type-checking errors exist and skips tsc on ESLint failure', async () => {
        const cwd = createFixture({
            'src/index.ts': [
                '/**',
                ' * Return a string where a number is declared.',
                ' *',
                ' * @returns Numeric value.',
                ' */',
                'export function mismatch(): number {',
                "    return 'oops';",
                '}',
                '',
            ].join('\n'),
        });

        const tscResult = await runCaptured(makeConfig(), cwd, true);

        expect(tscResult.code).toBe(1);
        expect(tscResult.stdout).toBe('');
        expect(tscResult.stderr).toContain('TS2322');

        fs.writeFileSync(
            path.join(cwd, 'src', 'index.ts'),
            [
                '/**',
                ' * Trigger both ESLint and tsc errors.',
                ' *',
                ' * @returns Numeric value.',
                ' */',
                'export function both(): number {',
                '    debugger;',
                "    return 'oops';",
                '}',
                '',
            ].join('\n'),
            'utf8',
        );
        const shortCircuit = await runCaptured(makeConfig(), cwd, true);

        expect(shortCircuit.code).toBe(1);
        expect(shortCircuit.stdout).toContain('no-debugger');
        expect(shortCircuit.stderr).toBe('');
    });
});

describe('runLint React preset', () => {
    it('passes on a clean functional component with useState and adjacent React family imports', async () => {
        const cwd = createFixture(
            {
                'types/react.d.ts': REACT_SHIM_DTS,
                'src/Counter.tsx': [
                    'import React, {',
                    '    type ReactElement,',
                    '    useState,',
                    "} from 'react';",
                    'import {',
                    '    createPortal,',
                    "} from 'react-dom';",
                    'import {',
                    '    createRoot,',
                    "} from 'react-dom/client';",
                    '',
                    'import {',
                    '    formatLabel,',
                    "} from 'other-pkg';",
                    '',
                    '/**',
                    ' * Render a simple counter button.',
                    ' *',
                    ' * @returns Counter element.',
                    ' */',
                    'export function Counter(): ReactElement {',
                    '    const [',
                    '        count,',
                    '        setCount,',
                    '    ] = useState(0);',
                    '    return (',
                    '        <button onClick={() => setCount(count + 1)}>',
                    '            {formatLabel(String(count))}',
                    '        </button>',
                    '    );',
                    '}',
                    '',
                    '/**',
                    ' * Mount the counter component.',
                    ' *',
                    ' * @param container - Host DOM node.',
                    ' */',
                    'export function mount(container: unknown): void {',
                    '    createRoot(container).render(createPortal(<Counter />, container));',
                    '}',
                    '',
                ].join('\n'),
            },
            REACT_TSCONFIG,
        );

        const result = await runCaptured(
            makeConfig({
                preset: 'react',
            }),
            cwd,
            true,
        );

        expect(result.code).toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
    });

    it('fails on conditional hook calls via react-hooks/rules-of-hooks', async () => {
        const cwd = createFixture(
            {
                'types/react.d.ts': REACT_SHIM_DTS,
                'src/BadHook.tsx': [
                    'import React, {',
                    '    useState,',
                    "} from 'react';",
                    '',
                    '/**',
                    ' * Call a hook inside a conditional branch.',
                    ' *',
                    ' * @param enabled - Whether to track state.',
                    ' * @returns Rendered element.',
                    ' */',
                    'export function BadHook(enabled: boolean): React.ReactElement {',
                    '    if (enabled) {',
                    '        const [count] = useState(0);',
                    '        return <span>{count}</span>;',
                    '    }',
                    '    return <span>off</span>;',
                    '}',
                    '',
                ].join('\n'),
            },
            REACT_TSCONFIG,
        );

        const result = await runCaptured(
            makeConfig({
                preset: 'react',
            }),
            cwd,
            true,
        );

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('react-hooks/rules-of-hooks');
        expect(result.stdout).not.toContain('@eslint-react/rules-of-hooks');
    });

    it('reports missing useEffect dependencies once via react-hooks/exhaustive-deps', async () => {
        const cwd = createFixture(
            {
                'types/react.d.ts': REACT_SHIM_DTS,
                'src/Effect.tsx': [
                    'import React, {',
                    '    type ReactElement,',
                    '    useEffect,',
                    "} from 'react';",
                    '',
                    '/**',
                    ' * Log prop changes with a missing dependency.',
                    ' *',
                    ' * @param props - Component props.',
                    ' * @returns Span element.',
                    ' */',
                    'export function Effect(props: {',
                    '    label: string;',
                    '}): ReactElement {',
                    '    useEffect(() => {',
                    '        console.info(props.label);',
                    '    }, []);',
                    '    return <span>{props.label}</span>;',
                    '}',
                    '',
                ].join('\n'),
            },
            REACT_TSCONFIG,
        );

        const result = await runCaptured(
            makeConfig({
                preset: 'react',
            }),
            cwd,
            true,
        );

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('react-hooks/exhaustive-deps');
        expect(result.stdout).not.toContain('@eslint-react/exhaustive-deps');
    });

    it('fails on class components via @eslint-react/no-class-component', async () => {
        const cwd = createFixture(
            {
                'types/react.d.ts': REACT_SHIM_DTS,
                'src/Legacy.tsx': [
                    "import React from 'react';",
                    '',
                    '/**',
                    ' * Legacy class component.',
                    ' */',
                    'export class Legacy extends React.Component {',
                    '    /**',
                    '     * Render legacy markup.',
                    '     *',
                    '     * @returns Legacy element.',
                    '     */',
                    '    public render(): React.ReactElement {',
                    '        return <div>legacy</div>;',
                    '    }',
                    '}',
                    '',
                ].join('\n'),
            },
            REACT_TSCONFIG,
        );

        const result = await runCaptured(
            makeConfig({
                preset: 'react',
            }),
            cwd,
            true,
        );

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('@eslint-react/no-class-component');
    });

    it('enforces React imports before other external packages', async () => {
        const cwd = createFixture(
            {
                'types/react.d.ts': REACT_SHIM_DTS,
                'src/Order.tsx': [
                    'import {',
                    '    formatLabel,',
                    "} from 'other-pkg';",
                    "import React from 'react';",
                    '',
                    '/**',
                    ' * Render formatted label.',
                    ' *',
                    ' * @returns Span element.',
                    ' */',
                    'export function Order(): React.ReactElement {',
                    "    return <span>{formatLabel('hi')}</span>;",
                    '}',
                    '',
                ].join('\n'),
            },
            REACT_TSCONFIG,
        );

        const result = await runCaptured(
            makeConfig({
                preset: 'react',
            }),
            cwd,
            true,
        );

        expect(result.code).toBe(1);
        expect(result.stdout).toContain('import-x/order');
    });
});

describe('runLint assertFunctions, perFileIgnores, and exclude', () => {
    it('allows configured assertFunctions in tests and rejects when omitted', async () => {
        const cwd = createFixture(
            {
                'src/index.ts': CLEAN_NODE_SOURCE,
                'types/jest.d.ts': JEST_SHIM_DTS,
                'test/stack.test.ts': [
                    'const template = {',
                    '    hasResourceProperties: (_type: string): void => undefined,',
                    '};',
                    '',
                    "describe('stack', () => {",
                    "    it('checks template assertion', () => {",
                    "        template.hasResourceProperties('AWS::S3::Bucket');",
                    '    });',
                    '});',
                    '',
                ].join('\n'),
            },
            {
                ...DEFAULT_TSCONFIG,
                include: [
                    'src/**/*.ts',
                    'test/**/*.ts',
                    'types/**/*.d.ts',
                ],
            },
        );

        const withoutResult = await runCaptured(
            makeConfig({
                testPaths: [
                    'test',
                ],
            }),
            cwd,
            true,
        );
        expect(withoutResult.code).toBe(1);
        expect(withoutResult.stdout).toContain('jest/expect-expect');

        const withResult = await runCaptured(
            makeConfig({
                testPaths: [
                    'test',
                ],
                assertFunctions: [
                    'template.*',
                ],
            }),
            cwd,
            true,
        );
        expect(withResult.code).toBe(0);
    });

    it('applies perFileIgnores only to matching globs and respects exclude', async () => {
        const cwd = createFixture({
            'src/allowed.ts': [
                '/**',
                ' * Use an explicit any where suppressed.',
                ' *',
                ' * @param value - Input payload.',
                ' * @returns Same payload.',
                ' */',
                'export function passthrough(value: unknown): unknown {',
                '    const payload: any = value;',
                '    return payload;',
                '}',
                '',
            ].join('\n'),
            'src/other.ts': CLEAN_NODE_SOURCE,
            'src/generated/skip.ts': 'export function bad() { debugger; }\n',
        });
        const cfg = makeConfig({
            exclude: [
                'src/generated/**',
            ],
            perFileIgnores: {
                'src/allowed.ts': [
                    '@typescript-eslint/no-explicit-any',
                ],
            },
        });

        const passResult = await runCaptured(cfg, cwd, true);
        expect(passResult.code).toBe(0);

        fs.writeFileSync(
            path.join(cwd, 'src', 'other.ts'),
            [
                '/**',
                ' * Use an explicit any outside the ignored glob.',
                ' *',
                ' * @param value - Input payload.',
                ' * @returns Same payload.',
                ' */',
                'export function strictFn(value: unknown): unknown {',
                '    const payload: any = value;',
                '    return payload;',
                '}',
                '',
            ].join('\n'),
            'utf8',
        );
        const failResult = await runCaptured(cfg, cwd, true);
        expect(failResult.code).toBe(1);
        expect(failResult.stdout).toContain('other.ts');
        expect(failResult.stdout).toContain('@typescript-eslint/no-explicit-any');
        expect(failResult.stdout).not.toContain('allowed.ts');
    });
});
