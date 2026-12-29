import { describe, expect, it } from "vitest";
import type { GraphRow, Outcome, Preview, References, Request, Status } from "../git/domain/model.js";
import { labelsOf } from "../../web/git/labels.js";
import { Undo, backOf } from "../../web/git/undo.js";
import { Drag } from "../../web/git/drag.js";
import { blocks } from "../../web/git/conflict.js";
import { requestText } from "../../web/git/review.js";
import { agreedTo, isAgreed } from "../../web/git/agreed.js";

type Ref = GraphRow["refs"][number];
const ref = (kind: Ref["kind"], name: string, current?: boolean): Ref => ({kind,name,...(current ? {current} : {})});
const status = (branch: string, head: string, more: Partial<Status> = {}) => ({branch,head,detached:false,changes:[],...more}) as Status;
const done = (head?: string, branch?: string): Outcome => ({state:"done",...(head ? {head} : {}),...(branch ? {branch} : {})});

describe("the names beside a commit",() => {
    const names = (refs: Ref[], remotes = ["origin"]) => labelsOf(refs,remotes).map(l => l.name + ":" + l.refs.map(r => r.kind).join("+") + (l.current ? "*" : ""));
    it("has one label for a branch that is at the same commit here and on its remotes",() => {
        expect(names([ref("remote","origin/main"),ref("remote","up/main"),ref("head","main",true)],["origin","up"])).toEqual(["main:head+remote+remote*"]);
    });
    it("keeps a remote branch of another name, and one whose remote is not known",() => {
        expect(names([ref("remote","origin/old"),ref("head","main"),ref("remote","gone/main")])).toEqual(["main:head","origin/old:remote","gone/main:remote"]);
    });
    it("takes the longest name of a remote that fits",() => {
        expect(names([ref("head","main"),ref("remote","team/a/main")],["team","team/a"])).toEqual(["main:head+remote"]);
        expect(names([ref("head","a/main"),ref("remote","team/a/main")],["team","team/a"])).toEqual(["a/main:head","team/a/main:remote"]);
    });
    it("does not mix a tag with a branch of the same name, and begins with the present branch",() => {
        expect(names([ref("tag","v1"),ref("head","v1"),ref("stash","stash@{0}"),ref("head","main",true)])).toEqual(["main:head*","v1:head","v1:tag","stash@{0}:stash"]);
    });
});

describe("the comments of a review",() => {
    it("tell the session the version, the place and the line of each one",() => {
        const place = {version:"커밋 1234abcd \"합계\"",path:"src/a b.ts",line:3,removed:false,code:"    return sum;"};
        const text = requestText([{...place,words:"반올림하세요."},{...place,line:9,removed:true,code:"x".repeat(500),words:"왜 지웠나요?"}]);
        expect(text).toContain("1. 커밋 1234abcd \"합계\" — src/a b.ts 3행\n> return sum;\n반올림하세요.");
        expect(requestText([{...place,words:"반올림하세요."}],{name:"shop",path:"/w/shop"})).toMatch(/작업 폴더: shop \(.*\/w\/shop, 컨테이너.*\/project.*\)\n/);
        expect(text).toContain("2. 커밋 1234abcd \"합계\" — src/a b.ts 9행 (지운 줄)\n> " + "x".repeat(200) + "\n왜 지웠나요?");
    });
});

describe("the conflicts in a file",() => {
    const marks = (ours: string, theirs: string) => `a\n<<<<<<< HEAD\n${ours}\n=======\n${theirs}\n>>>>>>> b\nz`;
    it("have two sides, unless the line between them stands in the text as well",() => {
        expect(blocks(marks("1","2"))).toEqual([{from:1,to:5,ours:["1"],theirs:["2"]}]);
        expect(blocks(marks("License\n=======\nMIT","2"))).toMatchObject([{unclear:true}]);
        expect(blocks(marks("1","License\n=======\nMIT") + "\n" + marks("1","2")).map(b => !!b.unclear)).toEqual([true,false]);
    });
    it("have the common version between them, unless the line stands before it",() => {
        const three = (ours: string) => blocks(`<<<<<<< a\n${ours}\n||||||| b\n0\n=======\n2\n>>>>>>> c`)[0];
        expect(three("1")).toEqual({from:0,to:6,ours:["1"],base:["0"],theirs:["2"]});
        expect(three("License\n=======\nMIT")).toMatchObject({unclear:true});
    });
    it("can have longer marks, beside which the usual ones are text",() => {
        const text = marks("1","2"), longer = text.replace(/^([<=>])\1{6}/gm,"$&$1$1$1");
        expect(blocks(longer,10)).toEqual([{from:1,to:5,ours:["1"],theirs:["2"]}]);
        expect([blocks(longer),blocks(text,10)]).toEqual([[],[]]);
    });
});

