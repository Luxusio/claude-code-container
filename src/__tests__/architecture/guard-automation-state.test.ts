import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

const mutators = new Set(["push","pop","shift","unshift","splice","sort","reverse"]);
const property = (node: ts.Node): string | undefined => ts.isPropertyAccessExpression(node) ? node.name.text
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text
    : ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? property(node.expression) : undefined;
const named = (literal: ts.ObjectLiteralExpression) => literal.properties.map(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined);
/** What an assignment to this writes, also with a pattern. */
const targets = (node: ts.Node): (string | undefined)[] => ts.isArrayLiteralExpression(node) ? node.elements.flatMap(targets)
    : ts.isObjectLiteralExpression(node) ? node.properties.flatMap(p => ts.isPropertyAssignment(p) ? targets(p.initializer) : []) : [property(node)];
function written(node: ts.Node): (string | undefined)[] {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return targets(node.left);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(node.operator)) return targets(node.operand);
    if (ts.isDeleteExpression(node)) return targets(node.expression);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const {expression:on,name} = node.expression;
        if (ts.isIdentifier(on) && on.text === "Object" && name.text === "assign") return node.arguments.slice(1).flatMap(a => ts.isObjectLiteralExpression(a) ? named(a) : []);
        if (mutators.has(name.text)) return [property(on)];
    }
    // A copy with another value.
    if (ts.isObjectLiteralExpression(node) && node.properties.some(p => ts.isSpreadAssignment(p) && ts.isIdentifier(p.expression))) return named(node);
    return [];
}
/** Every place that changes one of these fields. */
function* changes(tree: ts.SourceFile, fields: readonly string[]): Generator<Found> {
    for (const node of nodes(tree)) for (const symbol of written(node)) if (symbol !== undefined && fields.includes(symbol)) yield {symbol,node};
}

// Listed: a new rule in `rules.ts`, the step from version 1 of the file in `adapters/state.ts`, and answers for the page in `feature.ts`, which nobody stores.
it("lets only one function change the state of a rule",() => hold("automation-state",{
    rule:"Whether a rule is on, what runs and what can be taken back changes only in `nextRule` (src/automation/domain/rule-state.ts). Send it an event.",
    files:sources("src/automation").filter(file => file !== "src/automation/domain/rule-state.ts"),
    find:tree => changes(tree,["enabled","active","draft","versions","reviewed","since","on","by","stopped"]),
}));

it("lets only one function change what the main agent may do by itself",() => hold("assistant-state",{
    rule:"What the main agent works on, what got no answer and whether it is stopped changes only in `nextTurns` (src/assistant/domain/turns.ts). Send it an event.",
    files:sources("src/assistant").filter(file => file !== "src/assistant/domain/turns.ts"),
    find:tree => changes(tree,["turns","stopped","turn","lost","notice"]),
}));

it("sees every way to change a field",() => {
    const found = (text: string) => [...changes(parse("x.ts",text),["on"])].map(f => f.symbol);
    for (const text of ["r.on = 1","r.on ??= 1","r['on'] = 1","r!.on++","delete r.on","Object.assign(r,{on:1})","[r.on] = [1]","({a:r.on} = {a:1})","r.on.push(1)","x = {...r,on:1}"]) expect(found(text),text).toEqual(["on"]);
    for (const text of ["r.on === 1","x = {on:1}","f(r.on)","const on = 1","r.off = 1"]) expect(found(text),text).toEqual([]);
});
