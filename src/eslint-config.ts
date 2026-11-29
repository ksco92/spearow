import {
    createRequire,
} from 'node:module';
import * as path from 'node:path';

import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import * as tsParser from '@typescript-eslint/parser';
import type {
    ESLint,
    Linter,
} from 'eslint';
import {
    createTypeScriptImportResolver,
} from 'eslint-import-resolver-typescript';
import * as importX from 'eslint-plugin-import-x';
import jestPlugin from 'eslint-plugin-jest';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

import type {
    MaxLintConfig,
} from './config';

interface EslintReactPlugin extends ESLint.Plugin {
    configs: {
        'recommended-typescript': Linter.Config;
    };
}

type ImportEsm = (specifier: string) => Promise<unknown>;

const IMPORT_ESM_PATH = path.resolve(__dirname, '..', 'bin', 'import-esm.js');
const moduleRequire = createRequire(__filename);

async function importEsmPlugin<T>(specifier: string): Promise<T> {
    // Use an untranspiled JS shim so dynamic import() survives CommonJS compilation on Node 22+.
    const importEsm = moduleRequire(IMPORT_ESM_PATH) as ImportEsm;
    const mod = (await importEsm(specifier)) as {
        default: T;
    };
    return mod.default;
}

const BASE_IGNORES = [
    'node_modules/**',
    'cdk.out/**',
    '.cdk.staging/**',
    '**/*.d.ts',
    '**/*.js',
    '**/*.mjs',
    '**/*.cjs',
    'coverage/**',
    'dist/**',
    'build/**',
];

const BASE_STYLE_RULES: Linter.RulesRecord = {
    ...js.configs.recommended.rules,
    'comma-dangle': [
        'error',
        'always-multiline',
    ],
    indent: [
        'error',
        4,
        {
            SwitchCase: 1,
        },
    ],
    quotes: [
        'error',
        'single',
        {
            avoidEscape: true,
        },
    ],
    'quote-props': [
        'error',
        'as-needed',
    ],
    'array-bracket-newline': [
        'error',
        {
            minItems: 1,
        },
    ],
    'array-element-newline': [
        'error',
        {
            minItems: 2,
        },
    ],
    'object-curly-newline': [
        'error',
        {
            minProperties: 1,
        },
    ],
    'object-property-newline': [
        'error',
        {
            allowAllPropertiesOnSameLine: false,
        },
    ],
    'max-depth': [
        'error',
        4,
    ],
    'no-warning-comments': [
        'error',
        {
            terms: [
                'todo',
                'fixme',
                'xxx',
                'hack',
            ],
            location: 'start',
        },
    ],
};

const PUBLIC_CALLABLE_CONTEXTS = [
    'ExportNamedDeclaration > FunctionDeclaration',
    'ExportDefaultDeclaration > FunctionDeclaration',
    'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > ArrowFunctionExpression',
    'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > FunctionExpression',
    'ExportDefaultDeclaration > ArrowFunctionExpression',
    'ExportDefaultDeclaration > FunctionExpression',
    'ExportNamedDeclaration > ClassDeclaration > ClassBody > MethodDefinition[accessibility!="private"]',
    'ExportDefaultDeclaration > ClassDeclaration > ClassBody > MethodDefinition[accessibility!="private"]',
];

const TS_FILES = [
    '**/*.ts',
    '**/*.tsx',
];

const IMPORT_EXTENSIONS = [
    '.ts',
    '.tsx',
    '.js',
    '.jsx',
];

const IMPORT_ORDER_GROUPS = [
    'builtin',
    'external',
    'internal',
    [
        'parent',
        'sibling',
        'index',
    ],
];

const REACT_IMPORT_PATH_GROUPS = [
    {
        pattern: '{react,react-*,react-*/**}',
        group: 'external',
        position: 'before',
    },
];

const TS_CORE_RULES: Linter.RulesRecord = {
    ...(tsPlugin.configs['flat/eslint-recommended'].rules as Linter.RulesRecord),
    ...(tsPlugin.configs.recommended.rules as Linter.RulesRecord),
    '@typescript-eslint/no-unused-vars': [
        'error',
        {
            argsIgnorePattern: '^_',
            varsIgnorePattern: '^_',
            caughtErrorsIgnorePattern: '^_',
        },
    ],
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-misused-promises': 'error',
    '@typescript-eslint/explicit-module-boundary-types': 'error',
    'import-x/no-cycle': 'error',
    'import-x/no-duplicates': 'error',
};

const JSDOC_RULES: Linter.RulesRecord = {
    'jsdoc/require-jsdoc': [
        'error',
        {
            publicOnly: true,
            require: {
                FunctionDeclaration: true,
                MethodDefinition: true,
                ClassDeclaration: true,
                ArrowFunctionExpression: true,
                FunctionExpression: true,
            },
            contexts: [
                'TSInterfaceDeclaration',
                'TSTypeAliasDeclaration',
                'TSEnumDeclaration',
            ],
            checkConstructors: false,
        },
    ],
    'jsdoc/require-param': [
        'error',
        {
            checkConstructors: false,
            checkSetters: false,
            exemptedBy: [
                'internal',
                'inheritdoc',
            ],
            contexts: PUBLIC_CALLABLE_CONTEXTS,
        },
    ],
    'jsdoc/require-param-description': 'error',
    'jsdoc/require-returns': [
        'error',
        {
            checkGetters: false,
            exemptedBy: [
                'internal',
                'inheritdoc',
            ],
            contexts: PUBLIC_CALLABLE_CONTEXTS,
        },
    ],
    'jsdoc/require-returns-description': 'error',
    'jsdoc/no-types': 'error',
    'jsdoc/check-param-names': 'error',
    'jsdoc/check-tag-names': 'error',
};

