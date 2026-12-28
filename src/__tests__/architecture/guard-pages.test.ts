import ts from "typescript";
import { it } from "vitest";
import { called, hold, nodes, sources } from "./guard.js";

it("lets only web/app/change.ts make the ids of requests",() => {
    hold("page-request-ids",{
        rule:"A request id belongs to one wish of the user: take createIntent, createIntents or createStep from web/app/change.ts. The list has the ids of other things, such as a message or a file.",
        files:sources("web").filter(file => file !== "web/app/change.ts"),
        find:tree => called(tree,"randomUUID"),
    });
});
it("lets only web/app/drafts.ts keep what the user wrote for several things",() => {
    hold("page-drafts",{
        rule:"Take createDrafts or createTexts from web/app/drafts.ts. They follow a session that goes on under another id.",
        files:sources("web").filter(file => file !== "web/app/drafts.ts"),
        *find(tree) {
            for (const node of nodes(tree)) {
                if (!(ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) || !/draft|unsent|typed|edits/i.test(node.name.getText(tree))) continue;
                if (node.initializer && ts.isNewExpression(node.initializer) && node.initializer.expression.getText(tree) === "Map") yield {symbol:node.name.getText(tree),node};
            }
        },
    });
});
it("lets only lateDrawing decide whether a late answer may draw over what the user does",() => {
    hold("page-late-drawing",{
        rule:"Take lateDrawing from web/ui. It draws as soon as the user has left the field. Asking for the focus in place drops the drawing instead.",
        files:sources("web").filter(file => file !== "web/ui/organisms/late.ts"),
        *find(tree) {
            for (const node of nodes(tree)) if (ts.isPrefixUnaryExpression(node) && /\.contains\(document\.activeElement\)$/.test(node.operand.getText(tree))) yield {symbol:"focus",node};
        },
    });
});
