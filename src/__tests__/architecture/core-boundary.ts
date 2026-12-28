import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";

export type CoreLayer = "domain" | "ports" | "application";
export interface CoreBoundary { root: string; language: "mjs" | "ts"; flat?: boolean; providerRoot?: string; }
const layers: readonly CoreLayer[] = ["domain", "ports", "application"];
const hyperVDataModules = new Set([
    "@ccc/hyper-v", "@ccc/hyper-v/index.js",
    "@ccc/hyper-v/low-level", "@ccc/hyper-v/low-level/index.js",
    "@ccc/hyper-v/lifecycle", "@ccc/hyper-v/lifecycle/index.js",
]);
const hyperVPurePlanningModules = new Set(["@ccc/hyper-v/lifecycle", "@ccc/hyper-v/lifecycle/index.js"]);
const hyperVPurePlanners = new Set(["hyperVHostSubnetIsFree", "reconcileHyperVHostNetwork", "planHyperVHostNetworkCleanup"]);
const flowPeerLayers = new Map<string, CoreLayer>([
    ["application/device-flow.mjs", "application"],
    ["domain/device-flow.mjs", "domain"],
    ["ports/device-flow.mjs", "ports"],
    ["domain/operation-limits.mjs", "domain"],
]);
const runtimeNames = new Set([
    "process", "Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
    "setImmediate", "clearImmediate", "queueMicrotask", "fetch", "globalThis", "global",
    "window", "document", "navigator", "performance", "crypto", "console", "Buffer",
    "require", "module", "exports", "__dirname", "__filename", "eval", "Function",
    "XMLHttpRequest", "WebSocket", "Worker", "Deno", "Bun", "Math",
]);
const pureMathMembers = new Set([
    "E", "LN10", "LN2", "LOG10E", "LOG2E", "PI", "SQRT1_2", "SQRT2",
    "abs", "acos", "acosh", "asin", "asinh", "atan", "atanh", "atan2", "cbrt",
    "ceil", "clz32", "cos", "cosh", "exp", "expm1", "floor", "fround", "hypot",
    "imul", "log", "log1p", "log2", "log10", "max", "min", "pow", "round",
    "sign", "sin", "sinh", "sqrt", "tan", "tanh", "trunc",
]);

function layerOf(file: string, boundary: CoreBoundary): CoreLayer | undefined {
    const suffix = relative(resolve(boundary.root), resolve(file));
    if (suffix === ".." || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) return undefined;
    if (boundary.flat) return layers.find(layer => suffix === `${layer}.mjs` || suffix === `${layer}.d.mts`);
    const parts = suffix.split(sep);
    if (boundary.language === "ts" && !layers.includes(parts[0] as CoreLayer)) {
        return layers.find(layer => parts[1] === layer && parts.length >= 3);
    }
    return layers.find(layer => suffix.startsWith(`${layer}${sep}`));
}

/** What the broker and those who wait for it have to agree on. */
const sharedPolicies = new Map([
    ["@ccc/device-lab/device-lab/domain/lifecycle/hyper-v-snapshots.js", ["isSnapshotTool", "snapshotInvocationLimits"]],
    ["@ccc/device-lab/device-lab/domain/ios-session-time.js", ["iosSessionPreparationMs"]],
    ["@ccc/device-lab/providers/domain/ui-source.mjs", ["sourceShowsText"]],
    ["@ccc/device-lab/providers/domain/ios-key.mjs", ["iosKeyText"]],
]);

/** Pure rules that a provider and the broker have to read the same way. Each file is named by itself. */
const sharedProviderRules = [
    "providers/domain/lifecycle/machine-state.mjs", // what a look at a machine means
    "providers/domain/lifecycle/macos-side-instances.mjs", // which further VMs a macOS record holds
    "providers/domain/recorded-file.mjs", // what a look at a recording's file means
    "providers/domain/operation-limits.mjs", // how long a device operation may take
    "providers/domain/macos-vm-size.mjs", // the memory and processors of a macOS machine
    "providers/domain/owned-instance.mjs", // whose machine a name stands for
    "providers/domain/ssh-target.mjs", // which SSH targets are usable
    "providers/domain/device-name.mjs", // which id a name gives
    "providers/domain/android-wireless.mjs", // which Android serials are network addresses
];
function namesSharedProviderRule(specifier: string, file: string): boolean {
    const path = specifier.startsWith(".") ? resolve(dirname(file), specifier).split(sep).join("/") : specifier;
    return sharedProviderRules.some(rule => path === `@ccc/device-lab/${rule}` || path.endsWith(`/packages/device-lab/${rule}`));
}

