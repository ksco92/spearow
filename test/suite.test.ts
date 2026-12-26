import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    ConfigError,
} from '../src/config';
import {
    runLint,
} from '../src/lint';
import {
    runSuiteChecks,
} from '../src/suite';
import {
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    makeConfig,
    withCapturedStdio,
} from './helpers';

jest.setTimeout(20000);

function createFixture(files: Record<string, string>): string {
    return createTempProject(undefined, files, 'max-lint-suite-');
}

afterEach(cleanupTempDirs);

describe('MXL024 vacuous assertions', () => {
    it.each([
        'expect(true).toBe(true);',
        'expect(false).toBe(false);',
        'expect(x).toBe(x);',
        'expect(x).toEqual(x);',
        'expect(a.b.c).toStrictEqual(a.b.c);',
        'expect(a?.b).toBe(a?.b);',
        'expect(this.count).toBe(this.count);',
        'expect(-1).toBe(-1);',
        'expect(1n).toBe(1n);',
        "expect('ok').toBe('ok');",
        'expect(null).toBe(null);',
        'expect((x) as number).toBe(x);',
    ])('flags %s', (assertion) => {
        const cwd = createFixture({
            'test/a.test.ts': `it('checks', () => { ${assertion} });\n`,
        });

        const violations = runSuiteChecks(makeConfig(), cwd);

        expect(violations).toHaveLength(1);
        expect(violations[0]?.code).toBe('MXL024');
        expect(violations[0]?.file).toBe('test/a.test.ts');
    });

    it.each([
        'expect(true).toBe(false);',
        'expect(x).toBe(y);',
        'expect(a?.b).toBe(a.b);',
        'expect(fn()).toBe(fn());',
        'expect(x).not.toBe(x);',
        'expect(a + 1).toBe(a + 1);',
        'expect(a[0]).toBe(a[0]);',
        'expect(-x).toBe(-x);',
        'expect(...items).toBe(items);',
    ])('allows %s', (assertion) => {
        const cwd = createFixture({
            'test/a.test.ts': `it('checks', () => { ${assertion} });\n`,
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });
});

describe('MXL026 duplicate test names', () => {
    it('flags duplicate fully-qualified names within one file and across files', () => {
        const cwd = createFixture({
            'test/a.test.ts': [
                "describe('math', () => {",
                "    it('adds', () => { expect(1 + 1).toBe(2); });",
                "    it.skip('adds', () => { expect(2 + 2).toBe(4); });",
                '});',
            ].join('\n'),
            'test/b.test.ts': [
                "describe.only('math', () => {",
                "    test.concurrent('adds', () => { expect(3 + 3).toBe(6); });",
                '});',
            ].join('\n'),
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL026');

        expect(violations).toHaveLength(2);
        expect(violations[0]).toMatchObject({
            file: 'test/a.test.ts',
            line: 3,
            code: 'MXL026',
        });
        expect(violations[1]).toMatchObject({
            file: 'test/b.test.ts',
            line: 2,
            code: 'MXL026',
        });
    });

    it.each([
        'it.failing',
        'it.only.failing',
        'it.skip.failing',
        'it.concurrent.failing',
        'it.concurrent.only.failing',
        'it.concurrent.skip.failing',
        'test.failing',
        'test.only.failing',
        'test.skip.failing',
        'test.concurrent.failing',
        'test.concurrent.only.failing',
        'test.concurrent.skip.failing',
        'it.concurrent.only',
        'it.concurrent.skip',
        'test.concurrent.only',
        'test.concurrent.skip',
    ])('flags duplicate names declared with %s', (variant) => {
        const cwd = createFixture({
            'test/a.test.ts': [
                "it('dup', () => { expect(1 + 1).toBe(2); });",
                `${variant}('dup', () => { expect(2 + 2).toBe(4); });`,
            ].join('\n'),
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL026');

        expect(violations).toHaveLength(1);
        expect(violations[0]?.line).toBe(2);
    });

    it('allows identical leaf titles under different describe stacks', () => {
        const cwd = createFixture({
            'test/a.test.ts': [
                "describe('add', () => { it('works', () => { expect(1 + 1).toBe(2); }); });",
                "describe('sub', () => { it('works', () => { expect(2 - 1).toBe(1); }); });",
            ].join('\n'),
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });
});

describe('MXL027 duplicate test helpers', () => {
    const fiveStmtA = [
        'function buildUser(name: string) {',
        '    const a = 1;',
        '    const b = 2;',
        "    const c = 'x';",
        '    const d = a + b;',
        '    return `${name}-${c}-${d}-${/ok/.test(c)}`;',
        '}',
    ].join('\n');

    const fiveStmtB = [
        'const makeOrder = (sku: string) => {',
        '    const p = 10;',
        '    const q = 20;',
        "    const r = 'y';",
        '    const s = p + q;',
        '    return `${sku}-${r}-${s}-${/done/.test(r)}`;',
        '};',
    ].join('\n');

    it('flags >= 5 statement normalized helpers duplicated across two files', () => {
        const cwd = createFixture({
            'test/a.test.ts': `${fiveStmtA}\nit('a', () => { expect(buildUser('u')).toBe('u-x-3-false'); });\n`,
            'test/b.test.ts': `${fiveStmtB}\nit('b', () => { expect(makeOrder('o')).toBe('o-y-30-false'); });\n`,
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL027');

        expect(violations).toHaveLength(1);
        expect(violations[0]).toMatchObject({
            file: 'test/b.test.ts',
            line: 1,
            code: 'MXL027',
        });
        expect(violations[0]?.message).toContain('buildUser');
        expect(violations[0]?.message).toContain('test/a.test.ts:1');
    });

    it('flags helpers with < 5 statements but >= 10 non-blank body lines across files', () => {
        const longObj = (name: string): string => [
            `function ${name}() {`,
            '    return {',
            '        a: 1,',
            '        b: 2,',
            '        c: 3,',
            '        d: 4,',
            '        e: 5,',
            '        f: 6,',
            '        g: 7,',
            '        h: 8,',
            '    };',
            '}',
        ].join('\n');
        const cwd = createFixture({
            'test/a.test.ts': `${longObj('firstFixture')}\nit('a', () => { expect(firstFixture().a).toBe(1); });\n`,
            'test/b.test.ts': `${longObj('secondFixture')}\nit('b', () => { expect(secondFixture().a).toBe(1); });\n`,
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL027');
        expect(violations).toHaveLength(1);
        expect(violations[0]?.file).toBe('test/b.test.ts');
    });

    it('flags helpers with destructured object/array bindings, object rest bindings, and nested callback params', () => {
        const destructured = (name: string, a: string, b: string, c: string, cbParam: string, restName: string): string => [
            `function ${name}(input: { first: number; second: number }, list: number[]) {`,
            `    const { first: ${a}, second: ${b}, ...${restName} } = input;`,
            `    const [${c}, , tail] = list;`,
            `    const items = list.map((${cbParam}) => ${cbParam} + tail);`,
            `    const total = items.length + Object.keys(${restName}).length;`,
            `    return ${a} + ${b} + ${c} + total;`,
            '}',
        ].join('\n');
        const cwd = createFixture({
            'test/a.test.ts': `${destructured('alpha', 'x', 'y', 'z', 'item', 'restA')}\n`,
            'test/b.test.ts': `${destructured('beta', 'p', 'q', 'r', 'elem', 'restB')}\n`,
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL027');
        expect(violations).toHaveLength(1);
        expect(violations[0]?.file).toBe('test/b.test.ts');
    });

    it.each([
        [
            'getter name',
            '.ts',
            'function fn(foo: number) {\n    const obj = {\n        get foo() { return foo; },\n    };\n    const a = 1;\n    const b = 2;\n    return obj;\n}',
            'function fn(bar: number) {\n    const obj = {\n        get bar() { return bar; },\n    };\n    const a = 1;\n    const b = 2;\n    return obj;\n}',
        ],
        [
            'setter name',
            '.ts',
            'function fn(foo: number) {\n    const obj = {\n        set foo(v: number) { void v; },\n    };\n    const a = 1;\n    const b = 2;\n    return obj;\n}',
            'function fn(bar: number) {\n    const obj = {\n        set bar(v: number) { void v; },\n    };\n    const a = 1;\n    const b = 2;\n    return obj;\n}',
        ],
        [
            'class property declaration',
            '.ts',
            'function fn(foo: number) {\n    class Box {\n        public foo = 1;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    class Box {\n        public bar = 1;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'private identifier',
            '.ts',
            'function fn() {\n    class Box {\n        #foo = 1;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return Box;\n}',
            'function fn() {\n    class Box {\n        #bar = 1;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return Box;\n}',
        ],
        [
            'interface property signature',
            '.ts',
            'function fn(foo: number) {\n    interface S {\n        foo: number;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    interface S {\n        bar: number;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'interface method signature',
            '.ts',
            'function fn(foo: number) {\n    interface S {\n        foo(): number;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    interface S {\n        bar(): number;\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'parameter property',
            '.ts',
            'function fn(foo: number) {\n    class Box {\n        constructor(public foo: number) {}\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    class Box {\n        constructor(public bar: number) {}\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'enum member',
            '.ts',
            'function fn(foo: number) {\n    enum E {\n        foo = 1,\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    enum E {\n        bar = 1,\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'JSX attribute',
            '.tsx',
            'function fn(foo: number, w: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <div foo={foo}>{w + c}</div>;\n    return el;\n}',
            'function fn(bar: number, w: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <div bar={bar}>{w + c}</div>;\n    return el;\n}',
        ],
        [
            'JSX namespaced attribute name',
            '.tsx',
            'function fn(href: number, w: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <svg xlink:href={href}>{w + c}</svg>;\n    return el;\n}',
            'function fn(title: number, w: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <svg xlink:title={title}>{w + c}</svg>;\n    return el;\n}',
        ],
        [
            'JSX namespaced attribute namespace',
            '.tsx',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <svg xlink:href={x + c} />;\n    return el;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <svg xml:href={x + c} />;\n    return el;\n}',
        ],
        [
            'intrinsic lowercase JSX opening tag',
            '.tsx',
            'function fn(sub: number, w: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <sub>{sub + w + c}</sub>;\n    return el;\n}',
            'function fn(sup: number, w: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <sup>{sup + w + c}</sup>;\n    return el;\n}',
        ],
        [
            'intrinsic lowercase JSX self-closing tag',
            '.tsx',
            'function fn(sub: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <sub />;\n    return [el, sub + c];\n}',
            'function fn(sup: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <sup />;\n    return [el, sup + c];\n}',
        ],
        [
            'type reference name',
            '.ts',
            'function fn(foo: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: foo = c;\n    return val + foo;\n}',
            'function fn(bar: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: bar = c;\n    return val + bar;\n}',
        ],
        [
            'qualified type reference right name',
            '.ts',
            'function fn(ns: number, foo: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: ns.foo = c;\n    return val + ns + foo;\n}',
            'function fn(ns: number, bar: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: ns.bar = c;\n    return val + ns + bar;\n}',
        ],
        [
            'qualified type reference left name',
            '.ts',
            'function fn(a: number, foo: number) {\n    const x = 1;\n    const y = 2;\n    const z = x + y;\n    const val: a.foo = z;\n    return val + a + foo;\n}',
            'function fn(b: number, foo: number) {\n    const x = 1;\n    const y = 2;\n    const z = x + y;\n    const val: b.foo = z;\n    return val + b + foo;\n}',
        ],
        [
            'static computed positive numeric keys',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [+1]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [+2]: x };\n    return c;\n}',
        ],
        [
            'wrapped parenthesized computed string key',
            '.ts',
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [('foo')]: x };\n    return c;\n}",
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [('bar')]: x };\n    return c;\n}",
        ],
        [
            'wrapped parenthesized computed negative numeric key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [(-1)]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [(-2)]: x };\n    return c;\n}',
        ],
        [
            'wrapped negated parenthesized numeric key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-(1)]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-(2)]: x };\n    return c;\n}',
        ],
        [
            'wrapped as-const computed string key',
            '.ts',
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { ['foo' as const]: x };\n    return c;\n}",
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { ['bar' as const]: x };\n    return c;\n}",
        ],
        [
            'heritage clause token extends vs implements',
            '.ts',
            'function fn() {\n    class A extends Base {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return [A, c];\n}',
            'function fn() {\n    class A implements Base {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return [A, c];\n}',
        ],
        [
            'type operator readonly vs keyof',
            '.ts',
            'function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const v = x as readonly string[];\n    return [v, c];\n}',
            'function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const v = x as keyof string[];\n    return [v, c];\n}',
        ],
        [
            'variable declaration list var vs const',
            '.ts',
            'function fn() {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const d = c + 3;\n    return d;\n}',
            'function fn() {\n    var a = 1;\n    const b = 2;\n    const c = a + b;\n    const d = c + 3;\n    return d;\n}',
        ],
        [
            'variable declaration list var vs let',
            '.ts',
            'function fn(fns: Array<() => number>) {\n    for (var i = 0; i < 3; i++) { fns.push(() => i); }\n    const a = 1;\n    const b = 2;\n    return a + b;\n}',
            'function fn(fns: Array<() => number>) {\n    for (let i = 0; i < 3; i++) { fns.push(() => i); }\n    const a = 1;\n    const b = 2;\n    return a + b;\n}',
        ],
        [
            'tagged template raw escape in head',
            '.ts',
            'function fn(x: string, c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a\\n${x}`]: c + d };\n    return out;\n}',
            'function fn(x: string, c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a\\u000a${x}`]: c + d };\n    return out;\n}',
        ],
        [
            'tagged template raw escape in tail',
            '.ts',
            'function fn(x: string, c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a${x}b\\n`]: c + d };\n    return out;\n}',
            'function fn(x: string, c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a${x}b\\u000a`]: c + d };\n    return out;\n}',
        ],
        [
            'tagged template raw escape without substitution',
            '.ts',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a\\n`]: c + d };\n    return out;\n}',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a\\u000a`]: c + d };\n    return out;\n}',
        ],
        [
            'nested tagged template inside raw template expression',
            '.ts',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a${String.raw`b\\n`}`]: c + d };\n    return out;\n}',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a${String.raw`b\\u000a`}`]: c + d };\n    return out;\n}',
        ],
        [
            'regex literal computed key',
            '.ts',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String(/foo/)]: c + d };\n    return out;\n}',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String(/bar/)]: c + d };\n    return out;\n}',
        ],
        [
            'import type attribute keyword token',
            '.ts',
            "function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = x as typeof import('./d.json', { with: { type: 'json' } });\n    return [val, c];\n}",
            "function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = x as typeof import('./d.json', { assert: { type: 'json' } });\n    return [val, c];\n}",
        ],
        [
            'interpolated template computed key head',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`foo_${String(x)}`]: c };\n    return out;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`bar_${String(x)}`]: c };\n    return out;\n}',
        ],
        [
            'interpolated template computed key middle',
            '.ts',
            'function fn(x: number, y: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`a_${x}_b_${y}_c`]: c };\n    return out;\n}',
            'function fn(x: number, y: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`a_${x}_d_${y}_c`]: c };\n    return out;\n}',
        ],
        [
            'interpolated template computed key tail',
            '.ts',
            'function fn(x: number, y: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`a_${x}_b_${y}_c`]: c };\n    return out;\n}',
            'function fn(x: number, y: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`a_${x}_b_${y}_e`]: c };\n    return out;\n}',
        ],
        [
            'typeof import type vs import type',
            '.ts',
            "function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = x as import('../src/m').Foo;\n    return [val, c];\n}",
            "function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = x as typeof import('../src/m').Foo;\n    return [val, c];\n}",
        ],
        [
            'import type attribute value',
            '.ts',
            "function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = x as typeof import('../src/data.json', { with: { type: 'json' } });\n    return [val, c];\n}",
            "function fn(x: unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = x as typeof import('../src/data.json', { with: { type: 'bytes' } });\n    return [val, c];\n}",
        ],
        [
            'import type shadowed attribute key',
            '.ts',
            "function fnA(type: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = type as unknown as typeof import('../src/data.json', { with: { type: 'json' } });\n    return [val, type + c];\n}",
            "function fnB(kind: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val = kind as unknown as typeof import('../src/data.json', { with: { kind: 'json' } });\n    return [val, kind + c];\n}",
        ],
        [
            'import type qualifier',
            '.ts',
            "function fn(foo: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: import('./m').foo = c;\n    return val + foo;\n}",
            "function fn(bar: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: import('./m').bar = c;\n    return val + bar;\n}",
        ],
        [
            'import type module specifier',
            '.ts',
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: import('./m').Foo = c;\n    return [val, x];\n}",
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const val: import('./n').Foo = c;\n    return [val, x];\n}",
        ],
        [
            'compound computed numeric addition key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [1 + 2]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [3 + 4]: x };\n    return c;\n}',
        ],
        [
            'compound computed string addition key',
            '.ts',
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { ['a' + 'b']: x };\n    return c;\n}",
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { ['c' + 'd']: x };\n    return c;\n}",
        ],
        [
            'compound computed nested unary key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [+(-1)]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [+(-2)]: x };\n    return c;\n}',
        ],
        [
            'static computed boolean key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [true]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [false]: x };\n    return c;\n}',
        ],
        [
            'interface extends heritage type',
            '.ts',
            'function fn(foo: number) {\n    interface Sub extends foo {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    interface Sub extends bar {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'class implements heritage type',
            '.ts',
            'function fn(foo: number) {\n    class Impl implements foo {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    class Impl implements bar {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'interface extends dotted heritage base',
            '.ts',
            'function fn(a: number, foo: number) {\n    interface Sub extends a.foo {}\n    const x = 1;\n    const y = 2;\n    const z = x + y;\n    return z + a + foo;\n}',
            'function fn(b: number, foo: number) {\n    interface Sub extends b.foo {}\n    const x = 1;\n    const y = 2;\n    const z = x + y;\n    return z + b + foo;\n}',
        ],
        [
            'static computed numeric vs bigint key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-1]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-1n]: x };\n    return c;\n}',
        ],
        [
            'static computed string key',
            '.ts',
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { ['foo']: x };\n    return c;\n}",
            "function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { ['bar']: x };\n    return c;\n}",
        ],
        [
            'static computed template key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`foo`]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [`bar`]: x };\n    return c;\n}',
        ],
        [
            'static computed numeric key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [0]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [1]: x };\n    return c;\n}',
        ],
        [
            'static computed bigint key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [0n]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [1n]: x };\n    return c;\n}',
        ],
        [
            'static computed negative numeric key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-1]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-2]: x };\n    return c;\n}',
        ],
        [
            'static computed opposite-sign numeric key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [+1]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-1]: x };\n    return c;\n}',
        ],
        [
            'static computed negative bigint key',
            '.ts',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-1n]: x };\n    return c;\n}',
            'function fn(x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [-2n]: x };\n    return c;\n}',
        ],
        [
            'shadowed PropertyAccessExpression',
            '.ts',
            'function fn(obj: Record<string, number>, foo: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const d = obj.foo;\n    return d + foo + c;\n}',
            'function fn(obj: Record<string, number>, bar: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const d = obj.bar;\n    return d + bar + c;\n}',
        ],
    ])('preserves isolated %s across files', (_label, ext, fileA, fileB) => {
        const cwd = createFixture({
            [`test/a.test${ext}`]: `${fileA}\n`,
            [`test/b.test${ext}`]: `${fileB}\n`,
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });

    it.each([
        [
            'plain constructor parameter',
            '.ts',
            'function fn(foo: number) {\n    class Box {\n        constructor(foo: number) { void foo; }\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + foo;\n}',
            'function fn(bar: number) {\n    class Box {\n        constructor(bar: number) { void bar; }\n    }\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return c + bar;\n}',
        ],
        [
            'dynamic computed property key',
            '.ts',
            'function fn(foo: string, x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [foo]: x };\n    return out[foo] + c;\n}',
            'function fn(bar: string, x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [bar]: x };\n    return out[bar] + c;\n}',
        ],
        [
            'untagged template inside raw tagged template expression',
            '.ts',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a${`b\\n`}`]: c + d };\n    return out;\n}',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`a${`b\\u000a`}`]: c + d };\n    return out;\n}',
        ],
        [
            'multiline raw tagged template CRLF vs LF',
            '.ts',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`line1\r\nline2`]: c + d };\n    return out;\n}',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`line1\nline2`]: c + d };\n    return out;\n}',
        ],
        [
            'multiline raw tagged template CR vs LF',
            '.ts',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`line1\rline2`]: c + d };\n    return out;\n}',
            'function fn(c: number) {\n    const a = 1;\n    const b = 2;\n    const d = a + b;\n    const out = { [String.raw`line1\nline2`]: c + d };\n    return out;\n}',
        ],
        [
            'dynamic compound computed property key',
            '.ts',
            'function fn(foo: number, x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [foo + 1]: x };\n    return out[foo] + c;\n}',
            'function fn(bar: number, x: number) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const out = { [bar + 1]: x };\n    return out[bar] + c;\n}',
        ],
        [
            'uppercase JSX component tag parameter',
            '.tsx',
            'function fn(Sub: () => unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <Sub />;\n    return [el, c];\n}',
            'function fn(Sup: () => unknown) {\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    const el = <Sup />;\n    return [el, c];\n}',
        ],
        [
            'class extends runtime base parameter',
            '.ts',
            'function fn(foo: new () => object) {\n    class Sub extends foo {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return [Sub, c];\n}',
            'function fn(bar: new () => object) {\n    class Sub extends bar {}\n    const a = 1;\n    const b = 2;\n    const c = a + b;\n    return [Sub, c];\n}',
        ],
    ])('still flags renamed %s across files', (_label, ext, fileA, fileB) => {
        const cwd = createFixture({
            [`test/a.test${ext}`]: `${fileA}\n`,
            [`test/b.test${ext}`]: `${fileB}\n`,
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL027');
        expect(violations).toHaveLength(1);
        expect(violations[0]?.file).toBe(`test/b.test${ext}`);
    });

    it('ignores different param modifiers, literal object keys, and method declaration keys', () => {
        const paramShape = (name: string, paramDecl: string): string => [
            `function ${name}(${paramDecl}) {`,
            '    const x = 1;',
            '    const y = 2;',
            '    const z = x + y;',
            '    const w = z + 3;',
            '    return [a, w];',
            '}',
        ].join('\n');
        const litKeyObj = (name: string, keyExpr: string): string => [
            `function ${name}(x: number) {`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    const out = { ${keyExpr}: x };`,
            '    return out[0] + c;',
            '}',
        ].join('\n');
        const methodKeyObj = (name: string, methodName: string): string => [
            `function ${name}(${methodName}: number) {`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    const out = { ${methodName}() { return ${methodName} + c; } };`,
            '    return out;',
            '}',
        ].join('\n');
        const cwd = createFixture({
            'test/a.test.ts': [
                paramShape('plainA', 'a: number'),
                litKeyObj('strKeyA', "'foo'"),
                litKeyObj('numKeyA', '0'),
                methodKeyObj('methA', 'foo'),
            ].join('\n'),
            'test/b.test.ts': [
                paramShape('optB', 'a?: number'),
                paramShape('restB', '...a: number[]'),
                paramShape('defB', 'a = 10'),
                litKeyObj('strKeyB', "'bar'"),
                litKeyObj('numKeyB', '1'),
                methodKeyObj('methB', 'bar'),
            ].join('\n'),
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });

    it('ignores swapped params, shorthand keys, binding property names, shorthand/nested destructuring, param destructuring, and generator mismatch', () => {
        const subAB = [
            'function subAB(a: number, b: number) {',
            '    const x = 1;',
            '    const y = 2;',
            '    const z = x + y;',
            '    const w = z * 2;',
            '    return (a - b) + w;',
            '}',
        ].join('\n');
        const subBA = [
            'function subBA(a: number, b: number) {',
            '    const x = 1;',
            '    const y = 2;',
            '    const z = x + y;',
            '    const w = z * 2;',
            '    return (b - a) + w;',
            '}',
        ].join('\n');
        const shorthandHelper = (name: string, prop: string): string => [
            `function ${name}(${prop}: number) {`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    const out = { ${prop} };`,
            '    return out.value + c;',
            '}',
        ].join('\n');
        const bindingHelper = (name: string, prop: string): string => [
            `function ${name}(obj: Record<string, number>, ${prop}: number) {`,
            `    const { ${prop}: v } = obj;`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    return v + c + ${prop};`,
            '}',
        ].join('\n');
        const shorthandDestructure = (name: string, prop: string): string => [
            `function ${name}(obj: Record<string, number>) {`,
            `    const { ${prop} } = obj;`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    return ${prop} + c;`,
            '}',
        ].join('\n');
        const nestedDestructure = (name: string, prop: string): string => [
            `function ${name}(obj: { inner: Record<string, number> }) {`,
            `    const { inner: { ${prop} } } = obj;`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    return ${prop} + c;`,
            '}',
        ].join('\n');
        const paramDestructure = (name: string, prop: string): string => [
            `function ${name}({ ${prop} }: Record<string, number>) {`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            '    const d = c + 1;',
            `    return ${prop} + d;`,
            '}',
        ].join('\n');
        const syncPlain = [
            'function genCheck() {',
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            '    const d = c + 3;',
            '    return d;',
            '}',
        ].join('\n');
        const syncGen = syncPlain.replace('function genCheck', 'function* genCheck');
        const asyncPlain = `async ${syncPlain.replace('genCheck', 'asyncGenCheck')}`;
        const asyncGenExpr = `const asyncGenCheckB = async function* () {\n${syncPlain.split('\n').slice(1).join('\n')};`;
        const cwd = createFixture({
            'test/a.test.ts': [
                subAB,
                shorthandHelper('shortA', 'foo'),
                bindingHelper('bindA', 'foo'),
                shorthandDestructure('sDestA', 'foo'),
                nestedDestructure('nDestA', 'foo'),
                paramDestructure('getFoo', 'foo'),
                syncPlain,
                asyncPlain,
            ].join('\n'),
            'test/b.test.ts': [
                subBA,
                shorthandHelper('shortB', 'bar'),
                bindingHelper('bindB', 'bar'),
                shorthandDestructure('sDestB', 'bar'),
                nestedDestructure('nDestB', 'bar'),
                paramDestructure('getBar', 'bar'),
                syncGen,
                asyncGenExpr,
            ].join('\n'),
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });

    it('ignores same-file duplicates, small helpers, different operators, distinct APIs, async mismatch, and object keys', () => {
        const diffOp = fiveStmtB.replace('p + q', 'p - q');
        const diffVarUse = fiveStmtB.replace('p + q', 'p + p');
        const asyncB = `async function asyncUser(name: string) {\n${fiveStmtA.split('\n').slice(1).join('\n')}`;
        const apiHelper = (name: string, obj: string, method: string): string => [
            `function ${name}(arg: string) {`,
            '    const a = 1;',
            '    const b = 2;',
            '    const c = a + b;',
            `    const d = ${obj}.${method}(arg, c);`,
            '    return d;',
            '}',
        ].join('\n');
        const keyObj = (name: string, key: string): string => [
            `function ${name}() {`,
            '    return {',
            `        ${key}: 1,`,
            '        b: 2,',
            '        c: 3,',
            '        d: 4,',
            '        e: 5,',
            '        f: 6,',
            '        g: 7,',
            '        h: 8,',
            '    };',
            '}',
        ].join('\n');
        const small = 'function tiny(x: number) { return x + 1; }\nlet uninit;\n';
        const cwd = createFixture({
            'test/a.test.ts': [
                fiveStmtA,
                fiveStmtB,
                apiHelper('startSrv', 'http', 'createServer'),
                keyObj('objA', 'foo'),
                small,
            ].join('\n'),
            'test/b.test.ts': [
                diffOp,
                diffVarUse,
                asyncB,
                apiHelper('openFile', 'fs', 'openSync'),
                keyObj('objB', 'bar'),
                small,
            ].join('\n'),
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });
});

describe('MXL028 parametrize candidates', () => {
    it.each([
        [
            'for..of loop over literal array',
            'for (const v of [1, 2]) { expect(v).toBeGreaterThan(0); }',
        ],
        [
            'index for loop over literal array length with <',
            "for (let i = 0; i < ['a', 'b'].length; i++) { expect(i).toBeGreaterThanOrEqual(0); }",
        ],
        [
            'index for loop over literal array length with <=',
            'for (let i = 0; i <= [1, 2].length; i++) { expect(i).toBeDefined(); }',
        ],
        [
            'index for loop over literal array length with !==',
            'for (let i = 0; i !== [1, 2].length; i++) { expect(i).toBeDefined(); }',
        ],
    ])('flags %s containing expect()', (_label, loopCode) => {
        const cwd = createFixture({
            'test/a.test.ts': `it('loops', () => {\n    ${loopCode}\n});\n`,
        });

        const violations = runSuiteChecks(makeConfig(), cwd);

        expect(violations).toHaveLength(1);
        expect(violations[0]).toMatchObject({
            file: 'test/a.test.ts',
            line: 2,
            code: 'MXL028',
        });
    });

    it('ignores loops with fewer than two items, non-loop operators, non-array conditions, or no expect()', () => {
        const cwd = createFixture({
            'test/a.test.ts': [
                'const dynamicName = "dyn";',
                'setup();',
                'beforeEach(() => {});',
                'it("bare");',
                'it("notFn", 123);',
                'it(dynamicName, () => { expect(1 + 1).toBe(2); });',
                "it('safe', () => {",
                '    for (const v of [1]) { expect(v).toBe(1); }',
                '    for (const v of [1, 2]) { console.info(v); }',
                '    for (;;) { break; }',
                '    for (let i = 0; i; i++) { expect(i).toBe(0); }',
                "    for (let i = 0; i === ['a', 'b'].length; i++) { expect(i).toBe(0); }",
                '    for (let i = 0; i < 3; i++) { expect(i).toBeLessThan(3); }',
                '    for (let i = 0; i < items.size; i++) { expect(i).toBeLessThan(3); }',
                '});',
            ].join('\n'),
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });

    it('flags >= 3 sibling tests with identical constant-normalized body AST', () => {
        const cwd = createFixture({
            'test/a.test.ts': [
                "describe('abs', () => {",
                "    it('one', () => { expect(abs(-1)).toBe(1); });",
                "    it('two', () => { expect(abs(2)).toBe(2); });",
                "    it('three', () => expect(abs(3)).toBe(3));",
                '});',
            ].join('\n'),
            'test/b.test.ts': [
                "test('top1', () => { expect(ok('a', true)).toBe(true); });",
                "test('top2', () => { expect(ok('b', false)).toBe(false); });",
                "test('top3', () => { expect(ok('c', true)).toBe(true); });",
            ].join('\n'),
        });

        const violations = runSuiteChecks(makeConfig(), cwd).filter((v) => v.code === 'MXL028');
        expect(violations).toHaveLength(2);
        expect(violations[0]?.file).toBe('test/a.test.ts');
        expect(violations[0]?.line).toBe(2);
        expect(violations[1]?.file).toBe('test/b.test.ts');
        expect(violations[1]?.line).toBe(1);
    });

    it('ignores < 3 identical siblings, wrapped computed keys, async/sync or failing/normal mix, different callees, split scopes, and empty bodies', () => {
        const cwd = createFixture({
            'test/a.test.ts': [
                "describe('one', () => {",
                "    it('a', () => { expect(f(1)).toBe(1); });",
                "    it('b', () => { expect(f(2)).toBe(2); });",
                "    it('asyncC', async () => { expect(f(3)).toBe(3); });",
                "    it.failing('failingC', () => { expect(f(4)).toBe(4); });",
                "    it('k1', () => { expect({ [(-1)]: 1 }).toEqual({}); });",
                "    it('k2', () => { expect({ [(-2)]: 2 }).toEqual({}); });",
                "    it('k3', () => { expect({ [(-3)]: 3 }).toEqual({}); });",
                "    it('b1', () => { expect({ [true]: 1 }).toEqual({}); });",
                "    it('b2', () => { expect({ [false]: 2 }).toEqual({}); });",
                "    it('b3', () => { expect({ [true]: 3 }).toEqual({}); });",
                "    it('c1', () => { expect({ [1 + 2]: 1 }).toEqual({}); });",
                "    it('c2', () => { expect({ [3 + 4]: 2 }).toEqual({}); });",
                "    it('c3', () => { expect({ [5 + 6]: 3 }).toEqual({}); });",
                "    it('t1', () => { expect({ [`foo_${String(x)}`]: 1 }).toEqual({}); });",
                "    it('t2', () => { expect({ [`bar_${String(x)}`]: 2 }).toEqual({}); });",
                "    it('t3', () => { expect({ [`baz_${String(x)}`]: 3 }).toEqual({}); });",
                "    it('r1', () => { expect({ [String(/foo/)]: 1 }).toEqual({}); });",
                "    it('r2', () => { expect({ [String(/bar/)]: 2 }).toEqual({}); });",
                "    it('r3', () => { expect({ [String(/baz/)]: 3 }).toEqual({}); });",
                "    it('h1', () => { class A extends Base {} expect(A).toBeDefined(); });",
                "    it('h2', () => { class A implements Base {} expect(A).toBeDefined(); });",
                "    it('h3', () => { class A extends Base {} expect(A).toBeDefined(); });",
                "    it('o1', () => { expect(x as readonly string[]).toBeDefined(); });",
                "    it('o2', () => { expect(x as keyof string[]).toBeDefined(); });",
                "    it('o3', () => { expect(x as readonly string[]).toBeDefined(); });",
                "    it('c', () => { expect(g(3)).toBe(3); });",
                "    it('d', () => { expect(h(4)).toBe(4); });",
                "    it('empty1', () => {});",
                "    it('empty2', () => {});",
                "    it('empty3', () => {});",
                '});',
                "describe('two', () => {",
                "    it('e', () => { expect(f(5)).toBe(5); });",
                '});',
            ].join('\n'),
        });

        expect(runSuiteChecks(makeConfig(), cwd)).toEqual([]);
    });
});

describe('MXL029 lockfile version sync', () => {
    const noTests = makeConfig({
        testPaths: [],
    });

    it('flags mismatched top-level version and packages[""].version', () => {
        const cwd = createTempProject(
            {
                name: 'demo',
                version: '1.2.3',
            },
            {
                'package-lock.json': JSON.stringify({
                    name: 'demo',
                    version: '1.2.2',
                    lockfileVersion: 3,
                    packages: {
                        '': {
                            name: 'demo',
                            version: '1.2.1',
                        },
                    },
                }),
            },
            'max-lint-lock-',
        );

        const violations = runSuiteChecks(noTests, cwd);

        expect(violations).toHaveLength(2);
        expect(violations[0]?.code).toBe('MXL029');
        expect(violations[0]?.file).toBe('package-lock.json');
        expect(violations[1]?.code).toBe('MXL029');
    });

    it.each([
        [
            'omitted packages',
            {
                name: 'demo',
                version: '1.2.3',
                lockfileVersion: 3,
            },
        ],
        [
            'empty packages object',
            {
                name: 'demo',
                version: '1.2.3',
                lockfileVersion: 2,
                packages: {},
            },
        ],
        [
            'non-object packages[""]',
            {
                name: 'demo',
                version: '1.2.3',
                lockfileVersion: 3,
                packages: {
                    '': 'invalid',
                },
            },
        ],
        [
            'missing packages[""].version',
            {
                name: 'demo',
                version: '1.2.3',
                lockfileVersion: 3,
                packages: {
                    '': {
                        name: 'demo',
                    },
                },
            },
        ],
    ])('flags lockfile v2/v3 with %s', (_label, lockContent) => {
        const cwd = createTempProject(
            {
                name: 'demo',
                version: '1.2.3',
            },
            {
                'package-lock.json': JSON.stringify(lockContent),
            },
            'max-lint-lock-',
        );

        const violations = runSuiteChecks(noTests, cwd);
        expect(violations).toHaveLength(1);
        expect(violations[0]?.code).toBe('MXL029');
        expect(violations[0]?.message).toContain('packages[""].version');
    });

    it('flags invalid JSON and non-object root in package-lock.json', () => {
        const badJson = createTempProject(
            {
                name: 'demo',
                version: '1.0.0',
            },
            {
                'package-lock.json': '{ broken',
            },
            'max-lint-lock-',
        );
        expect(runSuiteChecks(noTests, badJson)[0]?.message).toContain('not valid JSON');

        const nonObj = createTempProject(
            {
                name: 'demo',
                version: '1.0.0',
            },
            {
                'package-lock.json': '[]',
            },
            'max-lint-lock-',
        );
        expect(runSuiteChecks(noTests, nonObj)[0]?.message).toContain('must be a JSON object');
    });

    it('rejects escaping, broken, or directory package-lock.json symlinks without reading targets', () => {
        const outside = createTempDir('max-lint-lock-ext-');
        fs.writeFileSync(path.join(outside, 'secret.json'), '{"version":"9.9.9"}', 'utf8');

        const escaping = createTempProject({
            name: 'demo',
            version: '1.0.0',
        }, {}, 'max-lint-lock-');
        fs.symlinkSync(path.join(outside, 'secret.json'), path.join(escaping, 'package-lock.json'));
        expect(() => runSuiteChecks(noTests, escaping)).toThrow(ConfigError);
        expect(() => runSuiteChecks(noTests, escaping)).toThrow(/resolves outside/);

        const broken = createTempProject({
            name: 'demo',
            version: '1.0.0',
        }, {}, 'max-lint-lock-');
        fs.symlinkSync(path.join(outside, 'missing.json'), path.join(broken, 'package-lock.json'));
        expect(() => runSuiteChecks(noTests, broken)).toThrow(/broken symlink/);

        const asDir = createTempProject({
            name: 'demo',
            version: '1.0.0',
        }, {}, 'max-lint-lock-');
        fs.mkdirSync(path.join(asDir, 'package-lock.json'));
        expect(() => runSuiteChecks(noTests, asDir)).toThrow(/regular file/);
    });

    it('passes when versions match, lockfile is absent, package.json is absent, or lockfileVersion 1 omits packages[""]', () => {
        const matching = createTempProject(
            {
                name: 'demo',
                version: '1.2.3',
            },
            {
                'package-lock.json': JSON.stringify({
                    name: 'demo',
                    version: '1.2.3',
                    lockfileVersion: 3,
                    packages: {
                        '': {
                            name: 'demo',
                            version: '1.2.3',
                        },
                    },
                }),
            },
            'max-lint-lock-',
        );
        const v1 = createTempProject(
            {
                name: 'demo',
                version: '1.2.3',
            },
            {
                'package-lock.json': JSON.stringify({
                    name: 'demo',
                    version: '1.2.3',
                    lockfileVersion: 1,
                }),
            },
            'max-lint-lock-',
        );
        const noLock = createTempProject(
            {
                name: 'demo',
                version: '1.2.3',
            },
            {},
            'max-lint-lock-',
        );
        const noPkg = createTempProject(
            undefined,
            {
                'package-lock.json': '{ bad',
            },
            'max-lint-lock-',
        );
        const noPkgVersion = createTempProject(
            {
                name: 'demo',
            },
            {
                'package-lock.json': '{ bad',
            },
            'max-lint-lock-',
        );
        const badPkgJson = createTempProject(
            '{ broken',
            {
                'package-lock.json': '{ bad',
            },
            'max-lint-lock-',
        );

        expect(runSuiteChecks(noTests, matching)).toEqual([]);
        expect(runSuiteChecks(noTests, v1)).toEqual([]);
        expect(runSuiteChecks(noTests, noLock)).toEqual([]);
        expect(runSuiteChecks(noTests, noPkg)).toEqual([]);
        expect(runSuiteChecks(noTests, noPkgVersion)).toEqual([]);
        expect(runSuiteChecks(noTests, badPkgJson)).toEqual([]);
    });
});

describe('runLint integration with suite checks', () => {
    const tsconfig = JSON.stringify({
        compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: true,
            noEmit: true,
        },
        include: [
            'src/**/*.ts',
            'test/**/*.ts',
            'types/**/*.d.ts',
        ],
    });
    const jestShim = [
        'declare function it(name: string, fn: () => void): void;',
        'declare function expect(value: unknown): { toBe(expected: unknown): void };',
        '',
    ].join('\n');

    it('reports MXL024 after ESLint and tsc pass, honors exclude, and skips on tsc failure', async () => {
        const cwd = createFixture({
            'tsconfig.json': tsconfig,
            'types/jest.d.ts': jestShim,
            'src/index.ts': '/** Constant export. */\nexport const one = 1;\n',
            'test/bad.test.ts': "it('vacuous', () => {\n    expect(true).toBe(true);\n});\n",
            'test/ignored/skip.test.ts': "it('ignored', () => {\n    expect(false).toBe(false);\n});\n",
        });
        const cfg = makeConfig({
            exclude: [
                'test/ignored/**',
            ],
        });

        const {
            result: code,
            stdout,
        } = await withCapturedStdio(() => runLint(cfg, cwd, true));
        expect(code).toBe(1);
        expect(stdout).toContain('test/bad.test.ts:2:1: MXL024');
        expect(stdout).not.toContain('skip.test.ts');

        fs.writeFileSync(path.join(cwd, 'src', 'index.ts'), "/** Type error. */\nexport const one: number = 'oops';\n", 'utf8');
        const tscFail = await withCapturedStdio(() => runLint(cfg, cwd, true));
        expect(tscFail.result).toBe(1);
        expect(tscFail.stdout).not.toContain('MXL024');
    });

    it('supports explicit test files, skips broken/escaping symlinks, and traverses in-root directory symlinks', () => {
        const outside = createTempDir('max-lint-suite-ext-');
        fs.writeFileSync(path.join(outside, 'ext.test.ts'), "it('ext', () => { expect(true).toBe(true); });\n", 'utf8');

        const cwd = createFixture({
            'test/custom-spec.ts': "it('dup', () => { expect(true).toBe(true); });\n",
            'test/node_modules/ignored.test.ts': "it('skip', () => { expect(true).toBe(true); });\n",
            'test/helper.ts': 'export const helper = (): boolean => true;\n',
            'real-tests/inside.test.ts': "it('inside', () => { expect(false).toBe(false); });\n",
        });
        fs.symlinkSync(path.join(cwd, 'missing.test.ts'), path.join(cwd, 'test', 'broken.test.ts'));
        fs.symlinkSync(path.join(outside, 'ext.test.ts'), path.join(cwd, 'escaped.test.ts'));
        fs.symlinkSync(outside, path.join(cwd, 'escaped-dir'));
        fs.symlinkSync(path.join(cwd, 'real-tests'), path.join(cwd, 'linked-dir'));

        const violations = runSuiteChecks(
            makeConfig({
                testPaths: [
                    'test',
                    'test/custom-spec.ts',
                    'test/missing.test.ts',
                    'escaped.test.ts',
                    'escaped-dir',
                    'linked-dir',
                ],
            }),
            cwd,
        );

        expect(violations.map((v) => v.file)).toEqual([
            'real-tests/inside.test.ts',
            'test/custom-spec.ts',
        ]);
    });
});
