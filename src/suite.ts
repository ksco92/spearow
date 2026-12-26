import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ts from 'typescript';

import type {
    MaxLintConfig,
} from './config';

/**
 * Violation emitted by read-only suite hygiene or lockfile sync checks.
 */
export interface SuiteViolation {
    file: string;
    line: number;
    code: string;
    message: string;
}

const SKIP_DIRS = new Set<string>([
    'node_modules',
    'dist',
    'build',
    'coverage',
    'cdk.out',
    '.cdk.staging',
]);

const EQUALITY_MATCHERS = new Set<string>([
    'toBe',
    'toEqual',
    'toStrictEqual',
]);

const TEST_CALL_NAMES = new Set<string>([
    'it',
    'it.only',
    'it.skip',
    'it.concurrent',
    'test',
    'test.only',
    'test.skip',
    'test.concurrent',
]);

const DESCRIBE_CALL_NAMES = new Set<string>([
    'describe',
    'describe.only',
    'describe.skip',
]);

const MIN_HELPER_STATEMENTS = 5;
const MIN_HELPER_LINES = 10;
const MIN_LOOP_ITEMS = 2;
const MIN_SIBLING_TESTS = 3;

interface HelperRecord {
    name: string;
    file: string;
    line: number;
}

interface SiblingTest {
    line: number;
    fingerprint: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInsideRoot(rootReal: string, filePath: string): boolean {
    const rel = path.relative(rootReal, filePath);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function toPosixRelative(rootReal: string, filePath: string): string {
    return path.relative(rootReal, filePath).split(path.sep).join('/');
}

function isTestFileName(fileName: string): boolean {
    return fileName.endsWith('.test.ts') || fileName.endsWith('.test.tsx');
}

function collectDirTests(dir: string, rootReal: string, out: Set<string>): void {
    const entries = fs.readdirSync(dir, {
        withFileTypes: true,
    });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) {
                collectDirTests(fullPath, rootReal, out);
            }
            continue;
        }
        if (!isTestFileName(entry.name)) {
            continue;
        }
        const real = fs.realpathSync(fullPath);
        if (isInsideRoot(rootReal, real)) {
            out.add(real);
        }
    }
}

function collectTestFiles(
    config: MaxLintConfig,
    rootReal: string,
    lintedFiles?: ReadonlySet<string>,
): string[] {
    const found = new Set<string>();
    for (const entry of config.testPaths) {
        const resolved = path.resolve(rootReal, entry);
        if (!fs.existsSync(resolved)) {
            continue;
        }
        const stat = fs.statSync(resolved);
        if (stat.isFile()) {
            const real = fs.realpathSync(resolved);
            if (isInsideRoot(rootReal, real) && (real.endsWith('.ts') || real.endsWith('.tsx')) && !real.endsWith('.d.ts')) {
                found.add(real);
            }
        } else if (stat.isDirectory()) {
            collectDirTests(resolved, rootReal, found);
        }
    }
    return Array.from(found)
        .filter((filePath) => lintedFiles === undefined || lintedFiles.has(filePath))
        .sort();
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
    let current = expr;
    while (
        ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isTypeAssertionExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isNonNullExpression(current)
    ) {
        current = current.expression;
    }
    return current;
}

function getCallName(expr: ts.Expression): string | undefined {
    const target = unwrapExpression(expr);
    if (ts.isIdentifier(target)) {
        return target.text;
    }
    if (ts.isPropertyAccessExpression(target)) {
        const left = getCallName(target.expression);
        return left !== undefined ? `${left}.${target.name.text}` : undefined;
    }
    return undefined;
}

function getStringLiteralText(node: ts.Expression): string | undefined {
    const expr = unwrapExpression(node);
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        return expr.text;
    }
    return undefined;
}

function getBlockCallback(call: ts.CallExpression): ts.ArrowFunction | ts.FunctionExpression | undefined {
    const second = call.arguments[1];
    if (second === undefined) {
        return undefined;
    }
    const expr = unwrapExpression(second);
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
        return expr;
    }
    return undefined;
}

