import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ts from 'typescript';

import {
    ConfigError,
    loadConfig,
    validateFailUnder,
    validateTestConfig,
    validateTsconfig,
} from '../src/config';
import {
    cleanupTempDirs,
    createTempDir,
    createTempProject,
    makeConfig,
} from './helpers';

afterEach(cleanupTempDirs);

describe('loadConfig', () => {
    it('loads a minimal configuration with defaults applied', () => {
        const cwd = createTempProject(
            {
                name: 'demo',
                'max-lint': {
                    paths: [
                        'src',
                    ],
                },
            },
            {
                'src/index.ts': 'export const value = 1;\n',
                'tsconfig.json': JSON.stringify({
                    compilerOptions: {
                        strict: true,
                    },
                }),
            },
        );

        const config = loadConfig(cwd);

        expect(config).toEqual({
            paths: [
                'src',
            ],
            testPaths: [],
            coverageSource: [],
            coverageOmit: [],
            coverageDir: 'coverage',
            exclude: [],
            tsconfig: 'tsconfig.json',
            preset: 'node',
            assertFunctions: [],
            allowNetworkHosts: [],
            perFileIgnores: {},
            mutateFailUnder: 100,
        });
    });

    it('loads a full configuration with all supported keys', () => {
        const cwd = createTempProject(
            {
                name: 'demo',
                'max-lint': {
                    paths: [
                        'src',
                        'scripts',
                    ],
                    testPaths: [
                        'test',
                    ],
                    coverageSource: [
                        'src',
                    ],
                    coverageOmit: [
                        'src/generated.ts',
                    ],
                    coverageDir: 'reports/coverage',
                    exclude: [
                        'dist',
                    ],
                    tsconfig: 'tsconfig.lint.json',
                    preset: 'react',
                    assertFunctions: [
                        'assertValid',
                    ],
                    allowNetworkHosts: [
                        'localhost',
                        '127.0.0.1',
                    ],
                    perFileIgnores: {
                        'src/legacy/*.ts': [
                            'no-console',
                        ],
                    },
                    mutateFailUnder: 85.5,
                },
            },
            {
                'src/index.ts': 'export const value = 1;\n',
                'scripts/build.ts': 'export const ok = true;\n',
                'test/index.test.ts': 'export {};\n',
                'tsconfig.lint.json': JSON.stringify({
                    compilerOptions: {},
                }),
            },
        );

        const config = loadConfig(cwd);

        expect(config).toEqual({
            paths: [
                'src',
                'scripts',
            ],
            testPaths: [
                'test',
            ],
            coverageSource: [
                'src',
            ],
            coverageOmit: [
                'src/generated.ts',
            ],
            coverageDir: 'reports/coverage',
            exclude: [
                'dist',
            ],
            tsconfig: 'tsconfig.lint.json',
            preset: 'react',
            assertFunctions: [
                'assertValid',
            ],
            allowNetworkHosts: [
                'localhost',
                '127.0.0.1',
            ],
            perFileIgnores: {
                'src/legacy/*.ts': [
                    'no-console',
                ],
            },
            mutateFailUnder: 85.5,
        });
    });

    it('throws ConfigError when package.json is missing', () => {
        const cwd = createTempProject(undefined);

        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/could not read/);
    });

    it('throws ConfigError when package.json contains invalid JSON', () => {
        const cwd = createTempProject('{ invalid');

        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/invalid JSON/);
    });

    it('throws ConfigError when package.json root is not an object', () => {
        const cwd = createTempProject('["not", "an", "object"]');

        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/must contain a JSON object/);
    });

    it('throws ConfigError when max-lint section is missing', () => {
        const cwd = createTempProject({
            name: 'demo',
        });

        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/missing "max-lint" object/);
    });

    it('throws ConfigError when max-lint section is not an object', () => {
        const cwd = createTempProject({
            'max-lint': [
                'src',
            ],
        });

        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/must be a JSON object/);
    });

    it('throws ConfigError listing supported keys on unknown key', () => {
        const cwd = createTempProject({
            'max-lint': {
                paths: [
                    'src',
                ],
                unknownOption: true,
            },
        });

        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/unknown key "unknownOption"/);
        expect(() => loadConfig(cwd)).toThrow(/perFileIgnores/);
    });

    it('throws ConfigError when paths is missing, empty, non-array, or contains blank entries', () => {
        const missingPaths = createTempProject({
            'max-lint': {},
        });
        expect(() => loadConfig(missingPaths)).toThrow(/missing required key "paths"/);

        const nonArrayPaths = createTempProject({
            'max-lint': {
                paths: 'src',
            },
        });
        expect(() => loadConfig(nonArrayPaths)).toThrow(/"paths" must be an array/);

        const emptyPaths = createTempProject({
            'max-lint': {
                paths: [],
            },
        });
        expect(() => loadConfig(emptyPaths)).toThrow(/"paths" must be a non-empty array/);

        const blankPath = createTempProject({
            'max-lint': {
                paths: [
                    '   ',
                ],
            },
        });
        expect(() => loadConfig(blankPath)).toThrow(/every entry in "paths" must be a non-empty string/);
    });

    it('throws ConfigError when configured paths or testPaths do not exist', () => {
        const missingSrc = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'does-not-exist',
                    ],
                },
            },
            {
                'tsconfig.json': '{}',
            },
        );
        expect(() => loadConfig(missingSrc)).toThrow(/path "does-not-exist" in "paths" does not exist/);

        const missingTest = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        'missing-tests',
                    ],
                },
            },
            {
                'src/index.ts': 'export {};\n',
                'tsconfig.json': '{}',
            },
        );
        expect(() => loadConfig(missingTest)).toThrow(/path "missing-tests" in "testPaths" does not exist/);
    });

    it.each([
        '../outside',
        'sub/../../outside',
        '/tmp/outside',
        'C:outside',
    ])('rejects traversal, absolute, and drive-relative path %s across all path keys', (badPath) => {
        const baseFiles = {
            'src/index.ts': 'export {};\n',
            'test/index.test.ts': 'export {};\n',
            'tsconfig.json': '{}',
        };

        const badSrc = createTempProject(
            {
                'max-lint': {
                    paths: [
                        badPath,
                    ],
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(badSrc)).toThrow(ConfigError);

        const badTest = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        badPath,
                    ],
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(badTest)).toThrow(ConfigError);

        const badTsconfig = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    tsconfig: badPath,
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(badTsconfig)).toThrow(ConfigError);

        const badCoverage = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: badPath,
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(badCoverage)).toThrow(ConfigError);
    });

    it('rejects symlink-escape paths across all path keys', () => {
        const outside = createTempDir('max-lint-outside-');
        fs.writeFileSync(path.join(outside, 'outside.ts'), 'export {};\n', 'utf8');
        fs.writeFileSync(path.join(outside, 'tsconfig.json'), '{}', 'utf8');

        const baseFiles = {
            'src/index.ts': 'export {};\n',
            'test/index.test.ts': 'export {};\n',
            'tsconfig.json': '{}',
        };

        const symPaths = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'linked-src',
                    ],
                },
            },
            baseFiles,
        );
        fs.symlinkSync(outside, path.join(symPaths, 'linked-src'));
        expect(() => loadConfig(symPaths)).toThrow(/resolves outside the project directory via symlink/);

        const symTestPaths = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    testPaths: [
                        'linked-test',
                    ],
                },
            },
            baseFiles,
        );
        fs.symlinkSync(outside, path.join(symTestPaths, 'linked-test'));
        expect(() => loadConfig(symTestPaths)).toThrow(/resolves outside the project directory via symlink/);

        const symTsconfig = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    tsconfig: 'linked-tsconfig.json',
                },
            },
            baseFiles,
        );
        fs.symlinkSync(path.join(outside, 'tsconfig.json'), path.join(symTsconfig, 'linked-tsconfig.json'));
        expect(() => loadConfig(symTsconfig)).toThrow(/resolves outside the project directory via symlink/);

        const symCoverage = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: 'coverage',
                },
            },
            baseFiles,
        );
        fs.symlinkSync(outside, path.join(symCoverage, 'coverage'));
        expect(() => loadConfig(symCoverage)).toThrow(/resolves outside the project directory via symlink/);

        const symNestedCoverage = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: 'reports/out/nested',
                },
            },
            baseFiles,
        );
        fs.symlinkSync(outside, path.join(symNestedCoverage, 'reports'));
        expect(() => loadConfig(symNestedCoverage)).toThrow(/resolves outside the project directory via symlink/);

        const brokenSymCoverage = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: 'broken-cov',
                },
            },
            baseFiles,
        );
        fs.symlinkSync(path.join(outside, 'does-not-exist'), path.join(brokenSymCoverage, 'broken-cov'));
        expect(() => loadConfig(brokenSymCoverage)).toThrow(/broken symlink/);

        const rootDotSymCoverage = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: 'cov',
                },
            },
            baseFiles,
        );
        fs.symlinkSync('.', path.join(rootDotSymCoverage, 'cov'));
        expect(() => loadConfig(rootDotSymCoverage)).toThrow(/resolves to the project root via symlink/);

        const rootParentSymCoverage = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: 'sub/link',
                },
            },
            baseFiles,
        );
        fs.mkdirSync(path.join(rootParentSymCoverage, 'sub'), {
            recursive: true,
        });
        fs.symlinkSync('..', path.join(rootParentSymCoverage, 'sub', 'link'));
        expect(() => loadConfig(rootParentSymCoverage)).toThrow(/resolves to the project root via symlink/);
    });

    it.each([
        '',
        '   ',
        '.',
        './',
    ])('rejects blank and project-root coverageDir value %j', (badDir) => {
        const cwd = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    coverageDir: badDir,
                },
            },
            {
                'src/index.ts': 'export {};\n',
                'tsconfig.json': '{}',
            },
        );
        expect(() => loadConfig(cwd)).toThrow(ConfigError);
    });

    it('rejects non-string or missing tsconfig or tsconfig pointing at a directory', () => {
        const missingTsconfig = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                },
            },
            {
                'src/index.ts': 'export {};\n',
            },
        );
        expect(() => loadConfig(missingTsconfig)).toThrow(/tsconfig file "tsconfig.json" does not exist/);

        const dirTsconfig = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    tsconfig: 'src',
                },
            },
            {
                'src/index.ts': 'export {};\n',
            },
        );
        expect(() => loadConfig(dirTsconfig)).toThrow(/tsconfig file "src" does not exist/);

        const badTypeTsconfig = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    tsconfig: 42,
                },
            },
            {
                'src/index.ts': 'export {};\n',
            },
        );
        expect(() => loadConfig(badTypeTsconfig)).toThrow(/"tsconfig" must be a non-empty string/);
    });

    it('validates preset values', () => {
        const validNode = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    preset: 'node',
                },
            },
            {
                'src/index.ts': 'export {};\n',
                'tsconfig.json': '{}',
            },
        );
        expect(loadConfig(validNode).preset).toBe('node');

        const invalidPreset = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    preset: 'vue',
                },
            },
            {
                'src/index.ts': 'export {};\n',
                'tsconfig.json': '{}',
            },
        );
        expect(() => loadConfig(invalidPreset)).toThrow(/"preset" must be "node" or "react"/);
    });

    it('validates allowNetworkHosts as an array of non-empty strings', () => {
        const baseFiles = {
            'src/index.ts': 'export {};\n',
            'tsconfig.json': '{}',
        };

        const nonArray = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    allowNetworkHosts: 'localhost',
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(nonArray)).toThrow(/"allowNetworkHosts" must be an array/);

        const blankHost = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    allowNetworkHosts: [
                        '   ',
                    ],
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(blankHost)).toThrow(/every entry in "allowNetworkHosts" must be a non-empty string/);
    });

    it.each([
        '',
        '   ',
        '/abs/*.ts',
        '\\win\\*.ts',
        'src/',
        'src\\',
    ])('rejects invalid perFileIgnores glob %j', (badGlob) => {
        const cwd = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    perFileIgnores: {
                        [badGlob]: [
                            'no-console',
                        ],
                    },
                },
            },
            {
                'src/index.ts': 'export {};\n',
                'tsconfig.json': '{}',
            },
        );
        expect(() => loadConfig(cwd)).toThrow(/invalid glob/);
    });

    it('validates perFileIgnores shape and rule arrays', () => {
        const baseFiles = {
            'src/index.ts': 'export {};\n',
            'tsconfig.json': '{}',
        };

        const nonObject = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    perFileIgnores: 'bad',
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(nonObject)).toThrow(/"perFileIgnores" must be an object/);

        const emptyRules = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    perFileIgnores: {
                        'src/*.ts': [],
                    },
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(emptyRules)).toThrow(/must be a non-empty array/);

        const blankRule = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    perFileIgnores: {
                        'src/*.ts': [
                            '',
                        ],
                    },
                },
            },
            baseFiles,
        );
        expect(() => loadConfig(blankRule)).toThrow(/must be a non-empty string/);
    });

    it.each([
        true,
        false,
        '80',
        null,
        -0.1,
        100.1,
    ])('rejects invalid mutateFailUnder value %j in package.json', (badValue) => {
        const cwd = createTempProject(
            {
                'max-lint': {
                    paths: [
                        'src',
                    ],
                    mutateFailUnder: badValue,
                },
            },
            {
                'src/index.ts': 'export {};\n',
                'tsconfig.json': '{}',
            },
        );
        expect(() => loadConfig(cwd)).toThrow(ConfigError);
        expect(() => loadConfig(cwd)).toThrow(/"mutateFailUnder" must be a finite number between 0 and 100/);
    });
});