function buildBaseConfig(baseGlobals: Linter.Globals): Linter.Config {
    return {
        linterOptions: {
            reportUnusedDisableDirectives: 'error',
        },
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: baseGlobals,
        },
        rules: BASE_STYLE_RULES,
    };
}

function buildTypeScriptConfig(
    tsconfigPath: string,
    cwd: string,
    isReact: boolean,
    jsdocPlugin: ESLint.Plugin,
): Linter.Config {
    const orderOptions = {
        'newlines-between': 'always',
        groups: IMPORT_ORDER_GROUPS,
        ...(isReact
            ? {
                pathGroups: REACT_IMPORT_PATH_GROUPS,
                pathGroupsExcludedImportTypes: [
                    'builtin',
                ],
            }
            : {}),
    };

    return {
        files: TS_FILES,
        languageOptions: {
            parser: tsParser,
            parserOptions: {
                project: tsconfigPath,
                tsconfigRootDir: cwd,
                disallowAutomaticSingleRunInference: true,
                ecmaVersion: 'latest',
                sourceType: 'module',
                ...(isReact ? {
                    ecmaFeatures: {
                        jsx: true,
                    },
                } : {}),
            },
        },
        plugins: {
            '@typescript-eslint': tsPlugin as unknown as ESLint.Plugin,
            jsdoc: jsdocPlugin,
            'import-x': importX as unknown as ESLint.Plugin,
        },
        settings: {
            'import-x/extensions': IMPORT_EXTENSIONS,
            'import-x/resolver-next': [
                createTypeScriptImportResolver({
                    project: tsconfigPath,
                    alwaysTryTypes: true,
                }),
            ],
        },
        rules: {
            ...TS_CORE_RULES,
            'import-x/order': [
                'error',
                orderOptions,
            ],
            ...JSDOC_RULES,
        },
    };
}

function buildReactConfig(eslintReact: EslintReactPlugin): Linter.Config {
    return {
        files: TS_FILES,
        plugins: {
            '@eslint-react': eslintReact,
            'react-hooks': reactHooks as unknown as ESLint.Plugin,
        },
        rules: {
            ...eslintReact.configs['recommended-typescript'].rules,
            '@eslint-react/rules-of-hooks': 'off',
            '@eslint-react/exhaustive-deps': 'off',
            '@eslint-react/no-class-component': 'error',
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'error',
        },
    };
}

function buildTestConfig(config: MaxLintConfig, baseGlobals: Linter.Globals): Linter.Config {
    return {
        files: [
            '**/*.test.ts',
            '**/*.test.tsx',
        ],
        languageOptions: {
            globals: {
                ...baseGlobals,
                ...globals.jest,
            },
        },
        plugins: {
            jest: jestPlugin as unknown as ESLint.Plugin,
        },
        rules: {
            ...jestPlugin.configs['flat/recommended'].rules,
            'no-warning-comments': 'off',
            'jsdoc/require-jsdoc': 'off',
            'jsdoc/require-param': 'off',
            'jsdoc/require-returns': 'off',
            '@typescript-eslint/explicit-module-boundary-types': 'off',
            'jest/expect-expect': [
                'error',
                {
                    assertFunctionNames: [
                        'expect',
                        ...config.assertFunctions,
                    ],
                },
            ],
        },
    };
}

/**
 * Build the bundled ESLint 10 flat configuration for a project.
 *
 * @param config - Validated max-lint configuration.
 * @param cwd - Project root directory used to resolve tsconfig and relative globs.
 * @returns Ordered flat-config array ready for `ESLint`'s `overrideConfig`.
 */
export async function buildEslintConfig(
    config: MaxLintConfig,
    cwd: string,
): Promise<Linter.Config[]> {
    const isReact = config.preset === 'react';
    const tsconfigPath = path.resolve(cwd, config.tsconfig);
    const jsdocPlugin = await importEsmPlugin<ESLint.Plugin>('eslint-plugin-jsdoc');
    const baseGlobals: Linter.Globals = {
        ...globals.node,
        ...(isReact ? globals.browser : {}),
    };

    const configs: Linter.Config[] = [
        {
            ignores: [
                ...BASE_IGNORES,
                ...config.exclude,
            ],
        },
        buildBaseConfig(baseGlobals),
        buildTypeScriptConfig(tsconfigPath, cwd, isReact, jsdocPlugin),
    ];

    if (isReact) {
        const eslintReact = await importEsmPlugin<EslintReactPlugin>('@eslint-react/eslint-plugin');
        configs.push(buildReactConfig(eslintReact));
    }

    configs.push(buildTestConfig(config, baseGlobals));

    for (const [
        glob,
        ruleIds,
    ] of Object.entries(config.perFileIgnores)) {
        configs.push({
            files: [
                glob,
            ],
            rules: Object.fromEntries(ruleIds.map((rule) => [
                rule,
                'off',
            ])),
        });
    }

    return configs;
}
