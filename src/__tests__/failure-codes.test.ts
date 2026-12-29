import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { codes, kindOf } from "../failure/domain/index.js";

const root = join(import.meta.dirname,"../..");
/** Areas behind the page. The commands of the terminal print their errors themselves. */
const areas = ["account","agent","applet","assistant","automation","board","container","credentials","dashboard","environment","failure","files","git","inbox","integration","live","plugin",
    "project","repository","server","system","talk","task","terminal","thread","tool","web"];
const classes = /^(Ccc|Server|Project|Terminal|Agent|Assistant|Repository|Integration|Plugin|Answered|Automation|Task|Job|Request)Error$/;
/** Functions that make such an error of the code they get, and where they take it. */
const makers: Record<string,number> = {refuse:0,refused:0,unreached:0,stop:0,blocked:0,kill:0,gaveUp:0,problem:0,must:2};
/** Its `stop` ends a Git process and takes the reason, not a code. */
const unrelated = new Set(["src/git/adapters/process.ts"]);
/** Here a code that was thrown elsewhere, or chosen by a plugin, is passed on. Everybody else has to write it down. */
const passing = new Set(["src/account/composition/native.ts","src/agent/presentation/feature.ts","src/applet/presentation/feature.ts","src/live/presentation/feature.ts","src/talk/presentation/feature.ts","src/thread/presentation/feature.ts","src/automation/adapters/sandbox.ts",
    "src/automation/presentation/feature.ts",
    "src/dashboard/presentation/feature.ts","src/environment/composition/container-jobs.ts","src/environment/presentation/feature.ts",
        "src/plugin/adapters/host.ts",
    "src/plugin/adapters/process.ts","src/plugin/application/lifecycle.ts","src/plugin/composition/installed.ts","src/git/adapters/plan.ts",
    "src/git/presentation/feature.ts","src/inbox/presentation/feature.ts","src/integration/adapters/errors.ts","src/integration/adapters/contributed.ts",
    "src/integration/application/starter.ts","src/repository/application/repositories.ts","src/repository/presentation/feature.ts",
        "src/server/adapters/container-lookup.ts","src/server/adapters/containers.ts","src/server/adapters/state.ts",
    "src/server/composition/delegation.ts","src/server/composition/operations.ts","src/terminal/adapters/owner-client.ts","web/app/connection.ts"]);

/** Codes that an expression can stand for. Undefined among them: something else decides it. */
function literals(node: ts.Node | undefined): (string | undefined)[] {
    if (node && ts.isStringLiteralLike(node)) return [node.text];
    if (node && ts.isConditionalExpression(node)) return [...literals(node.whenTrue),...literals(node.whenFalse)];
    if (node && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return [...literals(node.left),
        ...literals(node.right)];
    if (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))) return literals(node.expression);
    return [undefined];
}
/** Zod names its own kinds of issues the same way. */
const isIssue = (node: ts.Node) => ts.isStringLiteralLike(node) && node.text === "custom";
function found(file: string, text: string) {
    const known = new Set<string>(), problems: string[] = [];
    const add = (list: (string | undefined)[]) => { for (const code of list) if (code !== undefined && /^[a-z][a-z-]+$/.test(code)) known.add(code); };
    const visit = (node: ts.Node): void => {
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && classes.test(node.expression.text)) {
            const list = literals(node.arguments?.[0]);
            add(list);
            if (list.includes(undefined) && !passing.has(file)) problems.push(file + ": " + node.getText().slice(0,80));
        }
        if (ts.isCallExpression(node)) {
            const {expression} = node, name = ts.isPropertyAccessExpression(expression) ? expression.name.text : ts.isIdentifier(expression)
                ? expression.text : "";
            if (Object.hasOwn(makers,name) && !unrelated.has(file)) add(literals(node.arguments[makers[name]]));
        }
        if (ts.isPropertyAssignment(node) && node.name.getText() === "code" && !isIssue(node.initializer)) add(literals(node.initializer));
        if (ts.isTypeAliasDeclaration(node) && /ErrorCode$|^IntegrationCode$|^EngineProblem$/.test(node.name.text) && ts.isUnionTypeNode(node.type))
            for (const part of node.type.types) if (ts.isLiteralTypeNode(part)) add(literals(part.literal));
        // What speaks against removing a working copy: code, text, condition.
        if (ts.isArrayLiteralExpression(node) && node.elements.length === 3 && ts.isArrowFunction(node.elements[2])) add(literals(node.elements[0]));
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true));
    return {known,problems};
}
const files = [...areas.map(a => "src/" + a),"web/app"].flatMap(folder => readdirSync(join(root,folder),
    {recursive:true,encoding:"utf8"}).filter(f => f.endsWith(".ts")).map(f => join(folder,f).split("\\").join("/")));

it("knows the kind of every code in the source, and no code that nobody uses", () => {
    const used = new Set<string>(), problems: string[] = [];
    for (const file of files) {
        if (file === "src/failure/domain/kinds.ts") continue;
        const result = found(file,readFileSync(join(root,file),"utf8"));
        for (const code of result.known) used.add(code);
        problems.push(...result.problems);
    }
    expect(problems,"codes that cannot be read from the source").toEqual([]);
    expect([...used].filter(code => !kindOf(code)).sort(),"codes without a kind").toEqual([]);
    expect(Object.values(codes).flat().filter(code => !used.has(code)).sort(),"kinds of unused codes").toEqual([]);
});

it("gives every code one kind", () => {
    const all = Object.values(codes).flat();
    expect(all.filter((code,i) => all.indexOf(code) !== i)).toEqual([]);
    for (const code of ["answered","id-changed","unknown-account","unknown-checkout","unknown-profile","unknown-project","unknown-repository","in-terminal","still-asked","not-agreed","unstaged"])
        expect(kindOf(code),code).toBe("state");
    for (const code of ["base-missing","default-missing"])
        expect(kindOf(code),code).toBe("input");
});

it("finds a code in every way of writing it, and a computed one", () => {
    const {known,problems} = found("x.ts",
        `throw new ServerError(late ? "one" : "two","x"); refuse("three","x"); must(repo,[],"four","x"); const b = {code:"five"};
        type OtherErrorCode = "six" | "seven"; const c = [["eight","text",f => f.x]]; throw new ProjectError(what,"x"); stop();`);
    expect([...known]).toEqual(["one","two","three","four","five","six","seven","eight"]);
    expect(problems).toEqual(["x.ts: new ProjectError(what,\"x\")"]);
});
