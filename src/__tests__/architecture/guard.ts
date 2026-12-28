import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const repository = fileURLToPath(new URL("../../../",import.meta.url));
const kept = fileURLToPath(new URL("./guards/",import.meta.url));
const code = /\.[cm]?[jt]s$/, declaration = /\.d\.[cm]?ts$/;

export interface Found { symbol: string; node: ts.Node }
export interface Guard {
    /** What the rule says, and what to use instead. The one who breaks it reads this. */
    rule: string;
    /** From `sources`. */
    files: readonly string[];
    /** Every place in a file that goes around the rule. `symbol` says what is used there, such as `spawnSync`. */
    find(tree: ts.SourceFile, file: string): Iterable<Found>;
}
/** File, then symbol, then how often. */
type Counts = Record<string, Record<string, number>>;

/** The files with code in these folders of the repository, without tests and without what a build made. */
export function sources(...folders: string[]) {
    return folders.flatMap(folder => readdirSync(join(repository,folder),{recursive:true,withFileTypes:true})
        .filter(entry => entry.isFile() && code.test(entry.name) && !declaration.test(entry.name))
        .map(entry => relative(repository,join(entry.parentPath,entry.name)).split(sep).join("/")))
        .filter(file => !/(^|\/)(__tests__|node_modules|dist|test)\//.test(file)).sort();
}
export const parse = (file: string, text = readFileSync(join(repository,file),"utf8")) =>
    ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,/\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);

/** Every node of a tree. */
export function* nodes(node: ts.Node): Generator<ts.Node> {
    yield node;
    const below: ts.Node[] = [];
    ts.forEachChild(node,child => { below.push(child); });
    for (const child of below) yield* nodes(child);
}
/** The names that a file takes from these modules, `fs` for `node:fs` too. A whole module taken as `x` counts for each `x.name`,
 *  or as `*` if it is given away or read in another way. Types do not count. */
export function* imported(tree: ts.SourceFile, ...modules: string[]): Generator<Found> {
    const wanted = (node: ts.Node | undefined) => node && ts.isStringLiteralLike(node) && modules.includes(node.text.replace(/^node:/,""));
    const whole = new Set<string>();
    const bind = (name: ts.BindingName): Found[] => {
        if (ts.isIdentifier(name)) { whole.add(name.text); return []; }
        return name.elements.flatMap(item => ts.isOmittedExpression(item) ? [] : [{symbol:item.dotDotDotToken ? "*" : (item.propertyName ?? item.name).getText(),node:item}]);
    };
    for (const node of nodes(tree)) {
        if (ts.isImportDeclaration(node) && wanted(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
            const clause = node.importClause, names = clause?.namedBindings;
            if (clause?.name) whole.add(clause.name.text);
            if (names && ts.isNamespaceImport(names)) whole.add(names.name.text);
            if (names && ts.isNamedImports(names)) for (const item of names.elements) {
                if (item.isTypeOnly) continue;
                const symbol = (item.propertyName ?? item.name).text;
                if (symbol === "default") whole.add(item.name.text);
                else yield {symbol,node:item};
            }
        } else if (ts.isExportDeclaration(node) && wanted(node.moduleSpecifier) && !node.isTypeOnly) {
            if (node.exportClause && ts.isNamedExports(node.exportClause)) for (const item of node.exportClause.elements) yield {symbol:(item.propertyName ?? item.name).text,node:item};
            else yield {symbol:"*",node};
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && wanted(node.moduleReference.expression) && !node.isTypeOnly) {
            whole.add(node.name.text);
        } else if (ts.isCallExpression(node) && wanted(node.arguments[0]) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
            || ts.isIdentifier(node.expression) && node.expression.text === "require"
            || ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "getBuiltinModule")) {
            let used: ts.Node = node;
            while (ts.isAwaitExpression(used.parent) || ts.isParenthesizedExpression(used.parent)) used = used.parent;
            const by = used.parent;
            if (ts.isVariableDeclaration(by) && by.initializer === used) yield* bind(by.name);
            else yield {symbol:ts.isPropertyAccessExpression(by) ? by.name.text : "*",node};
        }
    }
    if (whole.size) for (const node of nodes(tree)) {
        if (!ts.isIdentifier(node) || !whole.has(node.text)) continue;
        const by = node.parent;
        // Where the name is made, and where it is only the name of something else.
        if (ts.isImportClause(by) || ts.isNamespaceImport(by) || ts.isImportSpecifier(by) || ts.isImportEqualsDeclaration(by) || ts.isTypeNode(by) || ts.isQualifiedName(by)
            || ts.isVariableDeclaration(by) && by.name === node || ts.isPropertyAccessExpression(by) && by.name === node
            || (ts.isPropertyAssignment(by) || ts.isPropertySignature(by) || ts.isMethodDeclaration(by)) && by.name === node) continue;
        yield {symbol:ts.isPropertyAccessExpression(by) ? by.name.text : ts.isElementAccessExpression(by) && ts.isStringLiteralLike(by.argumentExpression) ? by.argumentExpression.text : "*",node};
    }
}
/** The calls of functions with these names, also as `x.name()`. */
export function* called(tree: ts.SourceFile, ...names: string[]): Generator<Found & {node: ts.CallExpression}> {
    for (const node of nodes(tree)) if (ts.isCallExpression(node)) {
        const symbol = ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : "";
        if (names.includes(symbol)) yield {symbol,node};
    }
}

