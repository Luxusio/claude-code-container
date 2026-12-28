import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { codes } from "../failure/domain/index.js";
import { RequestError } from "../../web/app/contract.js";
import { explain, saysWay } from "../../web/app/errors.js";
import { commandOf, installs, installNext } from "../../web/app/installs.js";
import "../../web/app/messages.js";

// Whoever meets a failure has to learn what to do now, or that nothing is left to do.
const web = join(import.meta.dirname,"../../web");
const texts = (file: string) => {
    const source = ts.createSourceFile(file,readFileSync(join(web,file),"utf8"),ts.ScriptTarget.Latest,true), found: [string,string][] = [];
    const table = (node: ts.Node | undefined): void => {
        if (!node) return;
        if (!ts.isObjectLiteralExpression(node)) return ts.forEachChild(node,table);
        for (const p of node.properties) {
            if (ts.isSpreadAssignment(p)) { table(p.expression); continue; }
            const text = p.getText();
            // A button that leads on says it as well.
            if (/[가-힣]/.test(text) && !/\bnext:/.test(text)) found.push([file + " " + (p.name?.getText() ?? ""),text]);
        }
    };
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && (node.expression.getText() === "register" || node.expression.getText() === "Object.assign" && node.arguments[0].getText() === "common")) table(node.arguments[1]);
        if (ts.isVariableDeclaration(node) && node.name.getText() === "common" && node.initializer && ts.isObjectLiteralExpression(node.initializer)) table(node.initializer);
        ts.forEachChild(node,visit);
    };
    visit(source);
    return found;
};
it("says in every text of the page what the user can do", () => {
    const all = readdirSync(web,{recursive:true,encoding:"utf8"}).filter(f => f.endsWith(".ts")).flatMap(texts);
    expect(all.length).toBeGreaterThan(120);
    expect(all.filter(([,text]) => !saysWay(text.replace(/["`]/g," "))).map(([name]) => name)).toEqual([]);
});
it("adds it to a text of the server or of a plugin that does not say it, and says something for every code", () => {
    const shown = (code: string, original: string, kind: "input" | "outside" = "outside") => explain(new RequestError(code,"",undefined,{kind,original}))!;
    expect(shown("crashed","플러그인이 멈췄습니다.").text).toBe("플러그인이 멈췄습니다. 잠시 뒤 다시 시도하세요. 계속되면 여기에 나온 프로그램이나 서비스를 확인하세요.");
    expect(shown("invalid-name","쓸 수 없는 이름입니다: a","input").text).toBe("쓸 수 없는 이름입니다: a. 입력하거나 고른 내용을 고친 뒤 다시 시도하세요.");
    expect(shown("crashed","멈췄습니다. 다시 켜세요.").text).toBe("멈췄습니다. 다시 켜세요.");
    expect(shown("switch-refused","먼저 커밋하세요: 가격.md").text).toBe("먼저 커밋하세요: 가격.md");
    for (const [kind,list] of Object.entries(codes)) for (const code of list) {
        const said = explain(new RequestError(code,"",undefined,{kind:kind as "input"}));
        if (said && kind !== "defect") expect(said.next || saysWay(said.text),code).toBeTruthy();
        expect(said?.title ?? "").not.toContain("외부");
    }
});
it("names the missing command and offers to install it", () => {
    const shown = (tool?: string) => explain(new RequestError("runtime-missing","",tool ? {tool} : undefined,{kind:"outside",action:"sessionStart",original:"English"}))!;
    expect(shown("claude")).toMatchObject({title:"필요한 도구가 없습니다",text:expect.stringMatching(/Claude Code[^]*claude 명령[^]*Claude 앱[^]*설치하거나[^]*Docker/),next:{label:"Claude Code 설치",panel:"install",scope:{tool:"claude"}}});
    expect(shown("agy").next).toEqual(installNext("antigravity"));
    expect(shown("other")).toMatchObject({text:expect.stringContaining("other 명령을 찾지 못했습니다")});
    expect([shown("other").next,shown().next]).toEqual([undefined,undefined]);
    for (const tool of Object.keys(installs)) {
        expect(commandOf(tool,"win32")).toMatch(/^(powershell .*https:\/\/|npm install -g @)/);
        for (const platform of ["linux","darwin"]) expect(commandOf(tool,platform)).toMatch(/^(curl -fsSL https:\/\/|npm install -g @)/);
    }
});
it("offers to try again only where that can help", () => {
    const useless = (code: string) => explain(new RequestError(code,"",undefined,{kind:"outside"}))?.useless;
    expect([useless("time-limit"),useless("stash-partial"),useless("timeout")]).toEqual([true,true,undefined]);
});
it("shows what a program has written about its failure, and sends the user there", () => {
    const refused = (output: string, text = "커밋하지 못했습니다.") => explain(new RequestError("commit-failed","",{output},{kind:"outside",original:text}))!;
    expect(refused("lint: 1 error")).toMatchObject({output:"lint: 1 error",text:"커밋하지 못했습니다. 아래에 나온 이유를 확인해 고친 뒤 다시 시도하세요."});
    expect(refused("lint: 1 error","막혔습니다. 다시 여세요.").text).toBe("막혔습니다. 다시 여세요.");
    expect(refused("")).not.toHaveProperty("output");
});