describe("what takes an action back",() => {
    const back = (request: Request, before = status("main","a"), outcome = done("b","main")) => backOf(request,before,outcome)?.request;
    it("knows the opposite of what it can take back",() => {
        expect(back({kind:"commit",message:"x"})).toEqual({kind:"uncommit",commit:"b"});
        expect(back({kind:"switch",branch:"refs/heads/other"})).toEqual({kind:"switch",branch:"refs/heads/main"});
        expect(back({kind:"branch-create",name:"n",from:"a"})).toEqual({kind:"branch-delete",branch:"refs/heads/n"});
        expect(back({kind:"branch-create",name:"n",from:"a",switch:true})).toEqual({kind:"switch",branch:"refs/heads/main"});
        expect(back({kind:"branch-delete",branch:"refs/heads/n"},undefined,{...done("b","n"),upstream:{remote:"origin",merge:"refs/heads/n"}}))
            .toEqual({kind:"branch-create",name:"n",from:"b",restore:{remote:"origin",merge:"refs/heads/n"}});
        expect(back({kind:"branch-rename",branch:"refs/heads/a/b",name:"c"})).toEqual({kind:"branch-rename",branch:"refs/heads/c",name:"a/b"});
        expect(back({kind:"stash",message:"m",untracked:true},undefined,done("s"))).toEqual({kind:"stash-apply",stash:"s",drop:true});
    });
    it("offers nothing where the opposite would be something else",() => {
        expect(back({kind:"commit",message:"x",amend:true})).toBeUndefined();
        expect(back({kind:"commit",message:"x"},status("main",""))).toBeUndefined();
        expect(back({kind:"commit",message:"x"},status("main","a",{operation:{kind:"merge"} as Status["operation"]}))).toBeUndefined();
        expect(back({kind:"switch",branch:"refs/heads/other"},status("","a",{detached:true}))).toBeUndefined();
        expect(back({kind:"push",remote:"origin",target:"main"})).toBeUndefined();
        expect(back({kind:"merge",source:"refs/heads/other",mode:"no-ff"})).toBeUndefined();
    });
    function hands() {
        const asked: Request[] = [], git = {folder:{checkout:"c",status:status("main","a")},ask:async (o: {request(): Request}) => { asked.push(o.request()); },commit:{takeBack:async (commit: string) => { asked.push({kind:"uncommit",commit}); }}};
        const undo = new Undo(git as never);
        const act = (request: Request, head: string, branch: string) => {
            undo.note("c",request,git.folder.status,done(head,branch));
            git.folder.status = status(branch,head);
        };
        return {undo,git,act,asked};
    }
    it("does not take a stash out again that met other changes and was kept",() => {
        const {undo,git,act} = hands();
        act({kind:"stash",message:"m",untracked:true},"s","main");
        act({kind:"commit",message:"x"},"b","main");
        undo.note("c",{kind:"stash-apply",stash:"s",drop:true},git.folder.status,{state:"conflict",head:"b"});
        expect(undo.label).toContain("커밋 취소");
        act({kind:"uncommit",commit:"b"},"a","main");
        expect(undo.label).toBeUndefined();
    });
    it("goes back step by step, and an undo is not one more step",async () => {
        const {undo,act,asked} = hands();
        act({kind:"commit",message:"x"},"b","main");
        act({kind:"switch",branch:"refs/heads/other"},"z","other");
        expect(undo.label).toContain("main");
        await undo.run();
        act(asked[0],"b","main");
        expect(undo.label).toContain("커밋 취소");
        await undo.run();
        expect(asked[1]).toEqual({kind:"uncommit",commit:"b"});
        act({...asked[1],published:true} as Request,"a","main");
        expect(undo.label).toBeUndefined();
    });
    it("offers nothing once the branch has moved, during an operation, or in another folder",() => {
        const {undo,git,act} = hands();
        act({kind:"commit",message:"x"},"b","main");
        git.folder.status = status("main","c");
        expect(undo.label).toBeUndefined();
        git.folder.status = status("main","b",{operation:{kind:"rebase"} as Status["operation"]});
        expect(undo.label).toBeUndefined();
        git.folder.status = status("main","b");
        git.folder.checkout = "d";
        expect(undo.label).toBeUndefined();
        git.folder.checkout = "c";
        expect(undo.label).toContain("커밋 취소");
    });
    it("offers nothing about a stash or a branch that is not there any more",() => {
        const {undo,git,act} = hands(), folder = git.folder as {refs?: Partial<References>};
        const refs = (stash?: string, branch?: string) => { folder.refs = {stashes:stash ? [{sha:stash}] : [],branches:branch ? [{name:branch,ref:"refs/heads/" + branch}] : []} as never; };
        undo.note("c",{kind:"stash",message:"m",untracked:true},git.folder.status,done("s"));
        refs("s");
        expect(undo.label).toContain("Stash");
        refs("another");
        expect([undo.label,undo.run()]).toEqual([undefined,undefined]);
        act({kind:"branch-create",name:"n",from:"a"},"a","main");
        refs(undefined,"n");
        expect(undo.label).toContain("삭제");
        refs();
        expect(undo.label).toBeUndefined();
    });
    it("remembers nothing that stopped with a conflict",() => {
        const {undo,git} = hands();
        undo.note("c",{kind:"switch",branch:"refs/heads/other"},git.folder.status,{state:"conflict",head:"b"});
        expect(undo.label).toBeUndefined();
    });
});

