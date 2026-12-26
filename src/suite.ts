import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ts from 'typescript';

import {
    ConfigError,
    IGNORED_DIRS,
    type MaxLintConfig,
    isEscapingRelative,
    isPlainObject,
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

const SKIP_DIRS = new Set<string>(IGNORED_DIRS);

const EQUALITY_MATCHERS = new Set<string>([
    'toBe',
    'toEqual',
    'toStrictEqual',
]);

const TEST_CALL_NAMES = new Set<string>([
    'it',
    'it.only',
    'it.skip',
    'it.failing',
    'it.only.failing',
    'it.skip.failing',
    'it.concurrent',
    'it.concurrent.only',
    'it.concurrent.skip',
    'it.concurrent.failing',
    'it.concurrent.only.failing',
    'it.concurrent.skip.failing',
    'test',
    'test.only',
    'test.skip',
    'test.failing',
    'test.only.failing',
    'test.skip.failing',
    'test.concurrent',
    'test.concurrent.only',
    'test.concurrent.skip',
    'test.concurrent.failing',
    'test.concurrent.only.failing',
    'test.concurrent.skip.failing',
]);

const DESCRIBE_CALL_NAMES = new Set<string>([
    'describe',
    'describe.only',
    'describe.skip',
]);

const LOOP_CONDITION_OPERATORS = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const MIN_HELPER_STATEMENTS = 5;
const MIN_HELPER_LINES = 10;
const MIN_LOOP_ITEMS = 2;
const MIN_SIBLING_TESTS = 3;

interface FileLocation {
    file: string;
    line: number;
}

interface HelperRecord extends FileLocation {
    name: string;
}

interface TopLevelHelper {
    name: string;
    line: number;
    isAsync: boolean;
    isGenerator: boolean;
    params: ts.NodeArray<ts.ParameterDeclaration>;
    body: ts.Block;
}

interface SiblingTest {
    line: number;
    fingerprint: string;
}

interface FileContext {
    relFile: string;
    violations: SuiteViolation[];
}

type PreserveMode = 'none' | 'literals' | 'raw-literals' | 'ident';

interface LocalContext {
    names: ReadonlySet<string>;
    map: Map<string, string>;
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
        if (!entry.name.endsWith('.test.ts') && !entry.name.endsWith('.test.tsx')) {
            continue;
        }
        let real: string;
        try {
            real = fs.realpathSync(fullPath);
        } catch {
            continue;
        }
        if (!isEscapingRelative(path.relative(rootReal, real)) && fs.statSync(real).isFile()) {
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
        const real = fs.realpathSync(resolved);
        if (isEscapingRelative(path.relative(rootReal, real))) {
            continue;
        }
        if (stat.isFile()) {
            if ((real.endsWith('.ts') || real.endsWith('.tsx')) && !real.endsWith('.d.ts')) {
                found.add(real);
            }
        } else if (stat.isDirectory()) {
            collectDirTests(real, rootReal, found);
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
    return ts.isStringLiteralLike(expr) ? expr.text : undefined;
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

function getSignedNumericKey(node: ts.Node): string | undefined {
    if (
        !ts.isPrefixUnaryExpression(node) ||
        (node.operator !== ts.SyntaxKind.MinusToken && node.operator !== ts.SyntaxKind.PlusToken)
    ) {
        return undefined;
    }
    const inner = unwrapExpression(node.operand);
    if (ts.isNumericLiteral(inner) || ts.isBigIntLiteral(inner)) {
        return `num:${node.operator}:${inner.text}`;
    }
    return undefined;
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
    if (ts.isStringLiteralLike(node)) {
        return `str:${JSON.stringify(node.text)}`;
    }
    const signedKey = getSignedNumericKey(node);
    if (signedKey !== undefined) {
        return signedKey;
    }
    if (ts.isIdentifier(node)) {
        return `id:${node.text}`;
    }
    if (ts.isPropertyAccessExpression(node)) {
        const objKey = pureExprKey(node.expression);
        const op = node.questionDotToken !== undefined ? '?.' : '.';
        return objKey !== undefined && (objKey.startsWith('id:') || objKey.startsWith('prop:') || objKey === 'kw:this')
            ? `prop:${objKey}${op}${node.name.text}`
            : undefined;
    }
    return undefined;
}

function checkVacuousAssertion(
    node: ts.CallExpression,
    sourceFile: ts.SourceFile,
    ctx: FileContext,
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
    if (ts.isSpreadElement(leftArg) || ts.isSpreadElement(rightArg)) {
        return;
    }
    const leftKey = pureExprKey(leftArg);
    const rightKey = pureExprKey(rightArg);
    if (leftKey !== undefined && leftKey === rightKey) {
        ctx.violations.push({
            file: ctx.relFile,
            line: getLine(sourceFile, node),
            code: 'MXL024',
            message: `vacuous assertion: expect(${leftArg.getText(sourceFile)}).${callee.name.text}(${rightArg.getText(sourceFile)}) compares identical expressions.`,
        });
    }
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
    if (ts.isIdentifier(name)) {
        out.add(name.text);
        return;
    }
    for (const element of name.elements) {
        if (!ts.isOmittedExpression(element)) {
            collectBindingNames(element.name, out);
        }
    }
}

function buildLocalContext(helper: TopLevelHelper): LocalContext {
    const names = new Set<string>();
    const map = new Map<string, string>();
    for (const param of helper.params) {
        const paramNames = new Set<string>();
        collectBindingNames(param.name, paramNames);
        for (const paramName of paramNames) {
            names.add(paramName);
            if (!map.has(paramName)) {
                map.set(paramName, `L${map.size}`);
            }
        }
    }
    const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
            collectBindingNames(node.name, names);
        }
        ts.forEachChild(node, visit);
    };
    visit(helper.body);
    return {
        names,
        map,
    };
}

function getPreservedPropertyChild(node: ts.Node): ts.Node | undefined {
    if (
        ts.isPropertyAccessExpression(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node) ||
        ts.isMethodSignature(node) ||
        ts.isParameterPropertyDeclaration(node, node.parent) ||
        ts.isEnumMember(node) ||
        ts.isJsxAttribute(node) ||
        ts.isImportAttribute(node)
    ) {
        return node.name;
    }
    if (ts.isTypeReferenceNode(node)) {
        return node.typeName;
    }
    if (ts.isImportTypeNode(node)) {
        return node.qualifier;
    }
    if (
        ts.isExpressionWithTypeArguments(node) &&
        ts.isHeritageClause(node.parent) &&
        (node.parent.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(node.parent.parent))
    ) {
        return node.expression;
    }
    if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        /^[a-z]/.test(node.tagName.text)
    ) {
        return node.tagName;
    }
    if (ts.isBindingElement(node)) {
        return node.propertyName ?? (
            node.dotDotDotToken === undefined && ts.isObjectBindingPattern(node.parent) ? node.name : undefined
        );
    }
    return undefined;
}

function isTemplateSegment(node: ts.Node): node is ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail {
    return ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
}

function normalizeLeafNode(
    node: ts.Node,
    local: LocalContext | undefined,
    preserve: PreserveMode,
): string | undefined {
    const keepLit = preserve !== 'none';
    if (ts.isStringLiteralLike(node)) {
        const text = preserve === 'raw-literals' && ts.isNoSubstitutionTemplateLiteral(node)
            ? String(node.rawText)
            : node.text;
        return keepLit ? `str:${JSON.stringify(text)}` : 'STR';
    }
    if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)) {
        return keepLit ? `num:${node.text}` : 'NUM';
    }
    if (ts.isRegularExpressionLiteral(node)) {
        return keepLit ? `reg:${node.text}` : 'REG';
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
        return keepLit ? (node.kind === ts.SyntaxKind.TrueKeyword ? 'kw:true' : 'kw:false') : 'BOOL';
    }
    if (isTemplateSegment(node)) {
        return keepLit ? `tpl:${JSON.stringify(preserve === 'raw-literals' ? String(node.rawText) : node.text)}` : 'TPL';
    }
    const signedKey = getSignedNumericKey(node);
    if (signedKey !== undefined) {
        return keepLit ? signedKey : 'NUM';
    }
    if (ts.isPrivateIdentifier(node)) {
        return `priv:${node.text}`;
    }
    if (ts.isJsxNamespacedName(node)) {
        return `jsxns:${node.namespace.text}:${node.name.text}`;
    }
    if (ts.isIdentifier(node)) {
        if (preserve === 'ident' || local === undefined || !local.names.has(node.text)) {
            return `id:${node.text}`;
        }
        let alias = local.map.get(node.text);
        if (alias === undefined) {
            alias = `L${local.map.size}`;
            local.map.set(node.text, alias);
        }
        return alias;
    }
    return undefined;
}

