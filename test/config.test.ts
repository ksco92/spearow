import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    ConfigError,
    LOCKED_TSCONFIG_FLAGS,
    loadConfig,
    validateTestConfig,
    validateTsconfig,
} from '../src/config';

const tempDirs: string[] = [];

function createTempProject(
    pkgContent: unknown,
    files: Record<string, string> = {},
): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-lint-config-'));
    tempDirs.push(dir);

    if (pkgContent !== undefined) {
        const serialized = typeof pkgContent === 'string'
            ? pkgContent
            : JSON.stringify(pkgContent, null, 2);
        fs.writeFileSync(path.join(dir, 'package.json'), serialized, 'utf8');
    }

    for (const [
        relPath,
        content,
    ] of Object.entries(files)) {
        const fullPath = path.join(dir, relPath);
        fs.mkdirSync(path.dirname(fullPath), {
            recursive: true,
        });
        fs.writeFileSync(fullPath, content, 'utf8');
    }

    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir !== undefined) {
            fs.rmSync(dir, {
                recursive: true,
                force: true,
            });
        }
    }
});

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
            perFileIgnores: {},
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
                    perFileIgnores: {
                        'src/legacy/*.ts': [
                            'no-console',
                        ],
                    },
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
            perFileIgnores: {
                'src/legacy/*.ts': [
                    'no-console',
                ],
            },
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

    it('validates coverageDir against blank, absolute, root, and parent traversal paths', () => {
        const baseFiles = {
            'src/index.ts': 'export {};\n',
            'tsconfig.json': '{}',
        };

        for (const badDir of [
            '',
            '   ',
            '/tmp/coverage',
            '../coverage',
            'sub/../../outside',
            '.',
            './',
        ]) {
            const cwd = createTempProject(
                {
                    'max-lint': {
                        paths: [
                            'src',
                        ],
                        coverageDir: badDir,
                    },
                },
                baseFiles,
            );
            expect(() => loadConfig(cwd)).toThrow(ConfigError);
        }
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

    it('validates perFileIgnores shape, globs, and rule arrays', () => {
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

        for (const badGlob of [
            '',
            '   ',
            '/abs/*.ts',
            '\\win\\*.ts',
            'src/',
            'src\\',
        ]) {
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
                baseFiles,
            );
            expect(() => loadConfig(cwd)).toThrow(/invalid glob/);
        }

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
});

describe('validateTestConfig', () => {
    const baseConfig = {
        paths: [
            'src',
        ],
        testPaths: [
            'test',
        ],
        coverageSource: [
            'src',
        ],
        coverageOmit: [],
        coverageDir: 'coverage',
        exclude: [],
        tsconfig: 'tsconfig.json',
        preset: 'node' as const,
        assertFunctions: [],
        perFileIgnores: {},
    };

    it('passes when both testPaths and coverageSource are non-empty', () => {
        expect(() => validateTestConfig(baseConfig)).not.toThrow();
    });

    it('throws ConfigError when testPaths is empty', () => {
        expect(() => validateTestConfig({
            ...baseConfig,
            testPaths: [],
        })).toThrow(/testPaths/);
    });

    it('throws ConfigError when coverageSource is empty', () => {
        expect(() => validateTestConfig({
            ...baseConfig,
            coverageSource: [],
        })).toThrow(/coverageSource/);
    });
});

describe('validateTsconfig', () => {
    const lockedFlags = [
        'strict',
        'noImplicitAny',
        'strictNullChecks',
        'noImplicitReturns',
    ] as const;

    it('exports all four locked tsconfig flags', () => {
        expect(LOCKED_TSCONFIG_FLAGS).toEqual([
            'strict',
            'noImplicitAny',
            'strictNullChecks',
            'noImplicitReturns',
        ]);
    });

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

    it('walks package extends resolved via node_modules', () => {
        const cwd = createTempProject(undefined, {
            'node_modules/fake-tsconfig/tsconfig.json': JSON.stringify({
                compilerOptions: {
                    strictNullChecks: false,
                },
            }),
            'tsconfig.json': JSON.stringify({
                extends: 'fake-tsconfig',
            }),
        });

        expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(ConfigError);
        expect(() => validateTsconfig(cwd, 'tsconfig.json')).toThrow(/strictNullChecks: false/);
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
        expect(() => validateTsconfig(cwd, 'bad-json.json')).toThrow(/failed to read tsconfig/);
        expect(() => validateTsconfig(cwd, 'bad-option.json')).toThrow(/invalid tsconfig/);
        expect(() => validateTsconfig(cwd, 'cycle-a.json')).toThrow(/invalid tsconfig/);
    });
});
