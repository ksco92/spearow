import type {
    Rule,
    SourceCode,
} from 'eslint';

import {
    type AstNode,
    type CommentLike,
    collectCodeLines,
    collectExcludedRanges,
    collectExportedNames,
    countFunctionCodeLines,
    getCommentProseLines,
    isJsDocComment,
} from './ast';

const MIN_NON_BLANK_LINES = 20;
const MAX_COMMENT_RATIO_PERCENT = 40;
const MAX_JSDOC_PROSE_LINES = 4;

const ABSENCE_PATTERNS: RegExp[] = [
    /@(?:throws|exception)\b(?:\s*\{[^{}]*\})?\s*(?:[-:]\s*)?(?:(?:none|nothing|never|n\/a)\.?\s*$|does\s+not\s+throw\b|never\s+throws?\b)/i,
    /@(?:throws|exception)\s*\{\s*(?:never|none|nothing|n\/a)\s*\}/i,
    /\b(?:panics|throws|raises)\s*:\s*(?:none|nothing|never|n\/a)\b/i,
];

function isExportedDeclaration(node: AstNode): boolean {
    const parentType = node.parent?.type;
    return parentType === 'ExportNamedDeclaration' || parentType === 'ExportDefaultDeclaration';
}

function isNamedExported(node: AstNode, exportedNames: Set<string>): boolean {
    return node.id?.type === 'Identifier' && typeof node.id.name === 'string' && exportedNames.has(node.id.name);
}

function isClassExported(classNode: AstNode | null | undefined, exportedNames: Set<string>): boolean {
    if (!classNode) {
        return false;
    }
    if (
        isExportedDeclaration(classNode) ||
        (classNode.parent?.type === 'Program' && isNamedExported(classNode, exportedNames))
    ) {
        return true;
    }
    if (classNode.type === 'ClassExpression' && classNode.parent?.type === 'VariableDeclarator') {
        const decl = classNode.parent.parent;
        if (decl && isExportedDeclaration(decl)) {
            return true;
        }
        return decl?.parent?.type === 'Program' && isNamedExported(classNode.parent, exportedNames);
    }
    return false;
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

function resolveCallableTarget(
    node: AstNode,
    exportedNames: Set<string>,
): {
    target: AstNode;
    isUnexportedHelper: boolean;
} | null {
    if (node.type === 'FunctionDeclaration') {
        const exported = isExportedDeclaration(node) ||
            (node.parent?.type === 'Program' && isNamedExported(node, exportedNames));
        return {
            target: isExportedDeclaration(node) && node.parent ? node.parent : node,
            isUnexportedHelper: !exported,
        };
    }

    const parent = node.parent;
    if (node.type === 'MethodDefinition' || (parent?.type === 'PropertyDefinition' && parent.value === node)) {
        const member = node.type === 'MethodDefinition' ? node : parent as AstNode;
        const classNode = member.parent?.parent;
        const isPrivate = member.accessibility === 'private' || (member.key as AstNode | undefined)?.type === 'PrivateIdentifier';
        return {
            target: member,
            isUnexportedHelper: Boolean(isPrivate) || !isClassExported(classNode, exportedNames),
        };
    }

    if (!parent) {
        return null;
    }
    if (
        (parent.type === 'ExportDefaultDeclaration' && parent.declaration === node) ||
        (parent.type === 'Property' && parent.value === node)
    ) {
        return {
            target: parent,
            isUnexportedHelper: false,
        };
    }

    const declaration = parent.parent;
    if (
        parent.type !== 'VariableDeclarator' ||
        !declaration ||
        declaration.type !== 'VariableDeclaration' ||
        !declaration.declarations ||
        declaration.declarations[0] !== parent
    ) {
        return null;
    }

    const exported = isExportedDeclaration(declaration) ||
        (declaration.parent?.type === 'Program' && isNamedExported(parent, exportedNames));
    return {
        target: isExportedDeclaration(declaration) && declaration.parent ? declaration.parent : declaration,
        isUnexportedHelper: !exported,
    };
}

/**
 * Rule rejecting files whose pure comment and JSDoc prose lines exceed the configured share of non-blank lines.
 */
export const maxCommentRatioRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: `Limit pure comment and JSDoc prose lines to ${MAX_COMMENT_RATIO_PERCENT}% of non-blank lines (minimum ${MIN_NON_BLANK_LINES} non-blank lines).`,
        },
        schema: [],
        messages: {
            tooManyComments: `Comment and JSDoc prose lines ({{comments}}/{{total}}, {{percent}}%) exceed ${MAX_COMMENT_RATIO_PERCENT}% of non-blank lines.`,
        },
    },
    /**
     * Create listeners enforcing the comment-ratio limit for the current file.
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

                const excludedRanges: [number, number][] = [];
                collectExcludedRanges(sourceCode, node as unknown as AstNode, excludedRanges, false);
                const codeLines = collectCodeLines(sourceCode, sourceCode.ast.tokens, excludedRanges);

                const commentLines = new Set<number>();
                for (const comment of sourceCode.getAllComments() as CommentLike[]) {
                    for (const line of getCommentProseLines(comment)) {
                        if (!codeLines.has(line)) {
                            commentLines.add(line);
                        }
                    }
                }

                if (commentLines.size * 100 > nonBlankLines * MAX_COMMENT_RATIO_PERCENT) {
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
 * Rule capping function/method JSDoc prose lines and keeping unexported helper prose within its body length.
 */
export const maxJsDocProseRule: Rule.RuleModule = {
    meta: {
        type: 'suggestion',
        docs: {
            description: `Cap function and method JSDoc prose at ${MAX_JSDOC_PROSE_LINES} lines and keep unexported helper prose within its body length.`,
        },
        schema: [],
        messages: {
            tooLong: `JSDoc prose has {{prose}} lines, exceeding the maximum of ${MAX_JSDOC_PROSE_LINES} lines.`,
            longerThanBody: 'Unexported helper JSDoc prose ({{prose}} lines) exceeds its code body ({{body}} lines).',
        },
    },
    /**
     * Create listeners enforcing JSDoc prose limits for functions and methods.
     */
    create(context) {
        const {
            sourceCode,
        } = context;
        let exportedNames = new Set<string>();

        function check(rawNode: Rule.Node): void {
            const node = rawNode as unknown as AstNode;
            const resolved = resolveCallableTarget(node, exportedNames);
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
                if (fnNode.body) {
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
        }

        return {
            Program(programNode) {
                exportedNames = collectExportedNames(programNode as unknown as AstNode);
            },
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
