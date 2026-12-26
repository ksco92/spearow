import type {
    SourceCode,
} from 'eslint';

/**
 * Minimal source location shape attached by ESLint and `@typescript-eslint/parser`.
 */
export interface SourceLocation {
    start: {
        line: number;
        column: number;
    };
    end: {
        line: number;
        column: number;
    };
}

/**
 * Minimal structural AST node shape used by bundled max-lint rules.
 */
export interface AstNode {
    type: string;
    range?: [number, number];
    loc: SourceLocation;
    parent?: AstNode | null;
    id?: AstNode | null;
    name?: string;
    kind?: string;
    body?: AstNode | AstNode[] | null;
    declarations?: AstNode[];
    declaration?: AstNode | null;
    init?: AstNode | null;
    source?: AstNode | null;
    specifiers?: AstNode[];
    local?: AstNode | null;
    superClass?: AstNode | null;
    accessibility?: string;
    [key: string]: unknown;
}

/**
 * Minimal comment token shape returned by ESLint's `SourceCode`.
 */
export interface CommentLike {
    type: 'Line' | 'Block';
    value: string;
    loc: SourceLocation;
}

/**
 * One non-empty comment or JSDoc prose line with its 1-based line number.
 */
export interface ProseLine {
    line: number;
    text: string;
}

const NESTED_SCOPE_TYPES = new Set<string>([
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
    'ClassDeclaration',
    'ClassExpression',
]);

const JSDOC_TAG_PATTERN = /^@[A-Za-z]/;

function collectNestedRanges(
    sourceCode: SourceCode,
    node: AstNode,
    out: [number, number][],
): void {
    const keys = sourceCode.visitorKeys[node.type] ?? [];
    for (const key of keys) {
        const child = node[key];
        const items = Array.isArray(child) ? child : [
            child,
        ];
        for (const item of items) {
            if (typeof item !== 'object' || item === null || typeof (item as AstNode).type !== 'string') {
                continue;
            }
            const astItem = item as AstNode;
            if (NESTED_SCOPE_TYPES.has(astItem.type)) {
                if (astItem.range) {
                    out.push(astItem.range);
                }
                continue;
            }
            collectNestedRanges(sourceCode, astItem, out);
        }
    }
}

/**
 * Count non-blank, non-comment code lines in a function body, excluding nested functions and classes.
 *
 * @param sourceCode - ESLint source code helper for the current file.
 * @param fnNode - Function, method, or arrow function AST node.
 * @returns Number of code lines inside the function body.
 */
export function countFunctionCodeLines(sourceCode: SourceCode, fnNode: AstNode): number {
    const body = fnNode.body as AstNode;
    const excludedRanges: [number, number][] = [];
    collectNestedRanges(sourceCode, body, excludedRanges);

    const rawTokens = sourceCode.getTokens(body as Parameters<SourceCode['getTokens']>[0]);
    const tokens = body.type === 'BlockStatement' ? rawTokens.slice(1, -1) : rawTokens;
    const lines = new Set<number>();

    for (const token of tokens) {
        const [
            tokenStart,
            tokenEnd,
        ] = token.range;
        const nested = excludedRanges.some(([
            start,
            end,
        ]) => tokenStart >= start && tokenEnd <= end);
        if (nested) {
            continue;
        }
        for (let line = token.loc.start.line; line <= token.loc.end.line; line += 1) {
            if (sourceCode.lines[line - 1].trim().length > 0) {
                lines.add(line);
            }
        }
    }

    return lines.size;
}

/**
 * Collect local identifier names exported via `export { name }` or `export default name`.
 *
 * @param program - Program AST node.
 * @returns Set of re-exported local identifier names.
 */
export function collectExportedNames(program: AstNode): Set<string> {
    const names = new Set<string>();
    const statements = program.body as AstNode[];

    for (const stmt of statements) {
        if (stmt.type === 'ExportNamedDeclaration' && !stmt.source && stmt.specifiers) {
            for (const spec of stmt.specifiers) {
                if (spec.local?.type === 'Identifier' && typeof spec.local.name === 'string') {
                    names.add(spec.local.name);
                }
            }
        } else if (
            stmt.type === 'ExportDefaultDeclaration' &&
            stmt.declaration?.type === 'Identifier' &&
            typeof stmt.declaration.name === 'string'
        ) {
            names.add(stmt.declaration.name);
        }
    }

    return names;
}

/**
 * Return true when a comment token is a non-empty JSDoc block comment.
 *
 * @param comment - Comment token to inspect.
 * @returns Whether the token is a non-empty JSDoc block comment.
 */
export function isJsDocComment(comment: CommentLike): boolean {
    return comment.type === 'Block' && comment.value.startsWith('*') && comment.value !== '*';
}

/**
 * Extract non-blank comment or JSDoc prose lines, omitting delimiters and JSDoc tag sections.
 *
 * @param comment - Comment token to parse.
 * @returns Ordered prose lines with 1-based line numbers.
 */
export function getCommentProseLines(comment: CommentLike): ProseLine[] {
    const startLine = comment.loc.start.line;
    if (comment.type === 'Line') {
        const text = comment.value.trim();
        return text.length > 0
            ? [
                {
                    line: startLine,
                    text,
                },
            ]
            : [];
    }

    const isJsDoc = isJsDocComment(comment);
    const body = isJsDoc ? comment.value.slice(1) : comment.value;
    const rawLines = body.split(/\r?\n/);
    const prose: ProseLine[] = [];
    let inTag = false;

    for (let i = 0; i < rawLines.length; i += 1) {
        const raw = rawLines[i];
        const text = (i === 0 ? raw : raw.replace(/^\s*\*\s?/, '')).trim();
        if (text.length === 0) {
            inTag = false;
            continue;
        }
        if (isJsDoc) {
            if (JSDOC_TAG_PATTERN.test(text)) {
                inTag = true;
                continue;
            }
            if (inTag) {
                continue;
            }
        }
        prose.push({
            line: startLine + i,
            text,
        });
    }

    return prose;
}
