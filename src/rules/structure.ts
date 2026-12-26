import type {
    Rule,
    Scope,
    SourceCode,
} from 'eslint';

import {
    type AstNode,
    collectExportedNames,
    countFunctionCodeLines,
} from './ast';

const MAX_FUNCTION_LINES = 60;
const UPPER_SNAKE_PATTERN = /^[A-Z][A-Z0-9_]+$/;
const WRAPPER_CLASS_NAME_PATTERN = /(?:Manager|Helper|Handler|Service)$/;
const FIELD_MEMBER_TYPES = new Set<string>([
    'PropertyDefinition',
    'AccessorProperty',
    'TSAbstractPropertyDefinition',
]);

interface HelperCandidate {
    name: string;
    reportNode: AstNode;
    fnNode: AstNode;
}

function isOneStatementFunction(fnNode: AstNode): boolean {
    const body = fnNode.body as AstNode;
    if (body.type === 'BlockStatement') {
        return (body.body as AstNode[]).length === 1;
    }
    return true;
}

function collectHelperCandidates(program: AstNode): HelperCandidate[] {
    const statements = program.body as AstNode[];
    const candidates: HelperCandidate[] = [];

    for (const stmt of statements) {
        if (
            stmt.type === 'FunctionDeclaration' &&
            stmt.id?.type === 'Identifier' &&
            typeof stmt.id.name === 'string' &&
            isOneStatementFunction(stmt)
        ) {
            candidates.push({
                name: stmt.id.name,
                reportNode: stmt.id,
                fnNode: stmt,
            });
        } else if (stmt.type === 'VariableDeclaration' && stmt.kind === 'const' && stmt.declarations) {
            for (const decl of stmt.declarations) {
                const init = decl.init;
                if (
                    decl.id?.type === 'Identifier' &&
                    typeof decl.id.name === 'string' &&
                    init &&
                    (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression') &&
                    isOneStatementFunction(init)
                ) {
                    candidates.push({
                        name: decl.id.name,
                        reportNode: decl.id,
                        fnNode: init,
                    });
                }
            }
        }
    }

    return candidates;
}

function countExternalReferences(
    variable: Scope.Variable,
    fnNode: AstNode,
    sourceCode: SourceCode,
): number | null {
    if (fnNode.type === 'FunctionExpression' && fnNode.id?.type === 'Identifier' && typeof fnNode.id.name === 'string') {
        const fnScope = sourceCode.getScope(fnNode as unknown as Rule.Node);
        const nameScope = fnScope.upper;
        if (nameScope?.type === 'function-expression-name') {
            const innerVar = nameScope.set.get(fnNode.id.name);
            if (innerVar?.references.some((ref) => !ref.init)) {
                return null;
            }
        }
    }

    const range = fnNode.range;
    let count = 0;
    for (const ref of variable.references) {
        if (ref.init) {
            continue;
        }
        const refRange = ref.identifier.range;
        if (range && refRange && refRange[0] >= range[0] && refRange[1] <= range[1]) {
            return null;
        }
        count += 1;
    }
    return count;
}

/**
 * Rule rejecting functions, methods, and arrow functions whose body exceeds the configured code-line limit.
 */
export const maxFunctionLinesRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: `Limit function, method, and arrow function bodies to ${MAX_FUNCTION_LINES} non-blank, non-comment code lines.`,
        },
        schema: [],
        messages: {
            tooLong: `Function body has {{lines}} code lines, exceeding the maximum of ${MAX_FUNCTION_LINES}.`,
        },
    },
    /**
     * Create listeners enforcing the maximum function body line count.
     */
    create(context) {
        const {
            sourceCode,
        } = context;

        function check(rawNode: Rule.Node): void {
            const node = rawNode as unknown as AstNode;
            const lines = countFunctionCodeLines(sourceCode, node);
            if (lines > MAX_FUNCTION_LINES) {
                context.report({
                    node: rawNode,
                    loc: node.loc.start,
                    messageId: 'tooLong',
                    data: {
                        lines: String(lines),
                    },
                });
            }
        }

        return {
            FunctionDeclaration: check,
            FunctionExpression: check,
            ArrowFunctionExpression: check,
        };
    },
};

/**
 * Rule rejecting unexported top-level non-recursive one-statement helpers referenced at most once.
 */