describe('validateFailUnder', () => {
    it.each([
        0,
        50,
        99.5,
        100,
    ])('accepts valid threshold %p', (score) => {
        expect(validateFailUnder(score, '"--fail-under"')).toBe(score);
    });

    it.each([
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -1,
        101,
        true,
        false,
        '100',
        null,
        undefined,
        {},
    ])('rejects invalid threshold %p', (badValue) => {
        expect(() => validateFailUnder(badValue, '"--fail-under"')).toThrow(ConfigError);
        expect(() => validateFailUnder(badValue, '"--fail-under"')).toThrow(
            /"--fail-under" must be a finite number between 0 and 100/,
        );
    });
});

describe('validateTestConfig', () => {
    it('passes when both testPaths and coverageSource are non-empty', () => {
        expect(() => validateTestConfig(makeConfig())).not.toThrow();
    });

    it('throws ConfigError when testPaths is empty', () => {
        expect(() => validateTestConfig(makeConfig({
            testPaths: [],
        }))).toThrow(/testPaths/);
    });

    it('throws ConfigError when coverageSource is empty', () => {
        expect(() => validateTestConfig(makeConfig({
            coverageSource: [],
        }))).toThrow(/coverageSource/);
    });
});

describe('validateTsconfig', () => {
    const lockedFlags = [
        'strict',
        'noImplicitAny',
        'strictNullChecks',
        'noImplicitReturns',
    ] as const;

    it('accepts JSONC comments and locks omitted strictness flags to true', () => {
        const cwd = createTempProject(undefined, {
            'tsconfig.json': [
                '{',
                '  // Comment-bearing JSONC tsconfig',
                '  "compilerOptions": {',
                '    "target": "ES2022",',
                '  },',
                '}',
            ].join('\n'),
        });

        const parsed = validateTsconfig(cwd, 'tsconfig.json');

        expect(parsed.options.strict).toBe(true);
        expect(parsed.options.noImplicitAny).toBe(true);
        expect(parsed.options.strictNullChecks).toBe(true);
        expect(parsed.options.noImplicitReturns).toBe(true);
    });

    it.each(lockedFlags)(
        'rejects direct "%s": false in tsconfig',
        (flag) => {
            const cwd = createTempProject(undefined, {
                'tsconfig.json': JSON.stringify({
                    compilerOptions: {
                        [flag]: false,
                    },
                }),
            });

            expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(ConfigError);
            expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(new RegExp(`"${flag}: false"`));
            expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(/remove .* or set it to true/);
        },
    );

    it.each(lockedFlags)(
        'rejects "%s": false inherited through relative extends even if child re-enables it',
        (flag) => {
            const cwd = createTempProject(undefined, {
                'tsconfig.base.json': JSON.stringify({
                    compilerOptions: {
                        [flag]: false,
                    },
                }),
                'tsconfig.json': JSON.stringify({
                    extends: './tsconfig.base',
                    compilerOptions: {
                        [flag]: true,
                    },
                }),
            });

            expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(ConfigError);
            expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(/tsconfig\.base\.json/);
            expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(new RegExp(`"${flag}: false"`));
        },
    );

    it('walks array extends, diamond inheritance, extensionless extends, and parent-dir extends', () => {
        const cwd = createTempProject(undefined, {
            'shared.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                },
            }),
            'base-a.json': JSON.stringify({
                extends: './shared',
            }),
            'base-b.json': JSON.stringify({
                extends: './shared',
                compilerOptions: {
                    noImplicitReturns: true,
                },
            }),
            'sub/tsconfig.json': JSON.stringify({
                extends: [
                    '../base-a.json',
                    '../base-b.json',
                ],
            }),
        });

        const parsed = validateTsconfig(path.join(cwd, 'sub'), 'tsconfig.json');
        expect(parsed.options.strict).toBe(true);

        fs.writeFileSync(
            path.join(cwd, 'base-b.json'),
            JSON.stringify({
                extends: './shared',
                compilerOptions: {
                    noImplicitReturns: false,
                },
            }),
            'utf8',
        );

        expect(() => validateTsconfig(path.join(cwd, 'sub'), 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(path.join(cwd, 'sub'), 'tsconfig.json')).toThrow(/base-b\.json/);
    });

    it('rejects locked flag disabled in node_modules package with both main index.js and tsconfig.json', () => {
        const cwd = createTempProject(undefined, {
            'node_modules/pkg-with-main/package.json': JSON.stringify({
                name: 'pkg-with-main',
                main: 'index.js',
            }),
            'node_modules/pkg-with-main/index.js': 'module.exports = {};\n',
            'node_modules/pkg-with-main/tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strictNullChecks: false,
                },
            }),
            'tsconfig.json': JSON.stringify({
                extends: 'pkg-with-main',
            }),
        });

        expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(/strictNullChecks: false/);
    });

    it('rejects locked flag disabled in node_modules package using package.json tsconfig field', () => {
        const cwd = createTempProject(undefined, {
            'node_modules/pkg-custom-tsconfig/package.json': JSON.stringify({
                name: 'pkg-custom-tsconfig',
                tsconfig: './custom.json',
            }),
            'node_modules/pkg-custom-tsconfig/custom.json': JSON.stringify({
                compilerOptions: {
                    noImplicitAny: false,
                },
            }),
            'tsconfig.json': JSON.stringify({
                extends: 'pkg-custom-tsconfig',
            }),
        });

        expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(/noImplicitAny: false/);
    });

    it('rejects locked flag disabled via relative directory extends ".." alongside index.js', () => {
        const cwd = createTempProject(undefined, {
            'index.js': 'module.exports = {};\n',
            'tsconfig.json': JSON.stringify({
                compilerOptions: {
                    noImplicitReturns: false,
                },
            }),
            'sub/tsconfig.json': JSON.stringify({
                extends: '..',
            }),
        });

        expect(() => validateTsconfig(path.join(cwd, 'sub'), 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(path.join(cwd, 'sub'), 'tsconfig.json')).toThrow(/noImplicitReturns: false/);
    });

    it('enforces containment on direct validateTsconfig calls', () => {
        const outside = createTempDir('max-lint-ts-outside-');
        fs.writeFileSync(path.join(outside, 'outside.json'), '{}', 'utf8');

        const cwd = createTempProject(undefined, {
            'tsconfig.json': '{}',
        });
        fs.symlinkSync(path.join(outside, 'outside.json'), path.join(cwd, 'link.json'));

        expect(() => validateTsconfig(cwd, '../outside.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(cwd, path.join(outside, 'outside.json'))).toThrow(ConfigError);
        expect(() => validateTsconfig(cwd, 'link.json')).toThrow(/via symlink/);
        expect(() => validateTsconfig(path.join(cwd, 'missing-dir'), 'tsconfig.json')).toThrow(/does not exist/);
    });

    it('rejects locked flags disabled inside duplicate compilerOptions blocks directly or via extends', () => {
        const dupText = [
            '{',
            '  "compilerOptions": { "strict": false },',
            '  "compilerOptions": { "target": "ES2022" }',
            '}',
        ].join('\n');

        const directCwd = createTempProject(undefined, {
            'tsconfig.json': dupText,
        });
        expect(() => validateTsconfig(directCwd, 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(directCwd, 'tsconfig.json')).toThrow(/"strict: false"/);

        const extendedCwd = createTempProject(undefined, {
            'tsconfig.base.json': dupText,
            'tsconfig.json': JSON.stringify({
                extends: './tsconfig.base.json',
            }),
        });
        expect(() => validateTsconfig(extendedCwd, 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(extendedCwd, 'tsconfig.json')).toThrow(/tsconfig\.base\.json/);
        expect(() => validateTsconfig(extendedCwd, 'tsconfig.json')).toThrow(/"strict: false"/);

        const dupFlagCwd = createTempProject(undefined, {
            'tsconfig.json': '{ "compilerOptions": { "noImplicitAny": false, "noImplicitAny": true } }',
        });
        expect(() => validateTsconfig(dupFlagCwd, 'tsconfig.json')).toThrow(/"noImplicitAny: false"/);
    });

    it('rejects unreadable, syntactically invalid, and circular tsconfigs', () => {
        const cwd = createTempProject(undefined, {
            'bad-json.json': '{ "compilerOptions": ',
            'bad-option.json': JSON.stringify({
                compilerOptions: {
                    target: 'ES9999',
                },
            }),
            'cycle-a.json': JSON.stringify({
                extends: './cycle-b.json',
            }),
            'cycle-b.json': JSON.stringify({
                extends: './cycle-a.json',
            }),
        });

        expect(() => validateTsconfig(cwd, 'missing.json')).toThrow(/failed to read tsconfig/);
        expect(() => validateTsconfig(cwd, 'bad-json.json')).toThrow(/invalid tsconfig/);
        expect(() => validateTsconfig(cwd, 'bad-option.json')).toThrow(/invalid tsconfig/);
        expect(() => validateTsconfig(cwd, 'cycle-a.json')).toThrow(/invalid tsconfig/);
    });

    it.each([
        [
            undefined,
            /failed to read tsconfig/,
        ],
        [
            '{ bad',
            /failed to parse tsconfig/,
        ],
        [
            '[]',
            /config must be a JSON object/,
        ],
    ] as const)('fails closed when second tsconfig read returns %j', (injected, expected) => {
        const cwd = createTempProject(undefined, {
            'valid.json': JSON.stringify({
                compilerOptions: {
                    strict: true,
                },
            }),
        });
        const realReadFile = ts.sys.readFile.bind(ts.sys);
        const validPath = fs.realpathSync(path.join(cwd, 'valid.json'));
        let reads = 0;
        const readSpy = jest.spyOn(ts.sys, 'readFile').mockImplementation((filePath, encoding) => {
            if (filePath === validPath) {
                reads += 1;
                if (reads > 1) {
                    return injected;
                }
            }
            return realReadFile(filePath, encoding);
        });
        try {
            expect(() => validateTsconfig(cwd, 'valid.json')).toThrow(expected);
        } finally {
            readSpy.mockRestore();
        }
    });
});