function getLine(sourceFile: ts.SourceFile, node: ts.Node): number {
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function pureExprKey(expr: ts.Expression): string | undefined {
    const node = unwrapExpression(expr);
    if (node.kind === ts.SyntaxKind.TrueKeyword) {
        return 'kw:true';
    }
    if (node.kind === ts.SyntaxKind.FalseKeyword) {
        return 'kw:false';
    }
    if (node.kind === ts.SyntaxKind.NullKeyword) {
        return 'kw:null';
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
        return 'kw:this';
    }
    if (ts.isNumericLiteral(node)) {
        return `num:${node.text}`;
    }
    if (ts.isBigIntLiteral(node)) {
        return `bigint:${node.text}`;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return `str:${JSON.stringify(node.text)}`;
    }
    if (ts.isPrefixUnaryExpression(node) && (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken)) {
        const inner = unwrapExpression(node.operand);
        if (ts.isNumericLiteral(inner) || ts.isBigIntLiteral(inner)) {
            return `unary:${node.operator}:${pureExprKey(inner)}`;
        }
        return undefined;
    }
    if (ts.isIdentifier(node)) {
        return `id:${node.text}`;
    }
    if (ts.isPropertyAccessExpression(node)) {
        const objKey = pureExprKey(node.expression);
        return objKey !== undefined && (objKey.startsWith('id:') || objKey.startsWith('prop:') || objKey === 'kw:this')
            ? `prop:${objKey}.${node.name.text}`
            : undefined;
    }
    return undefined;
}

function checkVacuousAssertion(
    node: ts.CallExpression,
    sourceFile: ts.SourceFile,
    relFile: string,
    violations: SuiteViolation[],
): void {
    const callee = unwrapExpression(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || !EQUALITY_MATCHERS.has(callee.name.text)) {
        return;
    }
    const receiver = unwrapExpression(callee.expression);
    if (
        !ts.isCallExpression(receiver) ||
        getCallName(receiver.expression) !== 'expect' ||
        receiver.arguments.length !== 1 ||
        node.arguments.length !== 1
    ) {
        return;
    }
    const leftArg = receiver.arguments[0];
    const rightArg = node.arguments[0];
    if (leftArg === undefined || rightArg === undefined || ts.isSpreadElement(leftArg) || ts.isSpreadElement(rightArg)) {
        return;
    }
    const leftKey = pureExprKey(leftArg);
    const rightKey = pureExprKey(rightArg);
    if (leftKey !== undefined && leftKey === rightKey) {
        violations.push({
            file: relFile,
            line: getLine(sourceFile, node),
            code: 'MXL024',
            message: `vacuous assertion: expect(${leftArg.getText(sourceFile)}).${callee.name.text}(${rightArg.getText(sourceFile)}) compares identical expressions.`,
        });
    }
}

function normalizeAst(node: ts.Node, normalizeIdentifiers: boolean): string {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return 'STR';
    }
    if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)) {
        return 'NUM';
    }
    if (ts.isRegularExpressionLiteral(node)) {
        return 'REG';
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
        return 'BOOL';
    }
    if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        return 'TPL';
    }
    if (
        ts.isPrefixUnaryExpression(node) &&
        (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken) &&
        (ts.isNumericLiteral(node.operand) || ts.isBigIntLiteral(node.operand))
    ) {
        return 'NUM';
    }
    if (ts.isIdentifier(node)) {
        return normalizeIdentifiers ? 'ID' : `id:${node.text}`;
    }

    const parts: string[] = [];
    if (ts.isBinaryExpression(node)) {
        parts.push(`op:${node.operatorToken.kind}`);
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
        parts.push(`op:${node.operator}`);
    }
    ts.forEachChild(node, (child) => {
        parts.push(normalizeAst(child, normalizeIdentifiers));
    });
    return `${node.kind}(${parts.join(',')})`;
}

function countStatementsAndLines(body: ts.Block, sourceFile: ts.SourceFile): {
    statements: number;
    nonBlankLines: number;
} {
    let statements = 0;
    const visit = (current: ts.Node): void => {
        if (ts.isStatement(current) && !ts.isBlock(current)) {
            statements += 1;
        }
        ts.forEachChild(current, visit);
    };
    visit(body);

    const inner = sourceFile.text.slice(body.getStart(sourceFile) + 1, body.getEnd() - 1);
    const nonBlankLines = inner.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
    return {
        statements,
        nonBlankLines,
    };
}

function extractTopLevelHelpers(sourceFile: ts.SourceFile): {
    name: string;
    line: number;
    paramsCount: number;
    body: ts.Block;
}[] {
    const helpers: {
        name: string;
        line: number;
        paramsCount: number;
        body: ts.Block;
    }[] = [];

    for (const stmt of sourceFile.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.body !== undefined) {
            helpers.push({
                name: stmt.name?.text ?? '<anonymous>',
                line: getLine(sourceFile, stmt),
                paramsCount: stmt.parameters.length,
                body: stmt.body,
            });
            continue;
        }
        if (!ts.isVariableStatement(stmt)) {
            continue;
        }
        for (const decl of stmt.declarationList.declarations) {
            if (decl.initializer === undefined) {
                continue;
            }
            const init = unwrapExpression(decl.initializer);
            if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isBlock(init.body)) {
                helpers.push({
                    name: decl.name.getText(sourceFile),
                    line: getLine(sourceFile, decl),
                    paramsCount: init.parameters.length,
                    body: init.body,
                });
            }
        }
    }

    return helpers;
}

