import * as ts from 'typescript';

/**
 * Source-span mutation candidate generated from a TypeScript AST node.
 */
export interface Mutant {
    id: number;
    file: string;
    line: number;
    column: number;
    start: number;
    end: number;
    original: string;
    replacement: string;
    operator: string;
}

interface BinaryMutationSpec {
    replacement: string;
    operator: string;
}

const BINARY_MUTATIONS = new Map<ts.SyntaxKind, BinaryMutationSpec>([
    [
        ts.SyntaxKind.PlusToken,
        {
            replacement: '-',
            operator: 'arithmetic',
        },
    ],
    [
        ts.SyntaxKind.MinusToken,
        {
            replacement: '+',
            operator: 'arithmetic',
        },
    ],
    [
        ts.SyntaxKind.AsteriskToken,
        {
            replacement: '/',
            operator: 'arithmetic',
        },
    ],
    [
        ts.SyntaxKind.SlashToken,
        {
            replacement: '*',
            operator: 'arithmetic',
        },
    ],
    [
        ts.SyntaxKind.PercentToken,
        {
            replacement: '*',
            operator: 'arithmetic',
        },
    ],
    [
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        {
            replacement: '!==',
            operator: 'equality',
        },
    ],
    [
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
        {
            replacement: '===',
            operator: 'equality',
        },
    ],
    [
        ts.SyntaxKind.EqualsEqualsToken,
        {
            replacement: '!=',
            operator: 'equality',
        },
    ],
    [
        ts.SyntaxKind.ExclamationEqualsToken,
        {
            replacement: '==',
            operator: 'equality',
        },
    ],
    [
        ts.SyntaxKind.LessThanToken,
        {
            replacement: '<=',
            operator: 'comparison',
        },
    ],
    [
        ts.SyntaxKind.LessThanEqualsToken,
        {
            replacement: '<',
            operator: 'comparison',
        },
    ],
    [
        ts.SyntaxKind.GreaterThanToken,
        {
            replacement: '>=',
            operator: 'comparison',
        },
    ],
    [
        ts.SyntaxKind.GreaterThanEqualsToken,
        {
            replacement: '>',
            operator: 'comparison',
        },
    ],
    [
        ts.SyntaxKind.AmpersandAmpersandToken,
        {
            replacement: '||',
            operator: 'logical',
        },
    ],
    [
        ts.SyntaxKind.BarBarToken,
        {
            replacement: '&&',
            operator: 'logical',
        },
    ],
    [
        ts.SyntaxKind.QuestionQuestionToken,
        {
            replacement: '||',
            operator: 'logical',
        },
    ],
]);

function isSkippedNode(node: ts.Node): boolean {
    if (
        ts.isTypeNode(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isImportDeclaration(node) ||
        ts.isExportDeclaration(node) ||
        ts.isHeritageClause(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isTypeParameterDeclaration(node)
    ) {
        return true;
    }
    if (ts.canHaveModifiers(node)) {
        const modifiers = ts.getModifiers(node);
        if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)) {
            return true;
        }
    }
    return false;
}

function tokensCouldGlue(left: string, right: string): boolean {
    if (/[\p{ID_Continue}$\\]$/u.test(left) && /^[\p{ID_Continue}$\\]/u.test(right)) {
        return true;
    }
    if ((left.endsWith('+') && right.startsWith('+')) || (left.endsWith('-') && right.startsWith('-'))) {
        return true;
    }
    return (
        (left.endsWith('/') && (right.startsWith('/') || right.startsWith('*'))) ||
        (left.endsWith('*') && right.startsWith('/'))
    );
}

/**
 * Generate deterministic AST-based mutants for a TypeScript or TSX source file.
 *
 * @param sourceText - Raw TypeScript source text.
 * @param file - Project-relative POSIX file path recorded on each mutant.
 * @param startId - First numeric mutant identifier to assign.
 * @returns Ordered list of source-span mutations.
 */
export function generateMutants(sourceText: string, file: string, startId = 1): Mutant[] {
    const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
    const mutants: Mutant[] = [];
    let nextId = startId;

    const pushMutant = (start: number, end: number, replacement: string, operator: string): void => {
        const pos = sourceFile.getLineAndCharacterOfPosition(start);
        mutants.push({
            id: nextId++,
            file,
            line: pos.line + 1,
            column: pos.character + 1,
            start,
            end,
            original: sourceText.slice(start, end),
            replacement,
            operator,
        });
    };

    const visit = (node: ts.Node): void => {
        if (isSkippedNode(node)) {
            return;
        }

        if (ts.isBinaryExpression(node)) {
            const spec = BINARY_MUTATIONS.get(node.operatorToken.kind);
            if (spec !== undefined) {
                pushMutant(
                    node.operatorToken.getStart(sourceFile),
                    node.operatorToken.getEnd(),
                    spec.replacement,
                    spec.operator,
                );
            }
        } else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
            pushMutant(
                node.getStart(sourceFile),
                node.getEnd(),
                node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true',
                'boolean',
            );
        } else if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
            const operandStart = node.operand.getStart(sourceFile);
            const operandEnd = node.operand.getEnd();
            pushMutant(
                node.getStart(sourceFile),
                node.getEnd(),
                sourceText.slice(operandStart, operandEnd),
                'unary',
            );
        }

        ts.forEachChild(node, visit);
    };

    visit(sourceFile);
    return mutants;
}

/**
 * Apply a single source-span mutant to the original source text.
 *
 * @param sourceText - Original unmodified source text.
 * @param mutant - Mutant describing the span and replacement text.
 * @returns Mutated source text.
 */
export function applyMutant(sourceText: string, mutant: Mutant): string {
    if (mutant.start < 0 || mutant.end < mutant.start || mutant.end > sourceText.length) {
        throw new RangeError(
            `mutant #${mutant.id} span [${mutant.start}, ${mutant.end}) is out of bounds for length ${sourceText.length}.`,
        );
    }
    const lead = tokensCouldGlue(
        sourceText.slice(Math.max(0, mutant.start - 2), mutant.start),
        mutant.replacement.slice(0, 2),
    ) ? ' ' : '';
    const trail = tokensCouldGlue(
        mutant.replacement.slice(-2),
        sourceText.slice(mutant.end, mutant.end + 2),
    ) ? ' ' : '';
    return sourceText.slice(0, mutant.start) + lead + mutant.replacement + trail + sourceText.slice(mutant.end);
}
