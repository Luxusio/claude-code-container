import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Preview, Row, Status } from "../git/domain/model.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { BranchActions } from "../../web/git/branch-actions.js";
import { Choices } from "../../web/git/choices.js";
import { CommitBox } from "../../web/git/commit.js";
import { newsOf } from "../../web/git/facts.js";
import { Folder } from "../../web/git/folder.js";
import type { Git } from "../../web/git/git.js";
import { Message } from "../../web/git/message.js";
import { Remotes } from "../../web/git/remotes.js";
import { runDirectly, type SheetHost, type SheetOptions } from "../../web/git/sheet.js";
import { Stashes } from "../../web/git/stash.js";
import { gitSandbox } from "./helpers/git-repository.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });

it("tells the server which requests only read, so that their failure is never reported as a possible change", () => {
    const box = gitSandbox();
    try {
        const {actions} = box.feature();
        const changing = Object.entries(actions).filter(([,action]) => !action.reads).map(([name]) => name).sort();
        expect(changing).toEqual(["gitAuthor","gitCancel","gitInit","gitKeptForget","gitPointAdd","gitPointRemove","gitRun","gitTrust"]);
    } finally { box.close(); }
});

it("names what is different from the view that the user agreed to", () => {
    const file = (path: string, seen: string) => ({id:path,path,code:"M",seen});
    const now = {ids:{index:"2",head:"1"},facts:{files:[file("a","new"),file("b","1")]},warnings:[]} as unknown as Preview;
    expect(newsOf({ids:now.ids,files:now.facts.files},now)).toBeUndefined();
    const news = newsOf({ids:{index:"1",head:"1"},files:[file("a","old"),file("c","1")]},now)!;
    expect(news.read.map(f => f.path),"the user has to see these").toEqual(["a","b"]);
    const text = inPage(news.note).textContent;
    for (const part of ["스테이징한 내용","새로 포함됨  M  b","빠짐  M  c","내용이 바뀜  M  a"]) expect(text).toContain(part);
});

function open() {
    vi.stubGlobal("window",{setTimeout:() => 0});
    const answers: ((value: unknown) => void)[] = [], shown: string[] = [];
    const request = (action: string) => action === "gitRepositories" ? Promise.resolve({repositories:[{checkout:"c",name:"app"}]})
        : new Promise(done => { answers.push(done); });
    const ignore = () => { /* not part of this test */ };
    const folder: Folder = new Folder({request} as unknown as App,{project:"p"},new Choices(ignore),{draw:ignore,references:ignore,readable:ignore,none:ignore,gone:ignore,
        failed(error) { throw error; },async status() { shown.push(folder.status!.stamp); },same:async () => undefined,
        attempt:(_about,work) => work(() => true).then(() => true)});
    return {folder,answers,shown};
}
const state = (stamp: string, more: Partial<Status> = {}) => ({stamp,changes:[],...more}) as unknown as Status;

it("does not go back to an older state whose answer arrives late", async () => {
    const {folder,answers,shown} = open();
    folder.show(true);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const second = folder.poll();
    answers[1](state("new"));
    await second;
    answers[0](state("old"));
    await new Promise(done => setImmediate(done));
    expect(shown).toEqual(["new"]);
    // The same for a folder that is not shown any more.
    const third = folder.poll();
    folder.leave("other");
    answers[2](state("late"));
    await third;
    expect([shown,folder.status]).toEqual([["new"],undefined]);
});

it("sends every step of a change for the folder where it began, and none without a folder", async () => {
    const {folder} = open(), sent: object[] = [], went = vi.fn();
    const app = (folder as unknown as {app: App}).app;
    let answer: (() => void) | undefined;
    const send = (_action: string, {project,checkout,request}: {project?: string; checkout?: string; request?: {remote: string}}) => {
        sent.push([project,checkout,request?.remote]);
        return new Promise(done => { answer = () => done({state:"done"}); });
    };
    app.change = async change => ({value:await change.run(send as never),told:false});
    const steps = ["ra","rb"].map(remote => ({request:{kind:"fetch" as const,remote},seen:{}}));
    await expect(folder.write(steps,{done:() => undefined})).rejects.toMatchObject({code:"unknown-checkout"});
    expect([sent,folder.busy,folder.waits("fetch").size]).toEqual([[],false,0]);
    folder.checkout = "c";
    const written = folder.write(steps,{done:() => undefined,went});
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    folder.leave();
    folder.scope = {project:"other"};
    answer!();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    answer!();
    await written;
    expect([sent,went.mock.calls.length,folder.waits("fetch").size]).toEqual([[["p","c","ra"],["p","c","rb"]],2,0]);
});