function containsExpectCall(node: ts.Node): boolean {
    let found = false;
    const visit = (current: ts.Node): void => {
        if (found) {
            return;
        }
        if (ts.isCallExpression(current) && getCallName(current.expression) === 'expect') {
            found = true;
            return;
        }
        ts.forEachChild(current, visit);
    };
    visit(node);
    return found;
}

function getLiteralLoopLength(node: ts.ForOfStatement | ts.ForStatement): number | undefined {
    if (ts.isForOfStatement(node)) {
        const expr = unwrapExpression(node.expression);
        return ts.isArrayLiteralExpression(expr) ? expr.elements.length : undefined;
    }
    if (node.condition === undefined) {
        return undefined;
    }
    const cond = unwrapExpression(node.condition);
    if (!ts.isBinaryExpression(cond)) {
        return undefined;
    }
    const right = unwrapExpression(cond.right);
    if (!ts.isPropertyAccessExpression(right) || right.name.text !== 'length') {
        return undefined;
    }
    const arr = unwrapExpression(right.expression);
    return ts.isArrayLiteralExpression(arr) ? arr.elements.length : undefined;
}

function reportSiblingDuplicates(
    siblings: SiblingTest[],
    relFile: string,
    violations: SuiteViolation[],
): void {
    const groups = new Map<string, SiblingTest[]>();
    for (const item of siblings) {
        const list = groups.get(item.fingerprint);
        if (list !== undefined) {
            list.push(item);
        } else {
            groups.set(item.fingerprint, [
                item,
            ]);
        }
    }
    for (const group of groups.values()) {
        const first = group[0];
        if (group.length >= MIN_SIBLING_TESTS && first !== undefined) {
            violations.push({
                file: relFile,
                line: first.line,
                code: 'MXL028',
                message: `${group.length} sibling tests share identical structure; consolidate with it.each(...).`,
            });
        }
    }
}

function inspectScopeStatements(
    statements: readonly ts.Statement[],
    sourceFile: ts.SourceFile,
    relFile: string,
    describeStack: string[],
    seenTests: Map<string, {
        file: string;
        line: number;
    }>,
    violations: SuiteViolation[],
): void {
    const siblings: SiblingTest[] = [];

    for (const stmt of statements) {
        if (!ts.isExpressionStatement(stmt)) {
            continue;
        }
        const expr = unwrapExpression(stmt.expression);
        if (!ts.isCallExpression(expr)) {
            continue;
        }
        const callName = getCallName(expr.expression);
        const title = expr.arguments[0] !== undefined ? getStringLiteralText(expr.arguments[0]) : undefined;
        const callback = getBlockCallback(expr);
        if (callName === undefined || title === undefined || callback === undefined) {
            continue;
        }

        if (DESCRIBE_CALL_NAMES.has(callName) && ts.isBlock(callback.body)) {
            inspectScopeStatements(
                callback.body.statements,
                sourceFile,
                relFile,
                [
                    ...describeStack,
                    title,
                ],
                seenTests,
                violations,
            );
            continue;
        }

        if (!TEST_CALL_NAMES.has(callName)) {
            continue;
        }

        const fqParts = [
            ...describeStack,
            title,
        ];
        const fqKey = JSON.stringify(fqParts);
        const line = getLine(sourceFile, expr);
        const existing = seenTests.get(fqKey);
        if (existing !== undefined) {
            violations.push({
                file: relFile,
                line,
                code: 'MXL026',
                message: `duplicate test name "${fqParts.join(' > ')}" (first defined at ${existing.file}:${existing.line}).`,
            });
        } else {
            seenTests.set(fqKey, {
                file: relFile,
                line,
            });
        }

        if (!ts.isBlock(callback.body) || callback.body.statements.length > 0) {
            let fingerprintNode: ts.Node = callback.body;
            if (ts.isBlock(callback.body) && callback.body.statements.length === 1) {
                const only = callback.body.statements[0];
                if (only !== undefined && ts.isExpressionStatement(only)) {
                    fingerprintNode = only.expression;
                }
            }
            siblings.push({
                line,
                fingerprint: normalizeAst(fingerprintNode, false),
            });
        }
    }

    reportSiblingDuplicates(siblings, relFile, violations);
}

