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
    cleanupTempDirs,
    createTempProject,
    makeConfig,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(20000);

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
        jsx: 'react',
        noEmit: true,
    },
    include: [
        'src/**/*.ts',
        'test/**/*.ts',
        'test/**/*.tsx',
        'types/**/*.d.ts',
    ],
};

const JEST_SHIM_DTS = [
    'declare function describe(name: string, fn: () => void): void;',
    'declare function it(name: string, fn: () => void): void;',
    'declare function expect(value: unknown): { toBe(expected: unknown): void };',
    '',
].join('\n');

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
                    ecmaVersion: 'latest',
                    sourceType: 'module',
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

function createFixture(files: Record<string, string>): string {
    return createTempProject(
        undefined,
        {
            'tsconfig.json': JSON.stringify(DEFAULT_TSCONFIG, null, 2),
            ...files,
        },
        'max-lint-rules-',
    );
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

    it('exempts files under 20 non-blank lines, at exactly 40%, or using inline/tag/delimiter lines', () => {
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
            ' * @param a - First value',
            ' *   wrapped continuation.',
            ' * @param b - Second value.',
            ' * @param c - Third value.',
            ' * @param d - Fourth value.',
            ' * @param e - Fifth value.',
            ' * @returns Combined sum.',
            ' */',
            'export function sum(a: number, b: number, c: number, d: number, e: number): number {',
            '    /* inline */ return a + b + c + d + e;',
            '}',
            '//',
            '/*',
            ' * block note',
            ' */',
            'export const ok = 1;',
            'export const two = 2;',
            'export const three = 3;',
        ].join('\n');

        expect(lintRule('max-lint/max-comment-ratio', shortFile)).toHaveLength(0);
        expect(lintRule('max-lint/max-comment-ratio', boundaryFile)).toHaveLength(0);
        expect(lintRule('max-lint/max-comment-ratio', jsDocTagsFile)).toHaveLength(0);
    });

    it('counts non-JSDoc block comment lines toward the ratio', () => {
        const code = [
            '/*',
            ...Array.from({
                length: 9,
            }, (_, i) => ` * note ${i}`),
            ' */',
            ...Array.from({
                length: 9,
            }, (_, i) => `export const v${i} = ${i};`),
        ].join('\n');

        const messages = lintRule('max-lint/max-comment-ratio', code);

        expect(messages).toHaveLength(1);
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

    it('exempts 60-line functions, comments, blanks, and nested functions or classes', () => {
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

        expect(lintRule('max-lint/max-function-lines', exact60)).toHaveLength(0);
        expect(lintRule('max-lint/max-function-lines', withNested)).toHaveLength(0);
    });
});

describe('max-lint/max-jsdoc-prose', () => {
    it('flags JSDoc with more than 4 prose lines and ignores tag continuations and delimiters', () => {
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

    it('flags unexported helpers whose JSDoc prose exceeds body lines while exempting exported or separated docs', () => {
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

        const helperMessages = lintRule('max-lint/max-jsdoc-prose', helperTooVerbose);
        const arrowMessages = lintRule('max-lint/max-jsdoc-prose', arrowTooVerbose);
        const methodMessages = lintRule('max-lint/max-jsdoc-prose', privateMethodTooVerbose);

        expect(helperMessages).toHaveLength(1);
        expect(helperMessages[0].messageId).toBe('longerThanBody');
        expect(arrowMessages).toHaveLength(1);
        expect(arrowMessages[0].messageId).toBe('longerThanBody');
        expect(methodMessages).toHaveLength(1);
        expect(methodMessages[0].line).toBe(2);
        expect(lintRule('max-lint/max-jsdoc-prose', separatedHeader)).toHaveLength(0);
        expect(lintRule('max-lint/max-jsdoc-prose', secondDeclarator)).toHaveLength(0);
    });
});

describe('max-lint/no-documented-absence', () => {
    it('flags @throws none/nothing/never, Does not throw, and Panics/Throws/Raises none', () => {
        const cases = [
            '/**\n * @throws none\n */\nexport const a = 1;',
            '/**\n * @throws nothing.\n */\nexport const a = 1;',
            '/**\n * @throws - never\n */\nexport const a = 1;',
            '/**\n * @throws {never}\n */\nexport const a = 1;',
            '/**\n * @throws Does not throw.\n */\nexport const a = 1;',
            '// Panics: never\nexport const a = 1;',
            '/*\n * Raises: nothing\n */\nexport const a = 1;',
        ];

        for (const code of cases) {
            expect(lintRule('max-lint/no-documented-absence', code)).toHaveLength(1);
        }
    });

    it('exempts real @throws descriptions and string literals', () => {
        const clean = [
            '/**',
            ' * @throws {Error} - When the key is never found.',
            ' */',
            "export const sample = '@throws none';",
            '// Throws: TypeError when input is missing',
        ].join('\n');

        expect(lintRule('max-lint/no-documented-absence', clean)).toHaveLength(0);
    });
});

describe('max-lint/no-single-use-helper', () => {
    it('flags unexported top-level one-statement functions and const arrows referenced at most once', () => {
        const code = [
            'function once(x: number): number {',
            '    return x + 1;',
            '}',
            'const unused = (x: number): number => x * 2;',
            'export const result = once(1);',
        ].join('\n');

        const messages = lintRule('max-lint/no-single-use-helper', code);

        expect(messages).toHaveLength(2);
        expect(messages[0].message).toContain('once');
        expect(messages[1].message).toContain('unused');
    });

    it('exempts reused, exported, re-exported, default-exported, multi-statement, empty, and recursive helpers', () => {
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
            'function reexported(x: number): number {',
            '    return x;',
            '}',
            'function def(x: number): number {',
            '    return x;',
            '}',
            'export function exported(x: number): number {',
            '    return twice(x) + twice(x) + twoStatements(x) + fact(x);',
            '}',
            'export { reexported };',
            'export default def;',
            'export const callEmpty = (): void => empty();',
        ].join('\n');

        expect(lintRule('max-lint/no-single-use-helper', code)).toHaveLength(0);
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

    it('exempts exported, re-exported, non-UPPER_SNAKE, non-identifier, and local constants', () => {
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

        expect(lintRule('max-lint/no-constant-alias', code)).toHaveLength(0);
    });
});

describe('max-lint/no-stateless-wrapper-class', () => {
    it('flags *Manager, *Helper, *Handler, and *Service classes with 1-2 methods and no state', () => {
        const code = [
            'export class UserManager {',
            '    public one(): number { return 1; }',
            '}',
            'export class PathHelper {',
            '    public one(): number { return 1; }',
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

    it('exempts classes with constructor, fields, superclass, 0 or 3+ methods, or other names', () => {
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
        const cwd = createFixture({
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
        });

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

    it('disables max-lint/max-function-lines in *.test.ts and *.test.tsx', async () => {
        const cwd = createFixture({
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
        });

        const {
            result: code,
            stdout,
        } = await withCapturedStdio(() => runLint(makeConfig(), cwd, true));

        expect(stdout).toBe('');
        expect(code).toBe(0);
    });

    it('allows perFileIgnores to disable every max-lint rule', async () => {
        const cwd = createFixture({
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
        });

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
