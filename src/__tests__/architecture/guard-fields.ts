import ts from "typescript";
import { nodes, type Found } from "./guard.js";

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
export function* changes(tree: ts.SourceFile, fields: readonly string[]): Generator<Found> {
    for (const node of nodes(tree)) for (const symbol of written(node)) if (symbol !== undefined && fields.includes(symbol)) yield {symbol,node};
}