export const noSingleUseHelperRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: 'Disallow unexported top-level non-recursive one-statement helper functions referenced at most once.',
        },
        schema: [],
        messages: {
            singleUse: 'One-statement helper "{{name}}" is referenced {{count}} time(s); inline it.',
        },
    },
    /**
     * Create listeners detecting single-use top-level one-statement helpers.
     */
    create(context) {
        const {
            sourceCode,
        } = context;
        return {
            'Program:exit'(programNode) {
                const program = programNode as unknown as AstNode;
                const exportedNames = collectExportedNames(program);
                const rootScope = sourceCode.getScope(programNode);
                const moduleScope = rootScope.childScopes.find((child) => child.type === 'module') ?? rootScope;

                for (const candidate of collectHelperCandidates(program)) {
                    if (exportedNames.has(candidate.name)) {
                        continue;
                    }
                    const variable = moduleScope.set.get(candidate.name) as Scope.Variable;
                    const refs = countExternalReferences(variable, candidate.fnNode, sourceCode);
                    if (refs !== null && refs <= 1) {
                        context.report({
                            node: candidate.reportNode as unknown as Rule.Node,
                            messageId: 'singleUse',
                            data: {
                                name: candidate.name,
                                count: String(refs),
                            },
                        });
                    }
                }
            },
        };
    },
};

/**
 * Rule rejecting unexported top-level `const UPPER_SNAKE = OTHER_UPPER_SNAKE` aliases.
 */
export const noConstantAliasRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: 'Disallow unexported top-level bare identifier aliases between UPPER_SNAKE constants.',
        },
        schema: [],
        messages: {
            constantAlias: 'Constant "{{alias}}" only aliases "{{target}}"; use "{{target}}" directly.',
        },
    },
    /**
     * Create listeners detecting top-level UPPER_SNAKE constant aliases.
     */
    create(context) {
        return {
            'Program:exit'(programNode) {
                const program = programNode as unknown as AstNode;
                const exportedNames = collectExportedNames(program);
                const statements = program.body as AstNode[];

                for (const stmt of statements) {
                    if (stmt.type !== 'VariableDeclaration' || stmt.kind !== 'const' || !stmt.declarations) {
                        continue;
                    }
                    for (const decl of stmt.declarations) {
                        if (
                            decl.id?.type !== 'Identifier' ||
                            typeof decl.id.name !== 'string' ||
                            decl.init?.type !== 'Identifier' ||
                            typeof decl.init.name !== 'string'
                        ) {
                            continue;
                        }
                        if (
                            !exportedNames.has(decl.id.name) &&
                            UPPER_SNAKE_PATTERN.test(decl.id.name) &&
                            UPPER_SNAKE_PATTERN.test(decl.init.name)
                        ) {
                            context.report({
                                node: decl.id as unknown as Rule.Node,
                                messageId: 'constantAlias',
                                data: {
                                    alias: decl.id.name,
                                    target: decl.init.name,
                                },
                            });
                        }
                    }
                }
            },
        };
    },
};

/**
 * Rule rejecting stateless `*Manager`/`*Helper`/`*Handler`/`*Service` classes with 1–2 methods.
 */
export const noStatelessWrapperClassRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: 'Disallow stateless *Manager, *Helper, *Handler, and *Service wrapper classes with 1-2 methods.',
        },
        schema: [],
        messages: {
            wrapperClass: 'Class "{{name}}" is a stateless wrapper with {{methods}} method(s); use module functions instead.',
        },
    },
    /**
     * Create listeners detecting stateless wrapper classes with 1-2 methods.
     */
    create(context) {
        function check(rawNode: Rule.Node): void {
            const node = rawNode as unknown as AstNode;
            if (node.superClass) {
                return;
            }
            const idNode = node.id?.type === 'Identifier'
                ? node.id
                : node.type === 'ClassExpression' &&
                  node.parent?.type === 'VariableDeclarator' &&
                  node.parent.id?.type === 'Identifier'
                    ? node.parent.id
                    : null;
            if (!idNode || typeof idNode.name !== 'string' || !WRAPPER_CLASS_NAME_PATTERN.test(idNode.name)) {
                return;
            }

            const body = node.body as AstNode;
            const members = body.body as AstNode[];
            let methodCount = 0;

            for (const member of members) {
                if (FIELD_MEMBER_TYPES.has(member.type)) {
                    return;
                }
                if (member.type === 'MethodDefinition') {
                    if (member.kind === 'constructor') {
                        return;
                    }
                    if ((member.value as AstNode | undefined)?.body === null) {
                        continue;
                    }
                    methodCount += 1;
                }
            }

            if (methodCount >= 1 && methodCount <= 2) {
                context.report({
                    node: idNode as unknown as Rule.Node,
                    messageId: 'wrapperClass',
                    data: {
                        name: idNode.name,
                        methods: String(methodCount),
                    },
                });
            }
        }

        return {
            ClassDeclaration: check,
            ClassExpression: check,
        };
    },
};
