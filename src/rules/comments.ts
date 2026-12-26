import type {
    Rule,
    SourceCode,
} from 'eslint';

import {
    type AstNode,
    type CommentLike,
    countFunctionCodeLines,
    getCommentProseLines,
    isJsDocComment,
} from './ast';

const MIN_NON_BLANK_LINES = 20;
const MAX_JSDOC_PROSE_LINES = 4;

const ABSENCE_PATTERNS: RegExp[] = [
    /@(?:throws|exception)\b(?:\s*\{[^}]*\})?\s*(?:[-:]\s*)?(?:none|nothing|never|n\/a|does\s+not\s+throw|never\s+throws?)\b/i,
    /@(?:throws|exception)\s*\{\s*(?:never|none)\s*\}/i,
    /\b(?:panics|throws|raises)\s*:\s*(?:none|nothing|never|n\/a)\b/i,
];

function isExportedDeclaration(node: AstNode): boolean {
    const parentType = node.parent?.type;
    return parentType === 'ExportNamedDeclaration' || parentType === 'ExportDefaultDeclaration';
}

function getLeadingJsDoc(sourceCode: SourceCode, target: AstNode): CommentLike | null {
    const comments = sourceCode.getCommentsBefore(
        target as Parameters<SourceCode['getCommentsBefore']>[0],
    ) as CommentLike[];
    const last = comments[comments.length - 1];
    if (!last || !isJsDocComment(last)) {
        return null;
    }
    // Reject file headers separated from the declaration by a blank line.
    if (last.loc.end.line < target.loc.start.line - 1) {
        return null;
    }
    return last;
}

function resolveCallableTarget(node: AstNode): {
    target: AstNode;
    isUnexportedHelper: boolean;
} | null {
    if (node.type === 'FunctionDeclaration') {
        const exported = isExportedDeclaration(node);
        return {
            target: exported && node.parent ? node.parent : node,
            isUnexportedHelper: !exported,
        };
    }

    if (node.type === 'MethodDefinition') {
        const classNode = node.parent?.parent;
        const isPrivate = node.accessibility === 'private' || node.key && (node.key as AstNode).type === 'PrivateIdentifier';
        const classExported = classNode ? isExportedDeclaration(classNode) : false;
        return {
            target: node,
            isUnexportedHelper: Boolean(isPrivate) || !classExported,
        };
    }

    const declarator = node.parent;
    const declaration = declarator?.parent;
    if (
        !declarator ||
        declarator.type !== 'VariableDeclarator' ||
        !declaration ||
        declaration.type !== 'VariableDeclaration' ||
        !declaration.declarations ||
        declaration.declarations[0] !== declarator
    ) {
        return null;
    }

    const exported = isExportedDeclaration(declaration);
    return {
        target: exported && declaration.parent ? declaration.parent : declaration,
        isUnexportedHelper: !exported,
    };
}

/**
 * Rule rejecting files where pure comment and JSDoc prose lines exceed 40% of non-blank lines.
 */
export const maxCommentRatioRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: 'Limit pure comment and JSDoc prose lines to 40% of non-blank lines (minimum 20 non-blank lines).',
        },
        schema: [],
        messages: {
            tooManyComments: 'Comment and JSDoc prose lines ({{comments}}/{{total}}, {{percent}}%) exceed 40% of non-blank lines.',
        },
    },
    /**
     * Create listeners enforcing the comment-ratio limit for the current file.
     *
     * @param context - ESLint rule execution context.
     * @returns AST listener map.
     */
    create(context) {
        const {
            sourceCode,
        } = context;
        return {
            'Program:exit'(node) {
                const nonBlankLines = sourceCode.lines.filter((line) => line.trim().length > 0).length;
                if (nonBlankLines < MIN_NON_BLANK_LINES) {
                    return;
                }

                const codeLines = new Set<number>();
                for (const token of sourceCode.ast.tokens) {
                    for (let line = token.loc.start.line; line <= token.loc.end.line; line += 1) {
                        codeLines.add(line);
                    }
                }

                const commentLines = new Set<number>();
                for (const comment of sourceCode.getAllComments() as CommentLike[]) {
                    for (const entry of getCommentProseLines(comment)) {
                        if (!codeLines.has(entry.line)) {
                            commentLines.add(entry.line);
                        }
                    }
                }

                if (commentLines.size * 5 > nonBlankLines * 2) {
                    const percent = Math.round((commentLines.size / nonBlankLines) * 100);
                    context.report({
                        node,
                        loc: {
                            line: 1,
                            column: 0,
                        },
                        messageId: 'tooManyComments',
                        data: {
                            comments: String(commentLines.size),
                            total: String(nonBlankLines),
                            percent: String(percent),
                        },
                    });
                }
            },
        };
    },
};