// Dependency enforcement, not an execution sandbox. Reserved runtime names are
// rejected even when locally bound. Type imports also participate in the graph.
export function coreBoundaryViolations(source: string, file: string, boundary: CoreBoundary): string[] {
    const layer = layerOf(file, boundary);
    if (!layer) return ["source must belong to a core layer"];
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
        boundary.language === "mjs" && !file.endsWith(".d.mts") ? ts.ScriptKind.JS : ts.ScriptKind.TS);
    const errors: string[] = [];
    const purePathImports = new Set<ts.ImportDeclaration>();
    const purePlanningImports = new Set<ts.ImportDeclaration>();
    const purePolicyImports = new Set<ts.ImportDeclaration>();
    const purePathNames = new Set<string>();
    // Reviewed shared policy edges, not a package-wide core exemption.
    if (boundary.language === "mjs" && boundary.providerRoot && layer === "domain"
        && relative(resolve(boundary.root), resolve(file)).split(sep).join("/") === "domain/device-request.mjs") {
        for (const statement of tree.statements) {
            const shared = ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
                ? sharedPolicies.get(statement.moduleSpecifier.text) : undefined;
            if (!shared || !ts.isImportDeclaration(statement)) continue;
            const clause = statement.importClause;
            const bindings = clause?.namedBindings;
            if (clause && !clause.name && !clause.isTypeOnly && bindings && ts.isNamedImports(bindings)
                && bindings.elements.length > 0 && bindings.elements.every(item => !item.isTypeOnly
                    && shared.includes(item.propertyName?.text ?? item.name.text))) {
                purePolicyImports.add(statement);
            }
        }
    }
    if (boundary.language === "ts" && layer !== "ports") for (const statement of tree.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
            || !hyperVPurePlanningModules.has(statement.moduleSpecifier.text)) continue;
        const clause = statement.importClause;
        const bindings = clause?.namedBindings;
        if (clause && !clause.name && bindings && ts.isNamedImports(bindings)
            && bindings.elements.length > 0 && bindings.elements.every(item => item.isTypeOnly
                || hyperVPurePlanners.has(item.propertyName?.text ?? item.name.text))) purePlanningImports.add(statement);
    }
    for (const statement of tree.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
            || !["path", "node:path"].includes(statement.moduleSpecifier.text)) continue;
        const clause = statement.importClause;
        const bindings = clause?.namedBindings;
        if (!clause || clause.name || clause.isTypeOnly || !bindings || !ts.isNamedImports(bindings)
            || bindings.elements.length === 0 || !bindings.elements.every(item => !item.propertyName
                && !item.isTypeOnly && ["join", "win32"].includes(item.name.text))) continue;
        purePathImports.add(statement);
        for (const item of bindings.elements) purePathNames.add(item.name.text);
    }
    const checkImport = (specifier: ts.Node | undefined, typeOnly: boolean, reexport = false) => {
        if (!reexport && boundary.language === "ts" && typeOnly && specifier && ts.isStringLiteral(specifier)
            && hyperVDataModules.has(specifier.text)) return;
        if (!specifier || !ts.isStringLiteral(specifier)) {
            errors.push("dependency must use a relative core path");
            return;
        }
        if (boundary.language === "ts" && !reexport && namesSharedProviderRule(specifier.text, file)) return;
        // MCP composition uses only these accepted provider-core peers. Native
        // provider files and other package imports remain outside the graph.
        const peerSuffix = specifier.text.startsWith("@ccc/device-lab/providers/")
            ? specifier.text.slice("@ccc/device-lab/providers/".length)
            : boundary.providerRoot && specifier.text.startsWith(".")
                ? relative(resolve(boundary.providerRoot), resolve(dirname(file), specifier.text)).split(sep).join("/")
                : undefined;
        const peerLayer = boundary.providerRoot && peerSuffix ? flowPeerLayers.get(peerSuffix) : undefined;
        if (peerLayer) {
            if (!(layer === "application" || peerLayer === "domain" || layer === "ports" && peerLayer === "ports" && typeOnly)) {
                errors.push(`forbidden ${layer} dependency: ${specifier.text}`);
            }
            return;
        }
        if (!specifier.text.startsWith(".")) {
            errors.push("dependency must use a relative core path");
            return;
        }
        const pluginAllowed = boundary.language === "mjs"
            ? specifier.text.endsWith(".mjs") : specifier.text.endsWith(".js");
        const target = layerOf(resolve(dirname(file), specifier.text), boundary);
        const allowed = target && (layer === "application" || target === "domain"
            || layer === "ports" && target === "ports" && typeOnly);
        if (!pluginAllowed || !allowed) errors.push(`forbidden ${layer} dependency: ${specifier.text}`);
    };
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node)) {
            const clause = node.importClause;
            const bindings = clause?.namedBindings;
            const typeOnly = clause?.isTypeOnly === true || (!!bindings && ts.isNamedImports(bindings)
                && !clause?.name && bindings.elements.length > 0 && bindings.elements.every(item => item.isTypeOnly));
            if (!purePathImports.has(node) && !purePlanningImports.has(node) && !purePolicyImports.has(node)) checkImport(node.moduleSpecifier, typeOnly);
        }
        if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
            const typeOnly = node.isTypeOnly || (!!node.exportClause && ts.isNamedExports(node.exportClause)
                && node.exportClause.elements.length > 0 && node.exportClause.elements.every(item => item.isTypeOnly));
            checkImport(node.moduleSpecifier, typeOnly, true);
        }
        if (ts.isImportTypeNode(node)) checkImport(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined, true);
        if (ts.isJSDocImportTag(node)) checkImport(node.moduleSpecifier, true);
        if (ts.isImportEqualsDeclaration(node)) errors.push("import assignment");
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) errors.push("dynamic import");
        if (ts.isMetaProperty(node)) errors.push("runtime meta property");
        if (ts.isIdentifier(node) && purePathNames.has(node.text)) {
            const parent = node.parent;
            const declaration = ts.isImportSpecifier(parent) && parent.name === node;
            const directJoin = node.text === "join" && ts.isCallExpression(parent) && parent.expression === node;
            const directNormalize = node.text === "win32" && ts.isPropertyAccessExpression(parent)
                && parent.expression === node && parent.name.text === "normalize"
                && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
            const propertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
                || (ts.isPropertyAssignment(parent) && parent.name === node)
                || (ts.isMethodDeclaration(parent) && parent.name === node)
                || (ts.isPropertySignature(parent) && parent.name === node);
            if (!declaration && !directJoin && !directNormalize && !propertyName) errors.push(`forbidden path access: ${node.text}`);
        }
        if (ts.isIdentifier(node) && runtimeNames.has(node.text)) {
            const parent = node.parent;
            const propertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
                || (ts.isPropertyAssignment(parent) && parent.name === node)
                || (ts.isMethodDeclaration(parent) && parent.name === node)
                || (ts.isPropertySignature(parent) && parent.name === node);
            const pureMathAccess = node.text === "Math" && ts.isPropertyAccessExpression(parent)
                && parent.expression === node && pureMathMembers.has(parent.name.text);
            const pureDateParse = node.text === "Date" && ts.isPropertyAccessExpression(parent)
                && parent.expression === node && parent.name.text === "parse"
                && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
            const bufferType = node.text === "Buffer" && ts.isTypeReferenceNode(parent) && parent.typeName === node;
            const pureByteLength = node.text === "Buffer" && ts.isPropertyAccessExpression(parent)
                && parent.expression === node && parent.name.text === "byteLength"
                && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
            if (!propertyName && !pureMathAccess && !pureDateParse && !bufferType && !pureByteLength) errors.push(`runtime identifier: ${node.text}`);
        }
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
            && node.expression.text === "Math" && node.name.text === "random") errors.push("implicit randomness");
        if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)
            && node.expression.text === "Math") errors.push("computed Math access");
        ts.forEachChild(node, visit);
        // TypeScript's ordinary child visitor omits JSDoc type dependencies.
        for (const comment of (node as ts.Node & { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? []) visit(comment);
    };
    visit(tree);
    return errors;
}
