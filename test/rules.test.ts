import * as tsParser from '@typescript-eslint/parser';
import {
    Linter,
} from 'eslint';

import {
    runLint,
} from '../src/lint';
import {
    maxLintPlugin,
} from '../src/rules';
import {
    DEFAULT_TSCONFIG,
    JEST_SHIM_DTS,
    cleanupTempDirs,
    createTsFixture,
    makeConfig,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(20000);

const RULES_TSX_TSCONFIG: Record<string, unknown> = {
    compilerOptions: {
        ...(DEFAULT_TSCONFIG.compilerOptions as Record<string, unknown>),
        jsx: 'react',
    },
    include: [
        'src/**/*.ts',
        'test/**/*.ts',
        'test/**/*.tsx',
        'types/**/*.d.ts',
    ],
};

const ALL_MAX_LINT_RULES = [
    'max-lint/max-comment-ratio',
    'max-lint/max-function-lines',
    'max-lint/max-jsdoc-prose',
    'max-lint/no-documented-absence',
    'max-lint/no-single-use-helper',
    'max-lint/no-constant-alias',
    'max-lint/no-stateless-wrapper-class',
];

function lintRule(ruleId: string, code: string, filePath = 'src/sample.ts'): Linter.LintMessage[] {
    const linter = new Linter();
    const isJsx = filePath.endsWith('.tsx');
    return linter.verify(
        code,
        [
            {
                files: [
                    '**/*.ts',
                    '**/*.tsx',
                ],
                languageOptions: {
                    parser: tsParser,
                    parserOptions: {
                        ecmaVersion: 'latest',
                        sourceType: 'module',
                        ...(isJsx ? {
                            ecmaFeatures: {
                                jsx: true,
                            },
                        } : {}),
                    },
                },
                plugins: {
                    'max-lint': maxLintPlugin,
                },
                rules: {
                    [ruleId]: 'error',
                },
            },
        ],
        filePath,
    );
}

function makeStatements(count: number): string[] {
    return Array.from({
        length: count,
    }, (_, i) => `    total += ${i};`);
}

function makeLongFunction(statementCount: number, prefix = 'export function longFn(): number'): string {
    return [
        `${prefix} {`,
        '    let total = 0;',
        ...makeStatements(statementCount),
        '    return total;',
        '}',
        '',
    ].join('\n');
}

afterEach(cleanupTempDirs);

describe('max-lint/max-comment-ratio', () => {
    it('flags files with at least 20 non-blank lines when pure comments and JSDoc prose exceed 40%', () => {
        const code = [
            ...Array.from({
                length: 9,
            }, (_, i) => `// comment line ${i}`),
            ...Array.from({
                length: 11,
            }, (_, i) => `export const c${i} = ${i};`),
        ].join('\n');

        const messages = lintRule('max-lint/max-comment-ratio', code);

        expect(messages).toHaveLength(1);
        expect(messages[0].ruleId).toBe('max-lint/max-comment-ratio');
        expect(messages[0].message).toContain('9/20, 45%');
    });

    it('exempts files under 20 non-blank lines, at exactly 40%, or using inline/tag/delimiter/star lines', () => {
        const shortFile = [
            ...Array.from({
                length: 19,
            }, (_, i) => `// comment ${i}`),
            '',
            '',
        ].join('\n');
        const boundaryFile = [
            ...Array.from({
                length: 8,
            }, (_, i) => `// comment ${i}`),
            ...Array.from({
                length: 12,
            }, (_, i) => `export const c${i} = ${i}; // trailing`),
        ].join('\n');
        const jsDocTagsFile = [
            '/**',
            ' * Short summary.',
            ' *',
            ' * @example',
            ' * const a = 1;',
            ' *',
            ' * const b = 2;',
            ' *',
            ' * @param a - First value',
            ' *   wrapped continuation.',
            ' * @returns Combined sum.',
            ' */',
            'export function sum(a: number): number {',
            '    /* inline */ return a;',
            '}',
            '//',
            '/*',
            ' * ***',
            ' * block note',
            ' */',
            '/***/',
            'export const ok = 1;',
            'export const two = 2;',
            'export const three = 3;',
        ].join('\n');

        const shebangBoundaryFile = [
            '#!/usr/bin/env node',
            ...Array.from({
                length: 8,
            }, (_, i) => `// note ${i}`),
            ...Array.from({
                length: 11,
            }, (_, i) => `export const c${i} = ${i};`),
        ].join('\n');

        expect(lintRule('max-lint/max-comment-ratio', shortFile)).toHaveLength(0);
        expect(lintRule('max-lint/max-comment-ratio', boundaryFile)).toHaveLength(0);
        expect(lintRule('max-lint/max-comment-ratio', jsDocTagsFile)).toHaveLength(0);
        expect(lintRule('max-lint/max-comment-ratio', shebangBoundaryFile)).toHaveLength(0);
    });

    it('counts non-JSDoc block comments and JSX empty comment lines toward the ratio', () => {
        const blockCode = [
            '/*',
            ...Array.from({
                length: 9,
            }, (_, i) => ` * note ${i}`),
            ' */',
            ...Array.from({
                length: 9,
            }, (_, i) => `export const v${i} = ${i};`),
        ].join('\n');
        const jsxCode = [
            'export function View(): unknown {',
            '    return (',
            '        <div>',
            ...Array.from({
                length: 9,
            }, (_, i) => `            {/* jsx note ${i} */}`),
            '            <span>hi</span>',
            '            <span>two</span>',
            '            <span>three</span>',
            '            <span>four</span>',
            '            <span>five</span>',
            '            <span>six</span>',
            '            <span>seven</span>',
            '        </div>',
            '    );',
            '}',
        ].join('\n');

        const jsxAdjacentCode = [
            'export function View(): unknown {',
            '    return (',
            '        <div>hello',
            ...Array.from({
                length: 9,
            }, (_, i) => `            {/* jsx note ${i} */}{/* second ${i} */}`),
            '            <span>hi</span>',
            '            <span>two</span>',
            '            <span>three</span>',
            '            <span>four</span>',
            '            <span>five</span>',
            '            <span>six</span>',
            '            <span>seven</span>',
            '        </div>',
            '    );',
            '}',
        ].join('\n');

        expect(lintRule('max-lint/max-comment-ratio', blockCode)).toHaveLength(1);
        expect(lintRule('max-lint/max-comment-ratio', jsxCode, 'src/view.tsx')).toHaveLength(1);
        expect(lintRule('max-lint/max-comment-ratio', jsxAdjacentCode, 'src/view.tsx')).toHaveLength(1);
    });
});

describe('max-lint/max-function-lines', () => {
    it('flags functions, methods, and arrows with more than 60 code lines', () => {
        const fnMessages = lintRule('max-lint/max-function-lines', makeLongFunction(60));
        const methodMessages = lintRule('max-lint/max-function-lines', [
            'export class Box {',
            '    public run(): number {',
            '        let total = 0;',
            ...makeStatements(59),
            '        return total;',
            '    }',
            '}',
        ].join('\n'));
        const arrowMessages = lintRule('max-lint/max-function-lines', [
            'export const arrow = (): number => {',
            '    let total = 0;',
            ...makeStatements(59),
            '    return total;',
            '};',
        ].join('\n'));

        expect(fnMessages).toHaveLength(1);
        expect(fnMessages[0].message).toContain('62 code lines');
        expect(methodMessages).toHaveLength(1);
        expect(arrowMessages).toHaveLength(1);
    });

    it('exempts 60-line functions, comments, blanks, JSX comments, and nested scopes', () => {
        const exact60 = makeLongFunction(58);
        const withNested = [
            'export function outer(): number {',
            '    let total = 0;',
            ...makeStatements(39),
            '    function inner(): number {',
            '        let total = 0;',
            ...makeStatements(30).map((line) => `    ${line}`),
            '        return total;',
            '    }',
            '    class Inner {',
            '        public read(): number {',
            '            let total = 0;',
            ...makeStatements(30).map((line) => `        ${line}`),
            '            return total;',
            '        }',
            '    }',
            '    // comment',
            '',
            '    return total + inner() + new Inner().read();',
            '}',
        ].join('\n');
        const jsxWithComments = [
            'export function View(): unknown {',
            '    return (',
            '        <div>hello',
            ...Array.from({
                length: 25,
            }, (_, i) => `            {/* jsx note ${i} */}{/* extra ${i} */}`),
            ...Array.from({
                length: 40,
            }, (_, i) => `            <span>${i}</span>`),
            '        </div>',
            '    );',
            '}',
        ].join('\n');
        const adjacentNested = [
            'export function outer(): number {',
            '    let total = 0;',
            ...makeStatements(58),
            '    function a(): number { return 1; }function b(): number { return 2; }',
            '    return total + a() + b();',
            '}',
        ].join('\n');
        const nestedJsxText = [
            'export function outer(): unknown {',
            '    let total = 0;',
            ...makeStatements(53),
            '    const render = (): unknown => (',
            '        <div>',
            '            hello',
            '            world',
            '        </div>',
            '    );',
            '    return {',
            '        total,',
            '        render,',
            '    };',
            '}',
        ].join('\n');

        expect(lintRule('max-lint/max-function-lines', exact60)).toHaveLength(0);
        expect(lintRule('max-lint/max-function-lines', withNested)).toHaveLength(0);
        expect(lintRule('max-lint/max-function-lines', jsxWithComments, 'src/view.tsx')).toHaveLength(0);
        expect(lintRule('max-lint/max-function-lines', adjacentNested)).toHaveLength(0);
        expect(lintRule('max-lint/max-function-lines', nestedJsxText, 'src/view.tsx')).toHaveLength(0);
    });
});

describe('max-lint/max-jsdoc-prose', () => {
    it('flags JSDoc with more than 4 prose lines and ignores tag continuations, blank @example lines, and delimiters', () => {
        const tooLong = [
            '/**',
            ' * Line one.',
            ' * Line two.',
            ' * Line three.',
            ' * Line four.',
            ' * Line five.',
            ' * @param x - Value.',
            ' */',
            'export function f(x: number): number {',
            '    return x;',
            '}',
        ].join('\n');
        const clean = [
            '/**',
            ' * Line one.',
            ' * Line two.',
            ' * Line three.',
            ' * Line four.',
            ' * @example',
            ' * const first = 1;',
            ' *',
            ' * const second = 2;',
            ' * @param x - First line',
            ' *   wrapped continuation.',
            ' * @returns Same value.',
            ' */',
            'export function f(x: number): number {',
            '    return x;',
            '}',
        ].join('\n');

        const messages = lintRule('max-lint/max-jsdoc-prose', tooLong);
        expect(messages).toHaveLength(1);
        expect(messages[0].messageId).toBe('tooLong');
        expect(lintRule('max-lint/max-jsdoc-prose', clean)).toHaveLength(0);
    });

    it('enforces unexported helper prose limits while respecting re-exports, class expressions, and empty bodies', () => {
        const helperTooVerbose = [
            '/**',
            ' * First line.',
            ' * Second line.',
            ' */',
            'function inc(x: number): number {',
            '    return x + 1;',
            '}',
            'export const out = inc(1);',
        ].join('\n');
        const arrowTooVerbose = [
            '/**',
            ' * First line.',
            ' * Second line.',
            ' */',
            'const dbl = (x: number): number => x * 2;',
            'export const out = dbl(1);',
        ].join('\n');
        const privateMethodTooVerbose = [
            'export class Counter {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    private inc(x: number): number {',
            '        return x + 1;',
            '    }',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    public run(x: number): number {',
            '        return this.inc(x);',
            '    }',
            '}',
        ].join('\n');
        const reexportedAndClassExpr = [
            '/**',
            ' * First line.',
            ' * Second line.',
            ' */',
            'function inc(x: number): number {',
            '    return x + 1;',
            '}',
            '/**',
            ' * First line.',
            ' * Second line.',
            ' */',
            'function def(x: number): number {',
            '    return x + 2;',
            '}',
            'class Named {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    public run(): number { return 1; }',
            '}',
            'export const Expr = class {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    public run(): number { return 1; }',
            '};',
            'const ReexportedExpr = class {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    public run(): number { return 1; }',
            '};',
            'export { inc, Named, ReexportedExpr };',
            'export default def;',
        ].join('\n');
        const overloadsAndDeclare = [
            'class Overloaded {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    private run(x: string): string;',
            '    private run(x: number): number;',
            '    private run(x: string | number): string | number {',
            '        const y = x;',
            '        return y;',
            '    }',
            '}',
            'declare class Ambient {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    public call(): void;',
            '}',
            'export type Ref = Ambient | Overloaded;',
        ].join('\n');
        const separatedHeader = [
            '/**',
            ' * Module line one.',
            ' * Module line two.',
            ' */',
            '',
            'function inc(x: number): number {',
            '    return x + 1;',
            '}',
            'export const out = inc(1);',
        ].join('\n');
        const secondDeclarator = [
            '/**',
            ' * First line.',
            ' * Second line.',
            ' */',
            'const a = 1, b = (x: number): number => x + a;',
            'export const out = b(1);',
        ].join('\n');

        const shadowedExports = [
            'function name(): number { return 1; }',
            'const fn = (): number => 1;',
            'class Cls {',
            '    public run(): number { return 1; }',
            '}',
            'const Expr = class {',
            '    public run(): number { return 1; }',
            '};',
            'export function outer(): number {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    function name(): number { return 2; }',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    const fn = (): number => 3;',
            '    class Cls {',
            '        /**',
            '         * First line.',
            '         * Second line.',
            '         */',
            '        public run(): number { return 4; }',
            '    }',
            '    const Expr = class {',
            '        /**',
            '         * First line.',
            '         * Second line.',
            '         */',
            '        public run(): number { return 5; }',
            '    };',
            '    return name() + fn() + new Cls().run() + new Expr().run();',
            '}',
            'export { name, Cls, Expr, fn };',
        ].join('\n');
        const nestedJsxHelper = [
            '/**',
            ' * Line one.',
            ' * Line two.',
            ' * Line three.',
            ' * Line four.',
            ' */',
            'function wrap(): unknown {',
            '    const render = (): unknown => (',
            '        <div>',
            '            hello',
            '            world',
            '        </div>',
            '    );',
            '    return render();',
            '}',
            'export const out = wrap();',
        ].join('\n');

        const helperEqualLength = [
            '/**',
            ' * Single summary line.',
            ' */',
            'function inc(x: number): number {',
            '    return x + 1;',
            '}',
            'export const out = inc(1);',
        ].join('\n');

        expect(lintRule('max-lint/max-jsdoc-prose', helperTooVerbose)[0].messageId).toBe('longerThanBody');
        expect(lintRule('max-lint/max-jsdoc-prose', helperEqualLength)).toHaveLength(0);
        expect(lintRule('max-lint/max-jsdoc-prose', arrowTooVerbose)[0].messageId).toBe('longerThanBody');
        const methodMessages = lintRule('max-lint/max-jsdoc-prose', privateMethodTooVerbose);
        expect(methodMessages).toHaveLength(1);
        expect(methodMessages[0].line).toBe(2);
        expect(lintRule('max-lint/max-jsdoc-prose', reexportedAndClassExpr)).toHaveLength(0);
        expect(lintRule('max-lint/max-jsdoc-prose', overloadsAndDeclare)).toHaveLength(0);
        expect(lintRule('max-lint/max-jsdoc-prose', separatedHeader)).toHaveLength(0);
        expect(lintRule('max-lint/max-jsdoc-prose', secondDeclarator)).toHaveLength(0);
        expect(lintRule('max-lint/max-jsdoc-prose', shadowedExports)).toHaveLength(4);
        expect(lintRule('max-lint/max-jsdoc-prose', nestedJsxHelper, 'src/view.tsx')[0].messageId).toBe('longerThanBody');
    });

    it('checks default exports, class arrow fields, and object literal methods/properties', () => {
        const defaultTooLong = [
            '/**',
            ' * One.',
            ' * Two.',
            ' * Three.',
            ' * Four.',
            ' * Five.',
            ' */',
            'export default (): number => 1;',
        ].join('\n');
        const defaultClean = [
            '/**',
            ' * One.',
            ' * Two.',
            ' */',
            'export default (): number => 1;',
        ].join('\n');
        const fieldBadAndGood = [
            'export class Box {',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    private fail = (): number => 1;',
            '    /**',
            '     * First line.',
            '     * Second line.',
            '     */',
            '    public ok = (): number => 1;',
            '}',
        ].join('\n');
        const objectTooLong = [
            'export const api = {',
            '    /**',
            '     * One.',
            '     * Two.',
            '     * Three.',
            '     * Four.',
            '     * Five.',
            '     */',
            '    run(): number { return 1; },',
            '    /**',
            '     * One.',
            '     * Two.',
            '     */',
            '    ok: (): number => 2,',
            '};',
        ].join('\n');

        expect(lintRule('max-lint/max-jsdoc-prose', defaultTooLong)).toHaveLength(1);
        expect(lintRule('max-lint/max-jsdoc-prose', defaultClean)).toHaveLength(0);
        const fieldMessages = lintRule('max-lint/max-jsdoc-prose', fieldBadAndGood);
        expect(fieldMessages).toHaveLength(1);
        expect(fieldMessages[0].line).toBe(2);
        const objectMessages = lintRule('max-lint/max-jsdoc-prose', objectTooLong);
        expect(objectMessages).toHaveLength(1);
        expect(objectMessages[0].line).toBe(2);
    });
});

describe('max-lint/no-documented-absence', () => {
    it('flags @throws absence tags, Does not throw, and Panics/Throws/Raises none', () => {
        const cases = [
            '/**\n * @throws none\n */\nexport const a = 1;',
            '/**\n * @throws nothing.\n */\nexport const a = 1;',
            '/**\n * @throws - never\n */\nexport const a = 1;',
            '/**\n * @throws {never}\n */\nexport const a = 1;',
            '/**\n * @throws {nothing}\n */\nexport const a = 1;',
            '/**\n * @throws {n/a}\n */\nexport const a = 1;',
            '/**\n * @throws Does not throw.\n */\nexport const a = 1;',
            '// Panics: never\nexport const a = 1;',
            '/*\n * Raises: nothing\n */\nexport const a = 1;',
        ];

        for (const code of cases) {
            expect(lintRule('max-lint/no-documented-absence', code)).toHaveLength(1);
        }
    });

    it('exempts legitimate @throws prose, string literals, and stays linear on repeated braces', () => {
        const clean = [
            '/**',
            ' * @throws {TypeError} None of the arguments were strings.',
            ' * @throws {Error} Never returns when called after close.',
            ' * @throws {Error} - When the key is never found.',
            ' */',
            "export const sample = '@throws none';",
            '// Throws: TypeError when input is missing',
        ].join('\n');
        const adversarial = `// ${'@throws {'.repeat(10000)}\nexport const ok = 1;\n`;

        expect(lintRule('max-lint/no-documented-absence', clean)).toHaveLength(0);
        const start = performance.now();
        expect(lintRule('max-lint/no-documented-absence', adversarial)).toHaveLength(0);
        expect(performance.now() - start).toBeLessThan(1000);
    });
});

describe('max-lint/no-single-use-helper', () => {
    it('flags unexported top-level one-statement helpers referenced at most once, including type-only exports', () => {
        const code = [
            'function once(x: number): number {',
            '    return x + 1;',
            '}',
            'const unused = (x: number): number => x * 2;',
            'function typeOnly(x: number): number {',
            '    return x;',
            '}',
            'function inlineTypeOnly(x: number): number {',
            '    return x;',
            '}',
            'function fromOther(x: number): number {',
            '    return x;',
            '}',
            'export const result = once(1);',
            'export type { typeOnly };',
            'export { type inlineTypeOnly, result as value };',
            "export { fromOther } from './other';",
        ].join('\n');

        const messages = lintRule('max-lint/no-single-use-helper', code);

        expect(messages).toHaveLength(5);
        expect(messages.map((msg) => msg.message).join('\n')).toContain('once');
        expect(messages.map((msg) => msg.message).join('\n')).toContain('unused');
        expect(messages.map((msg) => msg.message).join('\n')).toContain('typeOnly');
        expect(messages.map((msg) => msg.message).join('\n')).toContain('inlineTypeOnly');
        expect(messages.map((msg) => msg.message).join('\n')).toContain('fromOther');
    });

    it('exempts reused, exported, re-exported, default/TSExportAssignment, multi-statement, empty, and recursive helpers', () => {
        const code = [
            'function twice(x: number): number {',
            '    return x + 1;',
            '}',
            'function twoStatements(x: number): number {',
            '    const y = x + 1;',
            '    return y;',
            '}',
            'function empty(): void {}',
            'function fact(n: number): number {',
            '    return n <= 1 ? 1 : n * fact(n - 1);',
            '}',
            'const namedFact = function self(n: number): number {',
            '    return n <= 1 ? 1 : n * self(n - 1);',
            '};',
            'function reexported(x: number): number {',
            '    return x;',
            '}',
            'function def(x: number): number {',
            '    return x;',
            '}',
            'export function exported(x: number): number {',
            '    return twice(x) + twice(x) + twoStatements(x) + fact(x) + namedFact(x);',
            '}',
            'export { reexported };',
            'export default def;',
            'export const callEmpty = (): void => empty();',
        ].join('\n');
        const cjsExport = [
            'function main(x: number): number {',
            '    return x + 1;',
            '}',
            'export = main;',
        ].join('\n');

        expect(lintRule('max-lint/no-single-use-helper', code)).toHaveLength(0);
        expect(lintRule('max-lint/no-single-use-helper', cjsExport)).toHaveLength(0);
    });
});

describe('max-lint/no-constant-alias', () => {
    it('flags unexported top-level bare UPPER_SNAKE identifier aliases', () => {
        const code = [
            'const BASE_TIMEOUT = 10;',
            'const DEFAULT_TIMEOUT = BASE_TIMEOUT;',
            'const SECOND_ALIAS = BASE_TIMEOUT, THIRD_ALIAS = DEFAULT_TIMEOUT;',
            'export const out = SECOND_ALIAS + THIRD_ALIAS;',
        ].join('\n');

        const messages = lintRule('max-lint/no-constant-alias', code);

        expect(messages).toHaveLength(3);
        expect(messages[0].message).toContain('DEFAULT_TIMEOUT');
        expect(messages[1].message).toContain('SECOND_ALIAS');
        expect(messages[2].message).toContain('THIRD_ALIAS');
    });

    it('exempts exported, re-exported, TSExportAssignment, non-UPPER_SNAKE, non-identifier, and local constants', () => {
        const code = [
            'const BASE_TIMEOUT = 10;',
            'export const EXPORTED_ALIAS = BASE_TIMEOUT;',
            'const REEXPORTED_ALIAS = BASE_TIMEOUT;',
            'const lowerAlias = BASE_TIMEOUT;',
            'const DERIVED_TIMEOUT = BASE_TIMEOUT + 1;',
            'export function scoped(): number {',
            '    const LOCAL_ALIAS = BASE_TIMEOUT;',
            '    return LOCAL_ALIAS + lowerAlias + DERIVED_TIMEOUT;',
            '}',
            'export { REEXPORTED_ALIAS };',
        ].join('\n');
        const cjsAlias = [
            'const BASE_TIMEOUT = 10;',
            'const EXPORTED_ALIAS = BASE_TIMEOUT;',
            'export = EXPORTED_ALIAS;',
        ].join('\n');

        expect(lintRule('max-lint/no-constant-alias', code)).toHaveLength(0);
        expect(lintRule('max-lint/no-constant-alias', cjsAlias)).toHaveLength(0);
    });
});

describe('max-lint/no-stateless-wrapper-class', () => {
    it('flags *Manager, *Helper, *Handler, and *Service classes with 1-2 real methods and no state', () => {
        const code = [
            'export class UserManager {',
            '    public one(): number { return 1; }',
            '}',
            'export class PathHelper {',
            '    public one(x: string): string;',
            '    public one(x: number): number;',
            '    public one(x: string | number): string | number { return x; }',
            '    public two(): number { return 2; }',
            '}',
            'export class EventHandler {',
            '    public handle(): number { return 1; }',
            '}',
            'export const ApiService = class {',
            '    public fetch(): number { return 1; }',
            '};',
        ].join('\n');

        const messages = lintRule('max-lint/no-stateless-wrapper-class', code);

        expect(messages).toHaveLength(4);
    });

    it('exempts classes with constructor, fields, superclass, declare class, 0 or 3+ methods, or other names', () => {
        const code = [
            'class Base {}',
            'export class SubService extends Base {',
            '    public run(): number { return 1; }',
            '}',
            'export class CtorManager {',
            '    public constructor() { void 0; }',
            '    public run(): number { return 1; }',
            '}',
            'export class FieldHelper {',
            '    private readonly offset = 1;',
            '    public run(): number { return this.offset; }',
            '}',
            'export class StaticFieldHandler {',
            '    public static readonly version = 1;',
            '    public run(): number { return StaticFieldHandler.version; }',
            '}',
            'export declare class AmbientService {',
            '    public run(): void;',
            '}',
            'export class EmptyService {}',
            'export class BigService {',
            '    public a(): number { return 1; }',
            '    public b(): number { return 2; }',
            '    public c(): number { return 3; }',
            '}',
            'export class Calculator {',
            '    public run(): number { return 1; }',
            '}',
        ].join('\n');

        expect(lintRule('max-lint/no-stateless-wrapper-class', code)).toHaveLength(0);
    });
});

describe('runLint integration for new built-in rules, test relaxation, and perFileIgnores', () => {
    it('enforces no-empty, eqeqeq, consistent-type-imports, and member-ordering', async () => {
        const cwd = createTsFixture({
            'src/types.ts': [
                '/**',
                ' * Sample record.',
                ' */',
                'export interface Item {',
                '    id: number;',
                '}',
                '',
            ].join('\n'),
            'src/bad.ts': [
                'import {',
                '    Item,',
                "} from './types';",
                '',
                '/**',
                ' * Class violating member ordering.',
                ' */',
                'export class Box {',
                '    private value: number;',
                '    public constructor(value: number) {',
                '        this.value = value;',
                '    }',
                '    private secret(): number {',
                '        return this.value;',
                '    }',
                '    /**',
                '     * Return stored value.',
                '     *',
                '     * @param other - Item to compare.',
                '     * @returns Numeric result.',
                '     */',
                '    public read(other: Item): number {',
                '        try {',
                '            if (this.value == other.id) {',
                '                return this.secret();',
                '            }',
                '        } catch {}',
                '        return 0;',
                '    }',
                '}',
                '',
            ].join('\n'),
        }, RULES_TSX_TSCONFIG, 'max-lint-rules-');

        const {
            result: code,
            stdout,
        } = await withCapturedStdio(() => runLint(makeConfig(), cwd, true));

        expect(code).toBe(1);
        expect(stdout).toContain('no-empty');
        expect(stdout).toContain('eqeqeq');
        expect(stdout).toContain('@typescript-eslint/consistent-type-imports');
        expect(stdout).toContain('@typescript-eslint/member-ordering');
    });

    it('passes clean code using non-empty catch, strict equality, inline type imports, and ordered members', async () => {
        const cwd = createTsFixture({
            'src/types.ts': [
                '/**',
                ' * Sample record.',
                ' */',
                'export interface Item {',
                '    id: number;',
                '}',
                '',
            ].join('\n'),
            'src/good.ts': [
                'import {',
                '    type Item,',
                "} from './types';",
                '',
                '/**',
                ' * Class following member ordering.',
                ' */',
                'export class Box {',
                '    private value: number;',
                '    public constructor(value: number) {',
                '        this.value = value;',
                '    }',
                '    /**',
                '     * Return stored value.',
                '     *',
                '     * @param other - Item to compare.',
                '     * @returns Numeric result.',
                '     */',
                '    public read(other: Item): number {',
                '        try {',
                '            if (this.value === other.id) {',
                '                return this.secret();',
                '            }',
                '        } catch {',
                '            return -1;',
                '        }',
                '        return 0;',
                '    }',
                '    protected inspect(): number {',
                '        return this.value;',
                '    }',
                '    private secret(): number {',
                '        return this.inspect();',
                '    }',
                '}',
                '',
            ].join('\n'),
        }, RULES_TSX_TSCONFIG, 'max-lint-rules-');

        const {
            result: code,
            stdout,
        } = await withCapturedStdio(() => runLint(makeConfig(), cwd, true));

        expect(stdout).toBe('');
        expect(code).toBe(0);
    });

    it('disables max-lint/max-function-lines in *.test.ts and *.test.tsx', async () => {
        const cwd = createTsFixture({
            'types/jest.d.ts': JEST_SHIM_DTS,
            'src/index.ts': 'export const ok = 1;\n',
            'test/long.test.ts': [
                "describe('long', () => {",
                "    it('allows long test functions', () => {",
                '        let total = 0;',
                ...makeStatements(65).map((line) => `    ${line}`),
                '        expect(total).toBe(2080);',
                '    });',
                '});',
                '',
            ].join('\n'),
            'test/long-tsx.test.tsx': [
                "describe('long tsx', () => {",
                "    it('allows long test functions', () => {",
                '        let total = 0;',
                ...makeStatements(65).map((line) => `    ${line}`),
                '        expect(total).toBe(2080);',
                '    });',
                '});',
                '',
            ].join('\n'),
        }, RULES_TSX_TSCONFIG, 'max-lint-rules-');

        const {
            result: code,
            stdout,
        } = await withCapturedStdio(() => runLint(makeConfig(), cwd, true));

        expect(stdout).toBe('');
        expect(code).toBe(0);
    });

    it('allows perFileIgnores to disable every max-lint rule', async () => {
        const cwd = createTsFixture({
            'src/ignored.ts': [
                '// @throws none',
                'const BASE_VAL = 1;',
                'const ALIAS_VAL = BASE_VAL;',
                'function helper(x: number): number {',
                '    return x + ALIAS_VAL;',
                '}',
                '/**',
                ' * Wrapper service.',
                ' */',
                'export class BadService {',
                '    /**',
                '     * Line one.',
                '     * Line two.',
                '     * Line three.',
                '     * Line four.',
                '     * Line five.',
                '     *',
                '     * @returns Numeric value.',
                '     */',
                '    public run(): number {',
                '        let total = 0;',
                ...makeStatements(59).map((line) => `    ${line}`),
                '        return helper(total);',
                '    }',
                '}',
                '',
            ].join('\n'),
            'src/commenty.ts': [
                ...Array.from({
                    length: 9,
                }, (_, i) => `// comment ${i}`),
                ...Array.from({
                    length: 11,
                }, (_, i) => `export const c${i} = ${i};`),
                '',
            ].join('\n'),
        }, RULES_TSX_TSCONFIG, 'max-lint-rules-');

        const withoutIgnore = await withCapturedStdio(() => runLint(makeConfig(), cwd, true));
        expect(withoutIgnore.result).toBe(1);
        for (const ruleId of ALL_MAX_LINT_RULES) {
            expect(withoutIgnore.stdout).toContain(ruleId);
        }

        const withIgnore = await withCapturedStdio(() => runLint(
            makeConfig({
                perFileIgnores: {
                    'src/ignored.ts': ALL_MAX_LINT_RULES,
                    'src/commenty.ts': ALL_MAX_LINT_RULES,
                },
            }),
            cwd,
            true,
        ));

        expect(withIgnore.result).toBe(0);
        expect(withIgnore.stdout).toBe('');
    });
});