function inspectFileNodes(
    sourceFile: ts.SourceFile,
    relFile: string,
    violations: SuiteViolation[],
): void {
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
            checkVacuousAssertion(node, sourceFile, relFile, violations);
        }
        if (ts.isForOfStatement(node) || ts.isForStatement(node)) {
            const count = getLiteralLoopLength(node);
            if (count !== undefined && count >= MIN_LOOP_ITEMS && containsExpectCall(node.statement)) {
                violations.push({
                    file: relFile,
                    line: getLine(sourceFile, node),
                    code: 'MXL028',
                    message: `loop over literal array with ${count} items contains expect(); use it.each(...) instead.`,
                });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
}

function checkLockfileSync(rootReal: string, violations: SuiteViolation[]): void {
    const lockPath = path.join(rootReal, 'package-lock.json');
    const pkgPath = path.join(rootReal, 'package.json');
    if (!fs.existsSync(lockPath) || !fs.existsSync(pkgPath)) {
        return;
    }

    let pkg: unknown;
    try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch {
        return;
    }
    if (!isPlainObject(pkg) || typeof pkg.version !== 'string') {
        return;
    }
    const pkgVersion = pkg.version;

    let lock: unknown;
    try {
        lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
        violations.push({
            file: 'package-lock.json',
            line: 1,
            code: 'MXL029',
            message: 'package-lock.json is not valid JSON.',
        });
        return;
    }
    if (!isPlainObject(lock)) {
        violations.push({
            file: 'package-lock.json',
            line: 1,
            code: 'MXL029',
            message: 'package-lock.json root must be a JSON object.',
        });
        return;
    }

    if (lock.version !== pkgVersion) {
        violations.push({
            file: 'package-lock.json',
            line: 1,
            code: 'MXL029',
            message: `package-lock.json "version" (${JSON.stringify(lock.version)}) does not match package.json "version" (${JSON.stringify(pkgVersion)}).`,
        });
    }

    const packages = lock.packages;
    if (isPlainObject(packages) && isPlainObject(packages['']) && 'version' in packages['']) {
        const rootVersion = packages[''].version;
        if (rootVersion !== pkgVersion) {
            violations.push({
                file: 'package-lock.json',
                line: 1,
                code: 'MXL029',
                message: `package-lock.json packages[""].version (${JSON.stringify(rootVersion)}) does not match package.json "version" (${JSON.stringify(pkgVersion)}).`,
            });
        }
    }
}

/**
 * Run read-only test suite hygiene checks (`MXL024`, `MXL026`–`MXL028`) and lockfile sync (`MXL029`).
 *
 * @param config - Validated max-lint configuration.
 * @param cwd - Project root directory.
 * @param lintedFiles - Optional set of resolved file paths included by ESLint so `exclude` globs are honored.
 * @returns Sorted list of detected violations.
 */
export function runSuiteChecks(
    config: MaxLintConfig,
    cwd: string,
    lintedFiles?: ReadonlySet<string>,
): SuiteViolation[] {
    const rootReal = fs.realpathSync(cwd);
    const violations: SuiteViolation[] = [];
    const seenTests = new Map<string, {
        file: string;
        line: number;
    }>();
    const seenHelpers = new Map<string, HelperRecord>();

    const testFiles = collectTestFiles(config, rootReal, lintedFiles);
    for (const filePath of testFiles) {
        const relFile = toPosixRelative(rootReal, filePath);
        const content = fs.readFileSync(filePath, 'utf8');
        const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
        const sourceFile = ts.createSourceFile(
            filePath,
            content,
            ts.ScriptTarget.Latest,
            true,
            scriptKind,
        );

        inspectFileNodes(sourceFile, relFile, violations);
        inspectScopeStatements(sourceFile.statements, sourceFile, relFile, [], seenTests, violations);

        for (const helper of extractTopLevelHelpers(sourceFile)) {
            const counts = countStatementsAndLines(helper.body, sourceFile);
            if (counts.statements < MIN_HELPER_STATEMENTS && counts.nonBlankLines < MIN_HELPER_LINES) {
                continue;
            }
            const fingerprint = `${helper.paramsCount}:${normalizeAst(helper.body, true)}`;
            const existing = seenHelpers.get(fingerprint);
            if (existing === undefined) {
                seenHelpers.set(fingerprint, {
                    name: helper.name,
                    file: relFile,
                    line: helper.line,
                });
            } else if (existing.file !== relFile) {
                violations.push({
                    file: relFile,
                    line: helper.line,
                    code: 'MXL027',
                    message: `duplicate test helper "${helper.name}" matches "${existing.name}" at ${existing.file}:${existing.line}.`,
                });
            }
        }
    }

    checkLockfileSync(rootReal, violations);

    violations.sort((a, b) => (
        a.file.localeCompare(b.file) ||
        a.line - b.line ||
        a.code.localeCompare(b.code) ||
        a.message.localeCompare(b.message)
    ));
    return violations;
}