it("says why nothing can be changed", () => {
    const {folder} = open();
    expect(folder.blocked).toContain("아직 읽지 못했습니다");
    folder.status = state("1",{running:true});
    expect([folder.locked(),folder.blocked]).toEqual([true,"Git이 이 폴더에서 아직 작업 중입니다."]);
    folder.status = state("2",{untrusted:{id:"x",commands:["a"]}});
    expect(folder.blocked).toContain("먼저 확인하세요");
    folder.status = state("3");
    expect([folder.locked(),folder.blocked]).toEqual([false,""]);
});

const broken = (code = "git-failed") => new RequestError(code,"",undefined,{kind:"outside",action:"gitStatus"});

it("reads the folders and the branches again after a failure", async () => {
    vi.stubGlobal("window",{setTimeout:() => 0});
    const failing = new Set(["gitRepositories","gitReferences"]), sent: string[] = [], again: Record<string,(() => unknown) | undefined> = {};
    const answers: Record<string,unknown> = {gitRepositories:{repositories:[{checkout:"c",name:"app"}]},gitStatus:state("1"),gitReferences:{branches:[]},
        pluginContributed:{contributions:{}}};
    const request = async (action: string) => {
        sent.push(action);
        if (failing.has(action)) throw broken();
        return answers[action];
    };
    const ignore = () => { /* not part of this test */ };
    const attempt: Git["attempt"] = (about,work,options) => {
        again[about] = options?.again;
        return work(() => true).then(() => true,() => false);
    };
    const folder: Folder = new Folder({request} as unknown as App,{project:"p"},new Choices(ignore),{draw:ignore,references:ignore,readable:ignore,none:ignore,gone:ignore,failed:ignore,
        status:() => folder.loadReferences(),same:async () => undefined,attempt});
    folder.show(true);
    await vi.waitFor(() => expect(again.folders).toBeDefined());
    expect([sent,folder.checkout]).toEqual([["gitRepositories"],undefined]);
    failing.delete("gitRepositories");
    await again.folders!();
    expect([folder.checkout,folder.status?.stamp,folder.missed]).toEqual(["c","1",true]);
    failing.clear();
    await folder.loadReferences(true);
    expect([folder.refs,folder.missed]).toEqual([answers.gitReferences,false]);
});

it("keeps the notice of a failed reading until that was read, and offers to read it again", () => {
    const check = vi.fn(), again = vi.fn(), message = new Message({} as App,check), root = inPage(message.root);
    const press = (label: string) => root.all.find(e => e.tag === "button" && e.textContent === label)!.press();
    message.fail(broken(),{about:"branches",again});
    const shown = root.children[0];
    press("다시 시도");
    expect([again.mock.calls.length,check.mock.calls.length]).toEqual([1,0]);
    message.fail(broken(),{about:"branches",again});
    expect(root.children[0],"the same failure does not take the focus from the button").toBe(shown);
    message.done("state");
    expect(root.hidden).toBe(false);
    message.done("branches");
    expect(root.hidden).toBe(true);
    // What the panel repeats by itself does not come back after the user closed it.
    message.fail(broken(),{about:"branches",again});
    message.clear();
    message.fail(broken(),{about:"branches",again,repeat:true});
    expect(root.hidden).toBe(true);
    message.reset();
    message.fail(broken(),{about:"branches",again,repeat:true});
    expect(root.hidden).toBe(false);
});

