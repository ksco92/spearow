import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    runLint,
} from '../src/lint';
import {
    runSuiteChecks,
} from '../src/suite';
import {
    cleanupTempDirs,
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
        '    return `${name}-${c}-${d}`;',
        '}',
    ].join('\n');

    const fiveStmtB = [
        'const makeOrder = (sku: string) => {',
        '    const p = 10;',
        '    const q = 20;',
        "    const r = 'y';",
        '    const s = p + q;',
        '    return `${sku}-${r}-${s}`;',
        '};',
    ].join('\n');

    it('flags >= 5 statement normalized helpers duplicated across two files', () => {
        const cwd = createFixture({
            'test/a.test.ts': `${fiveStmtA}\nit('a', () => { expect(buildUser('u')).toBe('u-x-3'); });\n`,
            'test/b.test.ts': `${fiveStmtB}\nit('b', () => { expect(makeOrder('o')).toBe('o-y-30'); });\n`,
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

    it('ignores same-file duplicates, small helpers, and helpers with different operators', () => {
        const diffOp = fiveStmtB.replace('p + q', 'p - q');
        const small = 'function tiny(x: number) { return /abc/.test(String(x)); }\nlet uninit;\n';
        const cwd = createFixture({
            'test/a.test.ts': `${fiveStmtA}\n${fiveStmtB}\n${small}`,
            'test/b.test.ts': `${diffOp}\n${small}`,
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
            'index for loop over literal array length',
            "for (let i = 0; i < ['a', 'b'].length; i++) { expect(i).toBeGreaterThanOrEqual(0); }",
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

    it('ignores loops with fewer than two items, non-array conditions, or no expect()', () => {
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

    it('ignores < 3 identical siblings, different callees, split scopes, and empty bodies', () => {
        const cwd = createFixture({
            'test/a.test.ts': [
                "describe('one', () => {",
                "    it('a', () => { expect(f(1)).toBe(1); });",
                "    it('b', () => { expect(f(2)).toBe(2); });",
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

        const violations = runSuiteChecks(makeConfig({
            testPaths: [],
        }), cwd);

        expect(violations).toHaveLength(2);
        expect(violations[0]?.code).toBe('MXL029');
        expect(violations[0]?.file).toBe('package-lock.json');
        expect(violations[1]?.code).toBe('MXL029');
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
        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), badJson)[0]?.message).toContain('not valid JSON');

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
        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), nonObj)[0]?.message).toContain('must be a JSON object');
    });

    it('passes when versions match, lockfile is absent, or packages[""] is absent', () => {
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

        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), matching)).toEqual([]);
        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), v1)).toEqual([]);
        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), noLock)).toEqual([]);
        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), noPkgVersion)).toEqual([]);
        expect(runSuiteChecks(makeConfig({
            testPaths: [],
        }), badPkgJson)).toEqual([]);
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

        fs.writeFileSync(path.join(cwd, 'src', 'index.ts'), '/** Type error. */\nexport const one: number = \'oops\';\n', 'utf8');
        const tscFail = await withCapturedStdio(() => runLint(cfg, cwd, true));
        expect(tscFail.result).toBe(1);
        expect(tscFail.stdout).not.toContain('MXL024');
    });

    it('supports explicit test file entries and skips non-test files and ignored directories', () => {
        const cwd = createFixture({
            'test/custom-spec.ts': "it('dup', () => { expect(true).toBe(true); });\n",
            'test/node_modules/ignored.test.ts': "it('skip', () => { expect(true).toBe(true); });\n",
            'test/helper.ts': 'export const helper = (): boolean => true;\n',
        });

        const violations = runSuiteChecks(
            makeConfig({
                testPaths: [
                    'test',
                    'test/custom-spec.ts',
                    'test/missing.test.ts',
                ],
            }),
            cwd,
        );

        expect(violations).toHaveLength(1);
        expect(violations[0]?.file).toBe('test/custom-spec.ts');
    });
});
