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

import {
    IGNORED_DIRS,
    type MaxLintConfig,
} from './config';
import {
    maxLintPlugin,
} from './rules';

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
    ...IGNORED_DIRS.map((dir) => `${dir}/**`),
    '**/*.d.ts',
    '**/*.js',
    '**/*.mjs',
    '**/*.cjs',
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
    'no-empty': 'error',
    eqeqeq: [
        'error',
        'always',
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

const TEST_FILES = [
    '**/*.test.ts',
    '**/*.test.tsx',
];

const REACT_RULE_OVERRIDES: Linter.RulesRecord = {
    '@eslint-react/rules-of-hooks': 'off',
    '@eslint-react/exhaustive-deps': 'off',
    '@eslint-react/no-class-component': 'error',
    'react-hooks/rules-of-hooks': 'error',
    'react-hooks/exhaustive-deps': 'error',
};

const TEST_BASE_RULES: Linter.RulesRecord = {
    ...jestPlugin.configs['flat/recommended'].rules,
    'no-warning-comments': 'off',
    'max-lint/max-function-lines': 'off',
    'jsdoc/require-jsdoc': 'off',
    'jsdoc/require-param': 'off',
    'jsdoc/require-returns': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
};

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
    '@typescript-eslint/consistent-type-imports': [
        'error',
        {
            prefer: 'type-imports',
            fixStyle: 'inline-type-imports',
        },
    ],
    '@typescript-eslint/member-ordering': [
        'error',
        {
            default: [
                'constructor',
                'public-method',
                'protected-method',
                'private-method',
            ],
        },
    ],
    'import-x/no-cycle': 'error',
    'import-x/no-duplicates': 'error',
};

const MAX_LINT_RULES: Linter.RulesRecord = {
    'max-lint/max-comment-ratio': 'error',
    'max-lint/max-function-lines': 'error',
    'max-lint/max-jsdoc-prose': 'error',
    'max-lint/no-documented-absence': 'error',
    'max-lint/no-single-use-helper': 'error',
    'max-lint/no-constant-alias': 'error',
    'max-lint/no-stateless-wrapper-class': 'error',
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

const BASE_LINTER_OPTIONS: Linter.LinterOptions = {
    reportUnusedDisableDirectives: 'error',
};

const BASE_LANGUAGE_OPTIONS = {
    ecmaVersion: 'latest' as const,
    sourceType: 'module' as const,
};

const TS_PARSER_OPTIONS_BASE = {
    ...BASE_LANGUAGE_OPTIONS,
    disallowAutomaticSingleRunInference: true,
};

const REACT_ECMA_FEATURES = {
    jsx: true,
};

const STATIC_TS_PLUGINS: Record<string, ESLint.Plugin> = {
    '@typescript-eslint': tsPlugin as unknown as ESLint.Plugin,
    'import-x': importX as unknown as ESLint.Plugin,
    'max-lint': maxLintPlugin,
};

const TEST_PLUGINS: Record<string, ESLint.Plugin> = {
    jest: jestPlugin as unknown as ESLint.Plugin,
};

const BASE_IMPORT_ORDER_OPTIONS = {
    'newlines-between': 'always',
    groups: IMPORT_ORDER_GROUPS,
};

const REACT_IMPORT_ORDER_OPTIONS = {
    ...BASE_IMPORT_ORDER_OPTIONS,
    pathGroups: REACT_IMPORT_PATH_GROUPS,
    pathGroupsExcludedImportTypes: [
        'builtin',
    ],
};

const TS_RULES_BASE: Linter.RulesRecord = {
    ...TS_CORE_RULES,
    ...MAX_LINT_RULES,
    ...JSDOC_RULES,
};

const BASE_CONFIG_BY_PRESET: Record<MaxLintConfig['preset'], Linter.Config> = {
    node: {
        linterOptions: BASE_LINTER_OPTIONS,
        languageOptions: {
            ...BASE_LANGUAGE_OPTIONS,
            globals: globals.node,
        },
        rules: BASE_STYLE_RULES,
    },
    react: {
        linterOptions: BASE_LINTER_OPTIONS,
        languageOptions: {
            ...BASE_LANGUAGE_OPTIONS,
            globals: {
                ...globals.node,
                ...globals.browser,
            },
        },
        rules: BASE_STYLE_RULES,
    },
};

const TEST_CONFIG_STATIC: Linter.Config = {
    files: TEST_FILES,
    plugins: TEST_PLUGINS,
};

const TEST_LANGUAGE_OPTIONS_BY_PRESET: Record<MaxLintConfig['preset'], Linter.LanguageOptions> = {
    node: {
        globals: {
            ...globals.node,
            ...globals.jest,
        },
    },
    react: {
        globals: {
            ...globals.node,
            ...globals.browser,
            ...globals.jest,
        },
    },
};

const REACT_STATIC_PLUGINS: Record<string, ESLint.Plugin> = {
    'react-hooks': reactHooks as unknown as ESLint.Plugin,
};

function buildTypeScriptConfig(
    tsconfigPath: string,
    cwd: string,
    isReact: boolean,
    jsdocPlugin: ESLint.Plugin,
): Linter.Config {
    const resolver = createTypeScriptImportResolver({
        project: tsconfigPath,
        alwaysTryTypes: true,
    });
    return {
        files: TS_FILES,
        languageOptions: {
            parser: tsParser,
            parserOptions: {
                ...TS_PARSER_OPTIONS_BASE,
                project: tsconfigPath,
                tsconfigRootDir: cwd,
                ...(isReact ? {
                    ecmaFeatures: REACT_ECMA_FEATURES,
                } : {}),
            },
        },
        plugins: {
            ...STATIC_TS_PLUGINS,
            jsdoc: jsdocPlugin,
        },
        settings: {
            'import-x/extensions': IMPORT_EXTENSIONS,
            'import-x/resolver-next': [
                resolver,
            ],
        },
        rules: {
            ...TS_RULES_BASE,
            'import-x/order': [
                'error',
                isReact ? REACT_IMPORT_ORDER_OPTIONS : BASE_IMPORT_ORDER_OPTIONS,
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

    const configs: Linter.Config[] = [
        {
            ignores: [
                ...BASE_IGNORES,
                ...config.exclude,
            ],
        },
        BASE_CONFIG_BY_PRESET[config.preset],
        buildTypeScriptConfig(tsconfigPath, cwd, isReact, jsdocPlugin),
    ];

    if (isReact) {
        const eslintReact = await importEsmPlugin<EslintReactPlugin>('@eslint-react/eslint-plugin');
        configs.push({
            files: TS_FILES,
            plugins: {
                ...REACT_STATIC_PLUGINS,
                '@eslint-react': eslintReact,
            },
            rules: {
                ...eslintReact.configs['recommended-typescript'].rules,
                ...REACT_RULE_OVERRIDES,
            },
        });
    }

    configs.push({
        ...TEST_CONFIG_STATIC,
        languageOptions: TEST_LANGUAGE_OPTIONS_BY_PRESET[config.preset],
        rules: {
            ...TEST_BASE_RULES,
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
    });

    configs.push(...Object.entries(config.perFileIgnores).map(([
        glob,
        ruleIds,
    ]) => ({
        files: [
            glob,
        ],
        rules: Object.fromEntries(ruleIds.map((rule) => [
            rule,
            'off' as const,
        ])),
    })));

    return configs;
}
