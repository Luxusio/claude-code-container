import ts from "typescript";
import { it } from "vitest";
import { called, hold, imported, nodes, sources } from "./guard.js";

const server = sources("src/server","src/terminal","src/system","src/project","src/dashboard","src/integration","src/repository","src/git","src/agent/adapters","src/agent/application");

it("keeps the server and the owner of the terminals answering",() => hold("server-waits",{
    rule:"One slow program or drive must not stop every terminal and page. Use the form that returns a promise, with a time limit (`spawn`, `readStableProcessStartAsync`, `claimLiveness`).",
    files:server,
    *find(tree) {
        for (const found of imported(tree,"child_process")) if (/Sync$|^\*$/.test(found.symbol)) yield found;
        yield* called(tree,"readStableProcessStart","sessionLockLiveness","processStartToken");
        yield* [...called(tree,"wait")].filter(({node}) => node.expression.getText(tree) === "Atomics.wait");
    },
}));
it("reads the answers of outside services in one place",() => hold("service-answers",{
    rule:"`src/integration/adapters/http.ts` reads an answer completely and tells apart what was refused and what is only away. Ask through it.",
    files:sources("src/integration").filter(file => file !== "src/integration/adapters/http.ts"),
    find:tree => called(tree,"fetch"),
}));
it("changes the settings file only under its lock",() => hold("settings-file",{
    rule:"Change config.json with `updateCccConfig`, which keeps terminal and page from overwriting each other.",
    files:sources("src").filter(file => file !== "src/home-layout.ts"),
    find:tree => [...called(tree,"writeFileSync","renameSync","writeFile","rename")].filter(({node}) => /\bconfigFile\(\)/.test(node.getText(tree))),
}));
it("asks for the folder of a session without a project in one place",() => hold("loose-folder",{
    rule:"Two windows would get the same folder. Use `looseFolder` of `web/app/loose.ts`, which names the window.",
    files:sources("web").filter(file => file !== "web/app/loose.ts"),
    *find(tree) {
        for (const node of nodes(tree)) if (ts.isStringLiteralLike(node) && node.text === "projectLoose") yield {node,symbol:"projectLoose"};
    },
}));
