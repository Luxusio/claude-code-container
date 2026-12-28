import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

const looks = /(^|\.)(lstat|fstat|stat)(Sync)?$/, numbers = /^(dev|ino)$/;
const within = (node: ts.Node): ts.Node => ts.isAwaitExpression(node.parent) || ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent) ? within(node.parent) : node;

/** `dev` or `ino` of a look at a file that was taken without {bigint:true}, also through a name in the same file, and types that keep them as numbers. */
function* roundedIdentities(tree: ts.SourceFile): Generator<Found> {
    /** For every block the names that it declares, and whether one of them ever holds a rounded look. */
    const blocks = new Map<ts.Node,Map<string,boolean>>();
    const declares = (node: ts.Node, name: string): Map<string,boolean> | undefined => blocks.get(node)?.has(name) ? blocks.get(node) : node.parent && declares(node.parent,name);
    for (const node of nodes(tree)) if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
        let block: ts.Node = node.parent;
        while (!ts.isBlock(block) && !ts.isFunctionLike(block) && !ts.isSourceFile(block)) block = block.parent;
        blocks.set(block,(blocks.get(block) ?? new Map<string,boolean>()).set(node.name.text,false));
    }
    const isLook = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && looks.test(node.expression.getText(tree));
    const note = (name: ts.Node) => { if (ts.isIdentifier(name)) declares(name,name.text)?.set(name.text,true); };
    const taken = (name: ts.BindingName) => ts.isObjectBindingPattern(name) ? name.elements.filter(item => numbers.test((item.propertyName ?? item.name).getText(tree))) : [];
    for (const node of nodes(tree)) {
        if (isLook(node)) {
            // `exactly` is the name of these options in scripts/install.js.
            const precise = node.arguments.slice(1).some(argument => /\bbigint: ?true\b|^exactly$/.test(argument.getText(tree)));
            const by = within(node).parent;
            if (precise) continue;
            if (ts.isVariableDeclaration(by)) {
                note(by.name);
                for (const item of taken(by.name)) yield {symbol:"stat without bigint",node:item};
            } else if (ts.isBinaryExpression(by) && by.operatorToken.kind === ts.SyntaxKind.EqualsToken) note(by.left);
            else if (ts.isPropertyAccessExpression(by) && numbers.test(by.name.text)) yield {symbol:"stat without bigint",node};
        }
        if (ts.isParameter(node) && /\bStats\b/.test((node.type ?? ts.getJSDocType(node))?.getText(tree) ?? "")) note(node.name);
        if (ts.isPropertySignature(node) && numbers.test(node.name.getText(tree)) && node.type && /\bnumber\b/.test(node.type.getText(tree)) && !/bigint/.test(node.type.getText(tree))) yield {symbol:"number type",node};
    }
    for (const node of nodes(tree)) if (ts.isPropertyAccessExpression(node) && numbers.test(node.name.text) && ts.isIdentifier(node.expression)
        && declares(node,node.expression.text)?.get(node.expression.text)) yield {symbol:"stat without bigint",node};
}
const found = (text: string, file = "x.ts") => [...roundedIdentities(parse(file,text))].length;

it("keeps the numbers of a file whole",() => {
    hold("file-identity",{
        rule:"The numbers of a file (dev, ino) are larger on Windows than an ordinary number holds, so another file can be taken for the old one. "
            + "Look with {bigint:true} and use sameFile or fileStamp of src/file-identity.ts.",
        // The device lab has its own reader in device-lab-file-identity.ts.
        files:sources("src","packages","desktop","scripts").filter(file => !file.startsWith("packages/device-lab/")),
        find:roundedIdentities,
    });
});

it("sees such a look in each form",() => {
    expect(found("const s = statSync(p); same(s.ino);")).toBe(1);
    expect(found("let s; s = await fs.lstat(p); same(s.dev, s.ino);")).toBe(2);
    expect(found("const {ino,size} = fstatSync(fd);")).toBe(1);
    expect(found("same(lstatSync(p).ino);")).toBe(1);
    expect(found("const same = (a: Stats, b: Stats) => a.ino === b.ino;")).toBe(2);
    expect(found("/** @param {import('fs').Stats} a */\nfunction id(a) { return a.ino; }","x.js")).toBe(1);
    expect(found("interface Kept { ino: number }")).toBe(1);
    expect(found("const s = statSync(p,{ bigint: true }), {ino} = lstatSync(p,{bigint:true}); same(s.ino);")).toBe(0);
    expect(found("function a() { const s = statSync(p); same(s.ino); } function b() { const s = statSync(p,{bigint:true}); same(s.ino); }")).toBe(1);
    expect(found("const s = statSync(p); same(s.size);")).toBe(0);
});
