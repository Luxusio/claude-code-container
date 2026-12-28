import ts from "typescript";
import { it } from "vitest";
import { called, hold, nodes, parse, sources } from "./guard.js";

const answers = "web/app/answers.ts";
/** The requests whose answer is described there. */
const described = new Set([...nodes(parse(answers))].filter(ts.isInterfaceDeclaration).filter(i => i.name.text === "Answers")
    .flatMap(i => i.members.map(m => (m.name as ts.Identifier).text)));

it("lets only web/app/answers.ts describe the answers that several screens read",() => {
    if (!described.size) throw new Error("No answers were found in " + answers + ".");
    hold("page-answers",{
        rule:"The type of this answer stands in " + answers + ". Leave out the type of the request: it is found by its name. An answer that a second screen reads belongs there too.",
        files:sources("web"),
        *find(tree) {
            for (const {node} of called(tree,"request","send")) {
                const name = node.arguments[0];
                if (node.typeArguments && name && ts.isStringLiteralLike(name) && described.has(name.text)) yield {symbol:name.text,node};
            }
        },
    });
});
