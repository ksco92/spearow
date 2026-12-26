import type {
    AST,
    SourceCode,
} from 'eslint';

/**
 * Minimal structural AST node shape used by bundled max-lint rules.
 */
export interface AstNode {
    type: string;
    range?: [number, number];
    loc: AST.SourceLocation;
    parent?: AstNode | null;
    id?: AstNode | null;
    name?: string;
    kind?: string;
    exportKind?: string;
    body?: AstNode | AstNode[] | null;
    declarations?: AstNode[];
    declaration?: AstNode | null;
    expression?: AstNode | null;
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
    type: 'Line' | 'Block' | 'Shebang';
    value: string;
    loc: AST.SourceLocation;
}

const NESTED_SCOPE_TYPES = new Set<string>([
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
    'ClassDeclaration',
    'ClassExpression',
]);

const JSDOC_TAG_PATTERN = /^@[A-Za-z]/;
const STARS_ONLY_PATTERN = /^\*+$/;

/**
 * Collect character ranges to ignore when counting code lines (JSX empty comments and optional nested scopes).
 *
 * @param sourceCode - ESLint source code helper for the current file.
 * @param node - Root AST node to walk.
 * @param out - Output array receiving excluded `[start, end]` ranges.
 * @param excludeNestedScopes - Whether nested function and class declarations/expressions are excluded.
 */
export function collectExcludedRanges(
    sourceCode: SourceCode,
    node: AstNode,
    out: [number, number][],
    excludeNestedScopes: boolean,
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
            const isNestedScope = excludeNestedScopes && NESTED_SCOPE_TYPES.has(astItem.type);
            const isEmptyJsxComment = astItem.type === 'JSXExpressionContainer' &&
                astItem.expression?.type === 'JSXEmptyExpression';
            if (isNestedScope || isEmptyJsxComment) {
                if (astItem.range) {
                    out.push(astItem.range);
                }
                continue;
            }
            collectExcludedRanges(sourceCode, astItem, out, excludeNestedScopes);
        }
    }
}

/**
 * Collect non-blank line numbers covered by tokens outside excluded ranges and whitespace-only JSX text.
 *
 * @param sourceCode - ESLint source code helper for the current file.
 * @param tokens - Token sequence to classify.
 * @param excludedRanges - Disjoint `[start, end]` ranges to skip (sorted in place).
 * @returns Set of 1-based line numbers containing code.
 */
export function collectCodeLines(
    sourceCode: SourceCode,
    tokens: AST.Token[],
    excludedRanges: [number, number][],
): Set<number> {
    excludedRanges.sort((a, b) => a[0] - b[0]);
    const lines = new Set<number>();
    let rangeIndex = 0;

    for (const token of tokens) {
        const [
            tokenStart,
            tokenEnd,
        ] = token.range;
        while (rangeIndex < excludedRanges.length && excludedRanges[rangeIndex][1] <= tokenStart) {
            rangeIndex += 1;
        }
        if (
            rangeIndex < excludedRanges.length &&
            tokenStart >= excludedRanges[rangeIndex][0] &&
            tokenEnd <= excludedRanges[rangeIndex][1]
        ) {
            continue;
        }
        if ((token.type as string) === 'JSXText') {
            const parts = token.value.split(/\r?\n/);
            for (let i = 0; i < parts.length; i += 1) {
                if (parts[i].trim().length > 0) {
                    lines.add(token.loc.start.line + i);
                }
            }
            continue;
        }
        for (let line = token.loc.start.line; line <= token.loc.end.line; line += 1) {
            if (sourceCode.lines[line - 1].trim().length > 0) {
                lines.add(line);
            }
        }
    }

    return lines;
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
    collectExcludedRanges(sourceCode, body, excludedRanges, true);

    const rawTokens = sourceCode.getTokens(body as Parameters<SourceCode['getTokens']>[0]);
    const tokens = body.type === 'BlockStatement' ? rawTokens.slice(1, -1) : rawTokens;
    return collectCodeLines(sourceCode, tokens, excludedRanges).size;
}

/**
 * Collect local value identifier names exported via `export { name }`, `export default name`, or `export = name`.
 *
 * @param program - Program AST node.
 * @returns Set of exported local value identifier names.
 */
export function collectExportedNames(program: AstNode): Set<string> {
    const names = new Set<string>();
    const statements = program.body as AstNode[];

    for (const stmt of statements) {
        if (
            stmt.type === 'ExportNamedDeclaration' &&
            stmt.exportKind !== 'type' &&
            !stmt.source &&
            stmt.specifiers
        ) {
            for (const spec of stmt.specifiers) {
                if (
                    spec.exportKind !== 'type' &&
                    spec.local?.type === 'Identifier' &&
                    typeof spec.local.name === 'string'
                ) {
                    names.add(spec.local.name);
                }
            }
        } else if (
            stmt.type === 'ExportDefaultDeclaration' &&
            stmt.declaration?.type === 'Identifier' &&
            typeof stmt.declaration.name === 'string'
        ) {
            names.add(stmt.declaration.name);
        } else if (
            stmt.type === 'TSExportAssignment' &&
            stmt.expression?.type === 'Identifier' &&
            typeof stmt.expression.name === 'string'
        ) {
            names.add(stmt.expression.name);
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
 * Extract 1-based line numbers of non-blank comment or JSDoc prose lines, omitting delimiters and tag sections.
 *
 * @param comment - Comment token to parse.
 * @returns Ordered 1-based prose line numbers.
 */
export function getCommentProseLines(comment: CommentLike): number[] {
    if (comment.type === 'Shebang') {
        return [];
    }
    const startLine = comment.loc.start.line;
    if (comment.type === 'Line') {
        return comment.value.trim().length > 0 ? [
            startLine,
        ] : [];
    }

    const isJsDoc = isJsDocComment(comment);
    const body = isJsDoc ? comment.value.slice(1) : comment.value;
    const rawLines = body.split(/\r?\n/);
    const lines: number[] = [];
    let inTag = false;

    for (let i = 0; i < rawLines.length; i += 1) {
        const raw = rawLines[i];
        const text = (i === 0 ? raw : raw.replace(/^\s*\*\s?/, '')).trim();
        if (text.length === 0 || STARS_ONLY_PATTERN.test(text)) {
            continue;
        }
        if (isJsDoc && (inTag || JSDOC_TAG_PATTERN.test(text))) {
            inTag = true;
            continue;
        }
        lines.push(startLine + i);
    }

    return lines;
}