function normalizeAst(node: ts.Node, local?: LocalContext, preserve: PreserveMode = 'none'): string {
    const leaf = normalizeLeafNode(node, local, preserve);
    if (leaf !== undefined) {
        return leaf;
    }
    if (ts.isQualifiedName(node)) {
        return `qname:${normalizeAst(node.left, local, 'ident')}.${node.right.text}`;
    }
    if (ts.isComputedPropertyName(node)) {
        return `${node.kind}(${normalizeAst(unwrapExpression(node.expression), local, 'literals')})`;
    }

    const parts: string[] = [];
    if (ts.isBinaryExpression(node)) {
        parts.push(`op:${node.operatorToken.kind}`);
    } else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node) || ts.isTypeOperatorNode(node)) {
        parts.push(`op:${node.operator}`);
    } else if (ts.isImportTypeNode(node) && node.isTypeOf) {
        parts.push('typeof');
    } else if (ts.isImportAttributes(node) || ts.isHeritageClause(node)) {
        parts.push(`tok:${node.token}`);
    } else if (ts.isVariableDeclarationList(node)) {
        parts.push(`flags:${node.flags & ts.NodeFlags.BlockScoped}`);
    }
    const preservedChild = getPreservedPropertyChild(node);
    ts.forEachChild(node, (child) => {
        let nextPreserve: PreserveMode = 'none';
        if (child === preservedChild || (preserve === 'ident' && ts.isPropertyAccessExpression(node))) {
            nextPreserve = 'ident';
        } else if (preserve === 'literals' && ts.isTaggedTemplateExpression(node) && child === node.template) {
            nextPreserve = 'raw-literals';
        } else if (preserve === 'raw-literals') {
            nextPreserve = isTemplateSegment(child) || ts.isTemplateSpan(child) ? 'raw-literals' : 'literals';
        } else if (
            preserve === 'literals' ||
            (ts.isImportTypeNode(node) && (child === node.argument || child === node.attributes))
        ) {
            nextPreserve = 'literals';
        }
        parts.push(normalizeAst(child, local, nextPreserve));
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

function hasAsyncModifier(node: ts.Node): boolean {
    return ts.canHaveModifiers(node) && (
        ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false
    );
}

function extractTopLevelHelpers(sourceFile: ts.SourceFile): TopLevelHelper[] {
    const helpers: TopLevelHelper[] = [];

    for (const stmt of sourceFile.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.body !== undefined) {
            helpers.push({
                name: stmt.name?.text ?? '<anonymous>',
                line: getLine(sourceFile, stmt),
                isAsync: hasAsyncModifier(stmt),
                isGenerator: stmt.asteriskToken !== undefined,
                params: stmt.parameters,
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
                    isAsync: hasAsyncModifier(init),
                    isGenerator: ts.isFunctionExpression(init) && init.asteriskToken !== undefined,
                    params: init.parameters,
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
    if (!ts.isBinaryExpression(cond) || !LOOP_CONDITION_OPERATORS.has(cond.operatorToken.kind)) {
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
    ctx: FileContext,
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
        if (group.length >= MIN_SIBLING_TESTS) {
            ctx.violations.push({
                file: ctx.relFile,
                line: first.line,
                code: 'MXL028',
                message: `${group.length} sibling tests share identical structure; consolidate with it.each(...).`,
            });
        }
    }
}

function recordTestCall(
    fqParts: string[],
    line: number,
    callName: string,
    callback: ts.ArrowFunction | ts.FunctionExpression,
    seenTests: Map<string, FileLocation>,
    siblings: SiblingTest[],
    ctx: FileContext,
): void {
    const fqKey = JSON.stringify(fqParts);
    const existing = seenTests.get(fqKey);
    if (existing !== undefined) {
        ctx.violations.push({
            file: ctx.relFile,
            line,
            code: 'MXL026',
            message: `duplicate test name "${fqParts.join(' > ')}" (first defined at ${existing.file}:${existing.line}).`,
        });
    } else {
        seenTests.set(fqKey, {
            file: ctx.relFile,
            line,
        });
    }

    if (!ts.isBlock(callback.body) || callback.body.statements.length > 0) {
        let fingerprintNode: ts.Node = callback.body;
        if (ts.isBlock(callback.body) && callback.body.statements.length === 1) {
            const only = callback.body.statements[0];
            if (ts.isExpressionStatement(only)) {
                fingerprintNode = only.expression;
            }
        }
        const asyncPrefix = hasAsyncModifier(callback) ? 'async' : 'sync';
        const failingPrefix = callName.endsWith('.failing') ? 'failing' : 'normal';
        siblings.push({
            line,
            fingerprint: `${asyncPrefix}:${failingPrefix}:${normalizeAst(fingerprintNode)}`,
        });
    }
}

function inspectScopeStatements(
    statements: readonly ts.Statement[],
    sourceFile: ts.SourceFile,
    describeStack: string[],
    seenTests: Map<string, FileLocation>,
    ctx: FileContext,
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

        const fqParts = [
            ...describeStack,
            title,
        ];
        if (DESCRIBE_CALL_NAMES.has(callName) && ts.isBlock(callback.body)) {
            inspectScopeStatements(callback.body.statements, sourceFile, fqParts, seenTests, ctx);
            continue;
        }
        if (TEST_CALL_NAMES.has(callName)) {
            recordTestCall(fqParts, getLine(sourceFile, expr), callName, callback, seenTests, siblings, ctx);
        }
    }

    reportSiblingDuplicates(siblings, ctx);
}

function inspectFileNodes(sourceFile: ts.SourceFile, ctx: FileContext): void {
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
            checkVacuousAssertion(node, sourceFile, ctx);
        }
        if (ts.isForOfStatement(node) || ts.isForStatement(node)) {
            const count = getLiteralLoopLength(node);
            if (count !== undefined && count >= MIN_LOOP_ITEMS && containsExpectCall(node.statement)) {
                ctx.violations.push({
                    file: ctx.relFile,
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

function readContainedFile(filePath: string, rootReal: string): string | undefined {
    try {
        fs.lstatSync(filePath);
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return undefined;
        }
        throw new ConfigError(`failed to inspect "${path.basename(filePath)}".`);
    }
    let realPath: string;
    try {
        realPath = fs.realpathSync(filePath);
    } catch {
        throw new ConfigError(`"${path.basename(filePath)}" contains a broken symlink.`);
    }
    if (isEscapingRelative(path.relative(rootReal, realPath))) {
        throw new ConfigError(`"${path.basename(filePath)}" resolves outside the project directory via symlink.`);
    }
    if (!fs.statSync(realPath).isFile()) {
        throw new ConfigError(`"${path.basename(filePath)}" must be a regular file.`);
    }
    return fs.readFileSync(realPath, 'utf8');
}

function pushLockViolation(violations: SuiteViolation[], message: string): void {
    violations.push({
        file: 'package-lock.json',
        line: 1,
        code: 'MXL029',
        message,
    });
}

function checkLockfileSync(rootReal: string, violations: SuiteViolation[]): void {
    const lockRaw = readContainedFile(path.join(rootReal, 'package-lock.json'), rootReal);
    if (lockRaw === undefined) {
        return;
    }
    const pkgRaw = readContainedFile(path.join(rootReal, 'package.json'), rootReal);
    if (pkgRaw === undefined) {
        return;
    }

    let pkg: unknown;
    try {
        pkg = JSON.parse(pkgRaw);
    } catch {
        return;
    }
    if (!isPlainObject(pkg) || typeof pkg.version !== 'string') {
        return;
    }
    const pkgVersion = pkg.version;

    let lock: unknown;
    try {
        lock = JSON.parse(lockRaw);
    } catch {
        pushLockViolation(violations, 'package-lock.json is not valid JSON.');
        return;
    }
    if (!isPlainObject(lock)) {
        pushLockViolation(violations, 'package-lock.json root must be a JSON object.');
        return;
    }

    if (lock.version !== pkgVersion) {
        pushLockViolation(
            violations,
            `package-lock.json "version" (${JSON.stringify(lock.version)}) does not match package.json "version" (${JSON.stringify(pkgVersion)}).`,
        );
    }

    const packages = lock.packages;
    const rootPkg = isPlainObject(packages) ? packages[''] : undefined;
    const requiresRootPkg = typeof lock.lockfileVersion === 'number' && lock.lockfileVersion >= 2;
    const hasRootVersion = isPlainObject(rootPkg) && 'version' in rootPkg;
    if (requiresRootPkg || hasRootVersion) {
        const rootVersion = isPlainObject(rootPkg) ? rootPkg.version : undefined;
        if (rootVersion !== pkgVersion) {
            pushLockViolation(
                violations,
                `package-lock.json packages[""].version (${JSON.stringify(rootVersion)}) does not match package.json "version" (${JSON.stringify(pkgVersion)}).`,
            );
        }
    }
}

function checkDuplicateHelpers(
    sourceFile: ts.SourceFile,
    seenHelpers: Map<string, HelperRecord>,
    ctx: FileContext,
): void {
    for (const helper of extractTopLevelHelpers(sourceFile)) {
        const counts = countStatementsAndLines(helper.body, sourceFile);
        if (counts.statements < MIN_HELPER_STATEMENTS && counts.nonBlankLines < MIN_HELPER_LINES) {
            continue;
        }
        const localCtx = buildLocalContext(helper);
        const prefix = `${helper.isAsync ? 'async' : 'sync'}:${helper.isGenerator ? 'gen' : 'plain'}`;
        const paramSig = helper.params.map((param) => {
            const rest = param.dotDotDotToken !== undefined ? '...' : '';
            const opt = param.questionToken !== undefined ? '?' : '';
            const init = param.initializer !== undefined ? `=${normalizeAst(param.initializer, localCtx)}` : '';
            return `${rest}${normalizeAst(param.name, localCtx)}${opt}${init}`;
        }).join(',');
        const fingerprint = `${prefix}:${paramSig}:${normalizeAst(helper.body, localCtx)}`;
        const existing = seenHelpers.get(fingerprint);
        if (existing === undefined) {
            seenHelpers.set(fingerprint, {
                name: helper.name,
                file: ctx.relFile,
                line: helper.line,
            });
        } else if (existing.file !== ctx.relFile) {
            ctx.violations.push({
                file: ctx.relFile,
                line: helper.line,
                code: 'MXL027',
                message: `duplicate test helper "${helper.name}" matches "${existing.name}" at ${existing.file}:${existing.line}.`,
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
    const seenTests = new Map<string, FileLocation>();
    const seenHelpers = new Map<string, HelperRecord>();

    const testFiles = collectTestFiles(config, rootReal, lintedFiles);
    for (const filePath of testFiles) {
        const relFile = path.relative(rootReal, filePath).split(path.sep).join('/');
        const content = fs.readFileSync(filePath, 'utf8');
        const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
        const sourceFile = ts.createSourceFile(
            filePath,
            content,
            ts.ScriptTarget.Latest,
            true,
            scriptKind,
        );

        const ctx: FileContext = {
            relFile,
            violations,
        };
        inspectFileNodes(sourceFile, ctx);
        inspectScopeStatements(sourceFile.statements, sourceFile, [], seenTests, ctx);
        checkDuplicateHelpers(sourceFile, seenHelpers, ctx);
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