const sorted = (counts: Counts): Counts => Object.fromEntries(Object.entries(counts).sort(([a],[b]) => a < b ? -1 : 1)
    .map(([file,symbols]) => [file,Object.fromEntries(Object.entries(symbols).sort(([a],[b]) => a < b ? -1 : 1))]));
/** What goes around a rule now, with the places of `file symbol` for the report. */
export interface Present { counts: Counts; places: Record<string, string[]> }

export function look({files,find}: Guard): Present {
    const counts: Counts = {}, places: Record<string, string[]> = {};
    for (const file of files) {
        const tree = parse(file);
        for (const {symbol,node} of find(tree,file)) {
            (counts[file] ??= {})[symbol] = (counts[file][symbol] ?? 0) + 1;
            (places[file + " " + symbol] ??= []).push(file + ":" + (tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1));
        }
    }
    return {counts,places};
}
/** What differs from the list, in words. Empty if nothing does. */
export function compare({counts,places}: Present, allowed: Counts) {
    const more: string[] = [], fewer: string[] = [];
    for (const file of new Set([...Object.keys(counts),...Object.keys(allowed)])) for (const symbol of new Set([...Object.keys(counts[file] ?? {}),...Object.keys(allowed[file] ?? {})])) {
        const is = counts[file]?.[symbol] ?? 0, may = allowed[file]?.[symbol] ?? 0;
        if (is > may) more.push(symbol + ": " + is + " instead of " + may + ", at " + places[file + " " + symbol].join(", "));
        if (is < may) fewer.push(file + " " + symbol + ": " + is + " instead of " + may);
    }
    return {more,fewer};
}
/** Holds a rule in a test. What went around the rule before it existed stands in `guards/<name>.json`, and that list only shrinks:
 *  the test fails for a new place and also for one that is gone but still listed. UPDATE_GUARDS=1 writes the list again.
 *  scripts/check-guards.mjs compares the lists with those of the base branch. */
export function hold(name: string, guard: Guard) { holdPresent(name,guard.rule,look(guard)); }
/** The same for something that is counted in another way than file by file. */
export function holdPresent(name: string, rule: string, present: Present) {
    const path = join(kept,name + ".json");
    if (process.env.UPDATE_GUARDS === "1") {
        writeFileSync(path,JSON.stringify(sorted(present.counts),null,2) + "\n");
        return;
    }
    const {more,fewer} = compare(present,existsSync(path) ? JSON.parse(readFileSync(path,"utf8")) as Counts : {});
    if (more.length) throw new Error(rule + "\n  " + more.join("\n  "));
    if (fewer.length) throw new Error("Better than listed. Run this test with UPDATE_GUARDS=1 and commit guards/" + name + ".json:\n  " + fewer.join("\n  "));
}