describe("what the user agreed to",() => {
    const look = (ids: Record<string,string>, facts: Preview["facts"]) => ({ids,facts,warnings:[]}) as Preview;
    it("holds for exactly this address in this repository",() => {
        const hook = look({hooks:"1"},{hooks:["pre-commit"]}), push = look({address:"1"},{remoteUrl:"x"});
        // The server asks about hooks, once for each content.
        expect([isAgreed("r",look({hooks:""},{})),isAgreed("r",hook),isAgreed("r",push)]).toEqual([true,true,false]);
        agreedTo("r",hook);
        agreedTo("r",push);
        expect([isAgreed("r",push),isAgreed("other",push),isAgreed("r",look({address:"2"},{remoteUrl:"x"}))]).toEqual([true,false,false]);
    });
});

describe("a branch dropped on another one",() => {
    const branch = (name: string, current = false, remote = false) => ({remote,branch:{name,ref:(remote ? "refs/remotes/" : "refs/heads/") + name,sha:"a",current}}) as never;
    const log: string[] = [];
    const branchActions = {rebase:(ref: string) => log.push("rebase " + ref),
        merge:(ref: string) => log.push("merge " + ref),switchTo:(b: {name: string}, then: () => void) => { log.push("switch " + b.name); then(); }};
    const drag = new Drag({branchActions} as never), labels = (a: never, b: never) => drag.offers(a,b).map(i => i.label);
    it("names only what Git can do",() => {
        expect(labels(branch("a"),branch("main",true))).toEqual(["a을(를) main에 병합","main을(를) a 위로 rebase"]);
        expect(labels(branch("main",true),branch("a"))).toEqual(["a(으)로 전환한 뒤 main 병합","main을(를) a 위로 rebase"]);
        expect(labels(branch("a"),branch("b"))).toEqual(["b(으)로 전환한 뒤 a 병합"]);
        expect(labels(branch("main",true),branch("origin/main",false,true))).toEqual(["main을(를) origin/main 위로 rebase"]);
        expect(labels(branch("a"),branch("origin/a",false,true))).toEqual([]);
        expect(labels(branch("a"),branch("a"))).toEqual([]);
    });
    it("switches before it merges",() => {
        drag.offers(branch("main",true),branch("a"))[0].run();
        expect(log).toEqual(["switch a","merge refs/heads/main"]);
    });
});