/**
 * Rule capping function/method JSDoc prose at 4 lines and unexported helper prose at body length.
 */
export const maxJsDocProseRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: 'Cap function and method JSDoc prose at 4 lines and keep unexported helper prose within its body length.',
        },
        schema: [],
        messages: {
            tooLong: 'JSDoc prose has {{prose}} lines, exceeding the maximum of 4 lines.',
            longerThanBody: 'Unexported helper JSDoc prose ({{prose}} lines) exceeds its code body ({{body}} lines).',
        },
    },
    /**
     * Create listeners enforcing JSDoc prose limits for functions and methods.
     *
     * @param context - ESLint rule execution context.
     * @returns AST listener map.
     */
    create(context) {
        const {
            sourceCode,
        } = context;

        function check(rawNode: Rule.Node): void {
            const node = rawNode as unknown as AstNode;
            const resolved = resolveCallableTarget(node);
            if (!resolved) {
                return;
            }

            const jsDoc = getLeadingJsDoc(sourceCode, resolved.target);
            if (!jsDoc) {
                return;
            }

            const proseCount = getCommentProseLines(jsDoc).length;
            if (proseCount > MAX_JSDOC_PROSE_LINES) {
                context.report({
                    loc: jsDoc.loc,
                    messageId: 'tooLong',
                    data: {
                        prose: String(proseCount),
                    },
                });
                return;
            }

            if (resolved.isUnexportedHelper) {
                const fnNode = node.type === 'MethodDefinition'
                    ? (node.value as AstNode)
                    : node;
                const bodyLines = countFunctionCodeLines(sourceCode, fnNode);
                if (proseCount > bodyLines) {
                    context.report({
                        loc: jsDoc.loc,
                        messageId: 'longerThanBody',
                        data: {
                            prose: String(proseCount),
                            body: String(bodyLines),
                        },
                    });
                }
            }
        }

        return {
            FunctionDeclaration: check,
            MethodDefinition: check,
            ArrowFunctionExpression: check,
            FunctionExpression: check,
        };
    },
};

/**
 * Rule rejecting comments or JSDoc that assert nothing is thrown, raised, or panicked.
 */
export const noDocumentedAbsenceRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: 'Disallow comments and JSDoc tags that document absences of thrown errors or panics.',
        },
        schema: [],
        messages: {
            documentedAbsence: 'Remove comment documenting an absence ("{{match}}").',
        },
    },
    /**
     * Create listeners checking every comment token for documented absences.
     *
     * @param context - ESLint rule execution context.
     * @returns AST listener map.
     */
    create(context) {
        const {
            sourceCode,
        } = context;
        return {
            'Program:exit'() {
                for (const comment of sourceCode.getAllComments() as CommentLike[]) {
                    const lines = comment.value.split(/\r?\n/);
                    for (let i = 0; i < lines.length; i += 1) {
                        const raw = lines[i];
                        const text = comment.type === 'Block' && i > 0
                            ? raw.replace(/^\s*\*\s?/, '')
                            : raw;
                        const match = ABSENCE_PATTERNS
                            .map((pattern) => pattern.exec(text))
                            .find((result) => result !== null);
                        if (match) {
                            context.report({
                                loc: {
                                    line: comment.loc.start.line + i,
                                    column: 0,
                                },
                                messageId: 'documentedAbsence',
                                data: {
                                    match: match[0].trim(),
                                },
                            });
                        }
                    }
                }
            },
        };
    },
};
