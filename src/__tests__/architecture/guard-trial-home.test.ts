import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { trialHome } from "../../../scripts/real-tests/trial-home.cjs";
import { cccHome } from "../../home-layout.js";
import { called, compare, look, nodes, parse, repository, sources, type Found, type Guard } from "./guard.js";

const text = (node: ts.Node) => ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : "";
/** Every place that gives a program a home by hand. */
function* gives(tree: ts.SourceFile): Generator<Found> {
    const names = ["HOME","USERPROFILE"];
    for (const node of nodes(tree)) {
        if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && names.includes(text(node.name) || node.name.getText())) yield {symbol:"HOME",node};
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && /(?:\.|\[["'])(?:HOME|USERPROFILE)(?:["']\])?$/.test(node.left.getText())) yield {symbol:"HOME",node};
        if (ts.isArrayLiteralExpression(node) && node.elements.length === 2 && names.includes(text(node.elements[0]) ?? "") && !ts.isStringLiteralLike(node.elements[1])) yield {symbol:"HOME",node};
        if (/(?:^|\s)(?:HOME|USERPROFILE)=/.test(text(node))) yield {symbol:"HOME",node};
    }
}
function* besideCccHome(tree: ts.SourceFile): Generator<Found> {
    for (const {node} of called(tree,"join","resolve")) if (/homedir\(\)/.test(node.arguments[0]?.getText() ?? "") && /^\.ccc(?:\/|$)/.test(node.arguments[1] ? text(node.arguments[1]) : "")) yield {symbol:".ccc",node};
}
const scripts = ["scripts/real-tests","scripts/acceptance","scripts/durability","scripts/daily","desktop/test"]
    .flatMap(folder => readdirSync(join(repository,folder),{recursive:true,encoding:"utf8"}).map(name => folder + "/" + name.replaceAll("\\","/")))
    .filter(file => /(?<!\.d)\.[cm]?[jt]s$/.test(file) && !/\/node_modules\//.test(file) && file !== "scripts/real-tests/trial-home.cjs");

function holds(guard: Guard, allowed: Record<string,Record<string,number>> = {}) {
    const {more,fewer} = compare(look(guard),allowed);
    expect(more,guard.rule).toEqual([]);
    expect(fewer,"Gone: take it off the list of this test").toEqual([]);
}

it("gives the programs that a script starts a trial home in one place",() => holds({
    rule:"Give a program another home with `...trialHome(folder)` of scripts/real-tests/trial-home.cjs. HOME alone leaves it in the home of the real user on Windows.",
    files:scripts,find:gives,
},{
    "scripts/real-tests/live-screen.mjs":{HOME:1}, // the home inside of a container
    "scripts/acceptance/4.mjs":{HOME:1}, // for a line of a shell that only asks Git
    "scripts/real-tests/level3-broker-isolation.test.ts":{HOME:2}, // values for a function, no program is started
}));

it("asks for ~/.ccc in one place",() => holds({
    rule:"Use `cccHome` of src/home-layout.ts or packages/device-lab/providers/state/ccc-home.mjs. It refuses the home of a real user during a trial.",
    files:sources("src","packages/device-lab/src","packages/device-lab/providers","device-lab-mcp/src","desktop/src"),find:besideCccHome,
}));

it("sees every way to give a home",() => {
    const found = (code: string) => [...gives(parse("x.mjs",code))].length;
    for (const code of ['f({env:{HOME:home}})','f({env:{...process.env,"HOME":home}})','process.env.HOME = home','process.env["HOME"] = home','f("open",["--env","HOME=" + home])','f(`cd x && HOME=${home} y`)','const HOME = "x"; f({HOME})','f(Object.fromEntries([["HOME",home]]))']) expect(found(code),code).toBe(1);
    for (const code of ['const {HOME} = process.env','f(process.env.HOME + "/x")','f({...trialHome(home)})','if (process.env.HOME === home) f()','for (const n of ["HOME","USERPROFILE"]) f(n)']) expect(found(code),code).toBe(0);
    expect([...besideCccHome(parse("x.ts",'join(homedir(),".ccc/devices"); join(homedir(),".ccc"); join(homedir(),".claude"); join(home,".ccc")'))]).toHaveLength(2);
});

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(),"ccc-trial-"))); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(root,{recursive:true,force:true}); });

it("refuses every home outside of the trial, and none without a trial",() => {
    const trial = join(root,"trial"), at = (home: string) => { vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); return cccHome; };
    expect(at(root)()).toBe(join(root,".ccc"));
    vi.stubEnv("CCC_TEST_HOME",trial);
    for (const home of [trial,join(trial,"second"),join(trial,"..second")]) expect(at(home)()).toBe(join(home,".ccc"));
    for (const home of [root,trial + "-2",join(root,"other")]) expect(at(home),home).toThrow("CCC_TEST_HOME is " + trial + ", but the home folder is " + home);
});

it("stops a server and a command that lost their trial home before they write anything",() => {
    const real = join(root,"real"), trial = join(root,"trial");
    for (const folder of [real,trial]) mkdirSync(folder);
    for (const [program,...args] of [["system/composition/server-process.ts","serve"],["index.ts","status"]]) {
        const {status,stderr} = spawnSync(process.execPath,["--import",import.meta.resolve("tsx"),join(repository,"src",program!),...args],
            {cwd:trial,encoding:"utf8",timeout:60000,env:{...process.env,...trialHome(trial),HOME:real,USERPROFILE:real}});
        expect(status,stderr).toBe(1);
        expect(stderr).toContain("CCC_TEST_HOME is " + trial);
        expect(existsSync(join(real,".ccc")),relative(root,real)).toBe(false);
    }
    expect(readdirSync(real)).toEqual([]);
});