it("removes the notice of a failed reading together with the choice that it was made for", () => {
    const message = new Message({} as App,vi.fn()), root = inPage(message.root), choices = new Choices(() => message.settle());
    message.fail(broken(),{about:"search",again:vi.fn(),choice:choices.change("commit")});
    choices.change("file");
    expect(root.hidden).toBe(false);
    choices.change("commit");
    expect(root.hidden).toBe(true);
    // Another message has nothing to do with it.
    message.say("done");
    choices.change("commit");
    expect(root.hidden).toBe(false);
});

it("belongs to the latest failure, although the same notice stays", () => {
    const message = new Message({} as App,vi.fn()), root = inPage(message.root), first = vi.fn(), second = vi.fn();
    const choices = new Choices(() => message.settle()), choice = choices.now("commit");
    message.fail(broken(),{about:"commit",again:first,choice:choices.now("file")});
    const shown = root.children[0];
    message.fail(broken(),{about:"commit",again:second,choice});
    choices.change("file");
    expect([root.hidden,root.children[0] === shown]).toEqual([false,true]);
    root.all.find(e => e.tag === "button" && e.textContent === "다시 시도")!.press();
    expect([first.mock.calls.length,second.mock.calls.length]).toEqual([0,1]);
});

it("keeps what was said while an action ran when that action ends", () => {
    const message = new Message({} as App,() => undefined);
    message.say("before");
    const first = message.present();
    first();
    expect(message.root.hidden).toBe(true);
    const second = message.present();
    message.say("the next click has to wait");
    second();
    expect(message.root.hidden).toBe(false);
});

describe("a branch that changes while the user presses",() => {
    const on = (branch: string, more: Partial<Status> = {}) => state(branch,{branch,head:"1",ahead:1,behind:0,...more});
    const main = on("main",{upstream:"origin/main"}), other = on("other");
    /** Presses Push on main. `next`: what the panel reads then. */
    async function press(next: Status) {
        const asked: SheetOptions[] = [], said: string[] = [];
        const folder = {status:main,refs:{remoteNames:["origin"],remotes:[{name:"origin/main"}]},repositories:[],checkout:"c",waits:() => new Map(),
            target:() => ({project:"p",checkout:"c"}),isShown:() => true,
            hold:(work: () => unknown) => work(),async now() { folder.status = next; return next; },async poll() { folder.status = next; }};
        const git = {folder,choices:{now:() => () => true},message:{say:(text: string) => said.push(text),progress:() => () => undefined},tell:(_: unknown, _what: string, text: string) => { said.push(text); },held:(work: () => void) => { work(); },ask:async (o: SheetOptions) => { asked.push(o); }};
        inPage(new Remotes(git as unknown as Git).buttons[3]).press();
        await vi.waitFor(() => expect(asked.length + said.length).toBe(1));
        return {asked:asked[0],said:said[0]};
    }
    /** What becomes of it when the folder is on this branch as the server looks. */
    async function sent(options: SheetOptions, branch: string) {
        const run = vi.fn(async () => ({state:"done" as const})), preview = {ids:{branch,head:"1"},facts:{},warnings:[]} as unknown as Preview;
        await runDirectly({preview:async () => preview,run,after:async () => undefined} as unknown as SheetHost,options,() => true);
        return {runs:run.mock.calls.length,over:options.over!(preview)};
    }
    it("is pushed to its own place, and only after the user has read it",async () => {
        const {asked} = await press(other);
        expect([asked.request(),asked.quick]).toEqual([{kind:"push",remote:"origin",target:"other",upstream:true},false]);
        expect(await sent(asked,"other")).toEqual({runs:0,over:undefined});
        expect((await press(on("",{detached:true}))).said).toContain("보내지 않았습니다");
    });
    it("never goes to the place that was chosen for another one",async () => {
        const {asked} = await press(main);
        expect(asked.request()).toEqual({kind:"push",remote:"origin",target:"main"});
        expect(await sent(asked,"main")).toEqual({runs:1,over:undefined});
        expect(await sent(asked,"other")).toEqual({runs:0,over:expect.stringContaining("main에서 other(으)로 바뀌어 보내지 않았습니다")});
    });
    it("does not get what was pulled for another one",async () => {
        const ask = vi.fn(async (_: SheetOptions) => undefined);
        await new BranchActions({ask} as unknown as Git).merge("refs/remotes/origin/main","origin/main",main);
        expect((await sent(ask.mock.calls[0][0],"other")).over).toContain("합치지 않았습니다");
    });
});

it("still restores other staged files when post-unstage gitStatus fails with offline (M13)", async () => {
    const stagedB = {id:"staged:b.txt",path:"b.txt",layer:"staged",code:"M",seen:"sb"} as Row;
    const unstagedB = {id:"unstaged:b.txt",path:"b.txt",layer:"unstaged",code:"M",seen:"ub"} as Row;
    const unstagedA = {id:"unstaged:a.txt",path:"a.txt",layer:"unstaged",code:"M",seen:"ua"} as Row;
    const initial = state("1",{head:"1",changes:[stagedB,unstagedA]});
    const afterUnstage = state("2",{head:"1",changes:[unstagedB,unstagedA]});
    const steps: string[] = [];
    let nowCalls = 0;
    const folder = {
        status:initial,
        target:() => ({project:"p",checkout:"c"}),
        hold:(work: () => unknown) => work(),
        locked:() => false,
        onlyStaged:async () => new Set<string>(),
        now:async () => {
            nowCalls++;
            if (nowCalls === 1) return initial;
            throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitStatus"});
        },
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            const send = async (action: string) => {
                if (action === "gitStatus") return afterUnstage;
                return {};
            };
            return {value:await run(send,{project:"p",checkout:"c"}),told:false};
        },
        runStep:async ({request}: {request: {kind: string}}) => { steps.push(request.kind); return {state:"done"}; },
        poll:async () => undefined,
    };
    const git = {
        full:true,
        folder,
        runAll:async (all: {request: {kind: string}}[]) => { steps.push(...all.map(s => s.request.kind)); return true; },
        failed:vi.fn(),
        tell:vi.fn(),
        ask:vi.fn(),
    };
    await new Stashes(git as unknown as Git).takeBack([unstagedA]);
    expect(steps).toEqual(["unstage","stage"]);
});

it("still unstages newly staged files in simple save when post-stage gitStatus fails with offline (M13)", async () => {
    const unstagedA = {id:"unstaged:a.txt",path:"a.txt",layer:"unstaged",code:"M",seen:"ua"} as Row;
    const stagedA = {id:"staged:a.txt",path:"a.txt",layer:"staged",code:"M",seen:"sa"} as Row;
    const initial = state("1",{head:"1",changes:[unstagedA]});
    const afterStage = state("2",{head:"1",changes:[stagedA]});
    const steps: string[] = [];
    let nowCalls = 0;
    const folder = {
        status:initial,
        checkout:"c",
        project:"p",
        scope:{project:"p",checkout:"c"},
        target:() => ({project:"p",checkout:"c"}),
        hold:(work: () => unknown) => work(),
        locked:() => false,
        blocked:"",
        now:async () => {
            nowCalls++;
            if (nowCalls === 1) return initial;
            throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitStatus"});
        },
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            const send = async (action: string) => {
                if (action === "gitStatus") return afterStage;
                return {};
            };
            return {value:await run(send,{project:"p",checkout:"c"}),told:false};
        },
        runStep:async ({request}: {request: {kind: string}}) => { steps.push(request.kind); return {state:"done"}; },
        poll:async () => undefined,
    };
    const git = {
        full:false,
        folder,
        choices:{change:() => undefined,now:() => () => true},
        held:(work: () => void) => { work(); },
        runAll:async (all: {request: {kind: string}}[]) => { steps.push(...all.map(s => s.request.kind)); return true; },
        failed:vi.fn(),
        tell:vi.fn(),
        ask:vi.fn(),
    };
    const box = new CommitBox(git as unknown as Git);
    box.draw();
    (box as unknown as {message: {value: string}}).message.value = "msg";
    await (box as unknown as {save(): Promise<void>}).save();
    expect(steps).toEqual(["stage","unstage"]);
    box.end();
});
