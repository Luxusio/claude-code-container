import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Preview, Row, Status } from "../git/domain/model.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { createChange } from "../../web/app/change.js";
import { BranchActions, otherBranch } from "../../web/git/branch-actions.js";
import { Branches } from "../../web/git/branches.js";
import { Changes } from "../../web/git/changes.js";
import { Choices } from "../../web/git/choices.js";
import { CommitBox } from "../../web/git/commit.js";
import { Compare } from "../../web/git/compare.js";
import { Conflicts } from "../../web/git/conflicts.js";
import { spotsOf } from "../../web/git/diff.js";
import { Drag } from "../../web/git/drag.js";
import { factsOf, newsOf } from "../../web/git/facts.js";
import { Folder } from "../../web/git/folder.js";
import type { Git } from "../../web/git/git.js";
import { Message } from "../../web/git/message.js";
import { Points } from "../../web/git/points.js";
import { mount as mountGitPanel } from "../../web/git/panel.js";
import { Remotes } from "../../web/git/remotes.js";
import { Review, relocateNotes } from "../../web/git/review.js";
import { runDirectly, type SheetHost, type SheetOptions } from "../../web/git/sheet.js";
import { Stashes } from "../../web/git/stash.js";
import { Undo } from "../../web/git/undo.js";
import { markTold } from "../../web/app/errors.js";
import { gitSandbox } from "./helpers/git-repository.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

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

it("still restores other staged files when post-unstage gitStatus fails with offline inside one change (M8 & M13)", async () => {
    const stagedB = {id:"staged:b.txt",path:"b.txt",layer:"staged",code:"M",seen:"sb"} as Row;
    const unstagedB = {id:"unstaged:b.txt",path:"b.txt",layer:"unstaged",code:"M",seen:"ub"} as Row;
    const unstagedA = {id:"unstaged:a.txt",path:"a.txt",layer:"unstaged",code:"M",seen:"ua"} as Row;
    const initial = state("1",{head:"1",changes:[stagedB,unstagedA]});
    const afterUnstage = state("2",{head:"1",changes:[unstagedB,unstagedA]});
    const steps: string[] = [];
    let statusCalls = 0;
    const folder = {
        status:initial,
        target:() => ({project:"p",checkout:"c"}),
        hold:(work: () => unknown) => work(),
        locked:() => false,
        now:async () => { throw new RequestError("aborted","disposed"); },
        onlyStaged:async () => { throw new RequestError("aborted","disposed"); },
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            const send = async (action: string) => {
                if (action === "gitStatus") {
                    statusCalls++;
                    if (statusCalls === 1) return initial;
                    if (statusCalls === 2) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitStatus"});
                    return afterUnstage;
                }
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
        runAll:async () => { throw new Error("should run inside folder.change"); },
        failed:vi.fn(),
        tell:vi.fn(),
        ask:vi.fn(),
    };
    await new Stashes(git as unknown as Git).takeBack([unstagedA]);
    expect(steps).toEqual(["unstage","stage"]);
});

it("still unstages newly staged files in simple save when post-stage gitStatus fails with offline inside one change (M8 & M13)", async () => {
    const unstagedA = {id:"unstaged:a.txt",path:"a.txt",layer:"unstaged",code:"M",seen:"ua"} as Row;
    const stagedA = {id:"staged:a.txt",path:"a.txt",layer:"staged",code:"M",seen:"sa"} as Row;
    const initial = state("1",{head:"1",changes:[unstagedA]});
    const afterStage = state("2",{head:"1",changes:[stagedA]});
    const steps: string[] = [];
    let statusCalls = 0;
    const folder = {
        status:initial,
        checkout:"c",
        project:"p",
        scope:{project:"p",checkout:"c"},
        target:() => ({project:"p",checkout:"c"}),
        hold:(work: () => unknown) => work(),
        locked:() => false,
        blocked:"",
        now:async () => { throw new RequestError("aborted","disposed"); },
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            const send = async (action: string) => {
                if (action === "gitStatus") {
                    statusCalls++;
                    if (statusCalls === 1) return initial;
                    if (statusCalls === 2) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitStatus"});
                    return afterStage;
                }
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
        runAll:async () => { throw new Error("should run inside folder.change"); },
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

it("continues stageAll past 1000 rows even when browser tab is hidden (isShown true, visible false) (M5)", async () => {
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const batch1 = Array.from({length:1000},(_,i) => ({id:"u" + i,path:"f" + i,layer:"unstaged",code:"M",seen:"s" + i}) as Row);
    const extra = {id:"u1000",path:"f1000",layer:"unstaged",code:"M",seen:"s1000"} as Row;
    const status1 = state("1",{changes:batch1}), status2 = state("2",{changes:[extra]});
    const stagedCounts: number[] = [];
    const folder = {
        status:status1,
        visible:false,
        isShown:() => true,
        isAt:() => true,
        locked:() => false,
        target:() => ({project:"p",checkout:"c"}),
        now:async () => status2,
    };
    const git = {
        full:true,
        folder,
        choices:{now:() => () => true,change:() => undefined},
        runAll:async (steps: {request: {files?: string[]}}[]) => { stagedCounts.push(steps[0].request.files?.length ?? 0); return true; },
        failed:vi.fn(),
        compare:{openRow:vi.fn()},
        stashes:{takeBack:vi.fn()},
    };
    const changes = new Changes(git as unknown as Git);
    await (changes as unknown as {stageAll(w: (r: Row) => boolean): Promise<void>}).stageAll(r => r.layer !== "staged");
    expect(stagedCounts).toEqual([1000,1]);
});

it("does not say Push cancelled when cancel is pressed during post-push poll after gitRun started (M6)", async () => {
    const main = state("main",{branch:"main",head:"1",ahead:1,behind:0,upstream:"origin/main"});
    const said: string[] = [];
    let releaseAfter!: () => void;
    const folder = {
        status:main,
        refs:{remoteNames:["origin"],remotes:[{name:"origin/main"}]},
        repositories:[],
        checkout:"c",
        scope:{project:"p",checkout:"c"},
        waits:() => new Map(),
        target:() => ({project:"p",checkout:"c"}),
        isShown:() => true,
        hold:(work: () => unknown) => work(),
        now:async () => main,
        poll:async () => undefined,
    };
    const git = {
        folder,
        app:{change:vi.fn()},
        choices:{now:() => () => true},
        message:{say:(text: string) => said.push(text),progress:() => () => undefined},
        tell:(_: unknown, _what: string, text: string) => { said.push(text); },
        held:(work: () => void) => { work(); },
        ask:async (o: SheetOptions) => {
            await runDirectly({
                about:"p c",
                preview:async () => ({ids:{branch:"main",head:"1"},facts:{},warnings:[]}) as unknown as Preview,
                run:async () => ({state:"done" as const}),
                after:() => new Promise<void>(r => { releaseAfter = r; }),
                failed:vi.fn(),
            } as unknown as SheetHost,o,() => true);
        },
    };
    const remotes = new Remotes(git as unknown as Git);
    inPage(remotes.buttons[3]).press();
    await vi.waitFor(() => expect(releaseAfter).toBeDefined());
    // Cancel pressed while post-push poll (`after`) is still pending:
    remotes.draw();
    expect(remotes.buttons[4].hidden).toBe(true);
    await (remotes as unknown as {cancel(t?: object): Promise<void>}).cancel({project:"p",checkout:"c"});
    releaseAfter();
    await new Promise(r => setTimeout(r,10));
    expect(said.some(s => s.includes("Push를 취소했습니다"))).toBe(false);
});

it("sends restore/unstage even when gitStatus reports running instead of silently skipping (M7)", async () => {
    const stagedB = {id:"staged:b.txt",path:"b.txt",layer:"staged",code:"M",seen:"sb"} as Row;
    const unstagedB = {id:"unstaged:b.txt",path:"b.txt",layer:"unstaged",code:"M",seen:"ub"} as Row;
    const unstagedA = {id:"unstaged:a.txt",path:"a.txt",layer:"unstaged",code:"M",seen:"ua"} as Row;
    const initial = state("1",{head:"1",changes:[stagedB,unstagedA]});
    const busyAfterUnstage = state("2",{head:"1",running:true,changes:[unstagedB,unstagedA]});
    const steps: string[] = [];
    const folder = {
        status:initial,
        target:() => ({project:"p",checkout:"c"}),
        hold:(work: () => unknown) => work(),
        locked:(s?: Status) => !!s?.running,
        onlyStaged:async () => new Set<string>(),
        now:async () => initial,
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            let statusCalls = 0;
            const send = async (action: string) => {
                if (action === "gitStatus") {
                    statusCalls++;
                    if (statusCalls === 1 && steps.length === 0) return initial;
                    if (statusCalls === 2) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitStatus"});
                    return busyAfterUnstage;
                }
                return {};
            };
            return {value:await run(send,{project:"p",checkout:"c"}),told:false};
        },
        runStep:async ({request}: {request: {kind: string}}) => { steps.push(request.kind); return {state:"done"}; },
        poll:async () => undefined,
    };
    const git = {full:true,folder,runAll:async () => true,failed:vi.fn(),tell:vi.fn(),ask:vi.fn()};
    await new Stashes(git as unknown as Git).takeBack([unstagedA]);
    expect(steps).toEqual(["unstage","stage"]);

    // Also covers CommitBox.unstageMatching & unstageUndone when gitStatus reports running: true.
    const commitSteps: string[] = [];
    const stagedA = {id:"staged:a.txt",path:"a.txt",layer:"staged",code:"M",seen:"sa"} as Row;
    const busyWithStaged = state("3",{head:"newhead",running:true,changes:[stagedA]});
    const commitFolder = {
        status:busyWithStaged,
        checkout:"c",
        scope:{project:"p",checkout:"c"},
        target:() => ({project:"p",checkout:"c"}),
        hold:(work: () => unknown) => work(),
        locked:(s?: Status) => !!s?.running,
        blocked:"",
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            const send = async (action: string) => action === "gitStatus" ? busyWithStaged : {facts:{ignored:[]}};
            return {value:await run(send,{project:"p",checkout:"c"}),told:false};
        },
        runStep:async ({request}: {request: {kind: string}}) => { commitSteps.push(request.kind); return {state:"done"}; },
        poll:async () => undefined,
    };
    const commitGit = {full:false,folder:commitFolder,choices:{change:() => undefined,now:() => () => true},held:(w: () => void) => w(),failed:vi.fn()};
    const box = new CommitBox(commitGit as unknown as Git);
    await (box as unknown as {unstageMatching(m: (r: Row) => boolean, t: object, rep: boolean): Promise<void>}).unstageMatching(r => r.path === "a.txt",{project:"p",checkout:"c"},true);
    await (box as unknown as {unstageUndone(t: object, c: string): Promise<void>}).unstageUndone({project:"p",checkout:"c"},"oldhead");
    expect(commitSteps).toEqual(["unstage","unstage"]);
    box.end();
});

it("gives the empty points record button data-key='record' so lateDrawing updates right after recording (M10)", async () => {
    const folder = {scope:{project:"p",session:"s1"},read:async () => ({points:[]})};
    const git = {
        folder,
        choices:{now:() => () => true},
        held:(work: () => void) => { work(); },
        attempt:async (_about: string, work: (current: () => boolean) => Promise<void>) => { await work(() => true); return true; },
        message:{done:vi.fn()},
        app:{change:vi.fn()},
    };
    const points = new Points(git as unknown as Git);
    await points.load();
    await vi.waitFor(() => expect(inPage(points.root).all.some(e => e.textContent === "지금 상태 기록")).toBe(true));
    const btn = inPage(points.root).all.find(e => e.tag === "button" && e.textContent === "지금 상태 기록")!;
    expect(btn.dataset.key).toBe("record");
});

it("tracks unanswered commits and commitButton busy state per folder (L12 & L13)", async () => {
    let checkout = "c1", headBy: Record<string,string> = {c1:"1".repeat(40),c2:"2".repeat(40)};
    const releaseCommit: Record<string,() => void> = {};
    const statusOf = (c: string) => state("s-" + c,{head:headBy[c],changes:[{id:"s:" + c,path:"a.txt",layer:"staged",code:"M",seen:"1"} as Row]});
    const folder = {
        get checkout() { return checkout; },
        get scope() { return {project:"p",checkout}; },
        get status() { return statusOf(checkout); },
        blocked:"",
        busy:false,
        target:() => ({project:"p",checkout}),
        read:async (_action: string, {commit}: {commit: string}) => ({sha:commit,parents:commit === "3".repeat(40) ? ["1".repeat(40)] : [],subject:"for c1",body:"",files:[]}),
    };
    const asked: {target: string; lost?: () => Promise<boolean>}[] = [];
    const git = {
        full:true,
        folder,
        choices:{change:() => undefined,now:() => () => true},
        held:(work: () => void) => { work(); },
        message:{say:vi.fn()},
        ask:(o: SheetOptions) => {
            const c = o.target!.checkout;
            asked.push({target:c,lost:o.lost});
            return new Promise<void>(r => { releaseCommit[c] = r; });
        },
    };
    const box = new CommitBox(git as unknown as Git);
    box.draw();
    const msg = (box as unknown as {message: HTMLTextAreaElement}).message;
    const btn = (box as unknown as {commitButton: HTMLButtonElement}).commitButton;
    // Start commit in c1 -> c1 button busy; switch to c2 -> c2 button NOT busy and accepts a commit!
    msg.value = "for c1";
    (box as unknown as {drafts: {set(id: string, v: string): void}}).drafts.set("c1","for c1");
    box.draw();
    inPage(btn).press();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(btn.getAttribute("aria-busy")).toBe("true");
    checkout = "c2";
    box.draw();
    msg.value = "for c2";
    (box as unknown as {drafts: {set(id: string, v: string): void}}).drafts.set("c2","for c2");
    box.draw();
    expect(btn.getAttribute("aria-busy")).toBeNull();
    inPage(btn).press();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    // Trigger lost on c1, then commit in c2, then return to c1 with new head -> recall MUST still recognize c1's commit (L12)!
    await asked[0].lost?.();
    releaseCommit.c1();
    releaseCommit.c2();
    await new Promise(r => setTimeout(r,10));
    checkout = "c1";
    headBy.c1 = "3".repeat(40);
    box.draw();
    expect(await box.recall()).toBe(true);
    expect(msg.value).toBe("");
    box.end();
});

it("pull completes fetch + status + merge inside one change even after panel disposal (L9) and ignores already-told errors (L8)", async () => {
    const before = state("1",{branch:"main",head:"1",upstream:"origin/main",behind:0});
    const after = state("2",{branch:"main",head:"1",upstream:"origin/main",behind:2});
    const events: string[] = [];
    const folder = {
        status:before,
        refs:{remoteNames:["origin"],remotes:[{name:"origin/main"}]},
        target:() => ({project:"p",checkout:"c"}),
        isShown:() => false,
        locked:() => false,
        isBusy:() => false,
        waits:() => new Map(),
        change:async (_about: string, _done: unknown, run: (send: (action: string, params?: object) => Promise<unknown>, at: object) => Promise<unknown>) => {
            const send = async (action: string) => {
                events.push(action);
                if (action === "gitStatus") return after;
                return {};
            };
            return {value:await run(send,{project:"p",checkout:"c"}),told:false};
        },
        runStep:async ({request}: {request: {kind: string}}) => { events.push("step:" + request.kind); return {state:"done"}; },
        poll:async () => undefined,
        // Panel was disposed, so folder.now() via app.request would have aborted before L9!
        now:async () => { throw new RequestError("aborted","aborted"); },
    };
    const told: string[] = [];
    const git = {
        folder,
        message:{say:vi.fn(),progress:() => () => undefined},
        tell:(_: unknown, _w: string, text: string) => { told.push(text); },
        failed:vi.fn(),
        branchActions:{merge:async () => { events.push("merge"); }},
    };
    await (new Remotes(git as unknown as Git) as unknown as {pull(): Promise<void>}).pull();
    expect(events).toEqual(["step:fetch","gitStatus","merge"]);

    // L8: an error already marked told by app.change must not trigger a second failed/tell notice in pull().
    const cancelled = new RequestError("cancelled","cancelled",undefined,{kind:"state",original:"취소됨"});
    markTold(cancelled);
    folder.change = async () => { throw cancelled; };
    await (new Remotes(git as unknown as Git) as unknown as {pull(): Promise<void>}).pull();
    expect(told).toEqual([]);
    expect(git.failed).not.toHaveBeenCalled();
});

it("uses before status fallback for undo (L11), skips duplicate wasTold errors (L8), and survives panel disposal in quick preview without cancelling pre-aborted signals (M8/L9)", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",{setTimeout:() => 0});
    Object.assign(document,{removeEventListener:() => undefined});
    const proto = StandInElement.prototype as unknown as {removeEventListener?: () => void};
    if (!proto.removeEventListener) vi.spyOn(StandInElement.prototype,"addEventListener");
    Object.defineProperty(StandInElement.prototype,"removeEventListener",{value:() => undefined,configurable:true,writable:true});
    const sent: string[] = [];
    let changeShouldFail: unknown;
    const app = {
        request:async (action: string) => {
            sent.push("req:" + action);
            throw new RequestError("aborted","panel disposed");
        },
        change:async <T>({run}: {run: (send: (action: string, params?: object) => Promise<unknown>) => Promise<T>}) => {
            if (changeShouldFail) throw changeShouldFail;
            const value = await run(async (action: string) => {
                sent.push("chg:" + action);
                if (action === "gitPreview") return {ids:{head:"1"},facts:{},warnings:[]};
                if (action === "gitRun") return {state:"done",commit:"2"};
                return {};
            });
            return {value,told:false};
        },
        onEvents:() => () => undefined,
        failed:vi.fn(),
        say:vi.fn(),
        open:vi.fn(),
    } as unknown as App;
    const root = document.createElement("div");
    Object.assign(root,{prepend:(...nodes: Node[]) => root.append(...nodes)});
    const panel = mountGitPanel(root,app,{project:"p",checkout:"c"}) as unknown as {
        folder: Folder;
        undo: {note: ReturnType<typeof vi.fn>};
        message: {fail: ReturnType<typeof vi.fn>; say: ReturnType<typeof vi.fn>};
        ask(o: SheetOptions): Promise<void>;
        failed(e: unknown, t?: object, w?: string): void;
        runAll(steps: unknown[], o?: object): Promise<boolean>;
        dispose(): void;
    };
    const undoNote = vi.spyOn(panel.undo,"note");
    const msgFail = vi.spyOn(panel.message,"fail");
    const before = state("before",{head:"1",branch:"main"});
    const target = {project:"p",checkout:"c",common:"/repo/.git"};
    // M8/L9 + L11: panel is at (p, c) with status undefined (re-reading after switch/dispose), quick ask runs preview via change (not aborted app.request) and passes `before` to undo.note.
    panel.folder.checkout = "c";
    panel.folder.status = undefined;
    await panel.ask({title:"커밋",action:"커밋",quick:true,target,before,request:() => ({kind:"commit",message:"m"})});
    expect(sent).toEqual(["chg:gitPreview","chg:gitRun"]);
    expect(undoNote).toHaveBeenCalledWith("c",{kind:"commit",message:"m"},before,{state:"done",commit:"2"});

    // M8: pre-aborted signal rejects immediately without firing gitCancel or gitPreview.
    sent.length = 0;
    const aborted = new AbortController();
    aborted.abort();
    await panel.ask({title:"Push",action:"Push",quick:true,target,before,signal:aborted.signal,request:() => ({kind:"push",remote:"origin",target:"main"})});
    expect(sent).toEqual([]);

    // L8: wasTold error is ignored by panel.failed, panel.runAll, and quick ask's changed handler.
    const toldErr = new RequestError("changed","changed",undefined,{kind:"state"});
    markTold(toldErr);
    panel.failed(toldErr,target,"커밋");
    expect(app.failed).not.toHaveBeenCalled();
    expect(msgFail).not.toHaveBeenCalled();
    changeShouldFail = toldErr;
    expect(await panel.runAll([{request:{kind:"fetch",remote:"origin"},seen:{}}],{target})).toBe(false);
    expect(app.failed).not.toHaveBeenCalled();
    expect(msgFail).not.toHaveBeenCalled();
    panel.dispose();
});

it("reports affected files when staging restore fails during server restart in stash.takeBack and commit.save (R4 M7)", async () => {
    const aUnstaged = {id:"u:a",path:"a.txt",layer:"unstaged",code:"M",seen:"1"} as Row;
    const bStaged = {id:"s:b",path:"b.txt",layer:"staged",code:"M",seen:"2"} as Row;
    const offline = (action: string) => new RequestError("offline","offline",undefined,{kind:"outside",action});

    // 1) stash.takeBack: unstage b.txt succeeds, post-unstage gitStatus fails offline, restore gitStatus also fails offline.
    for (const alreadyTold of [false,true]) {
        let statusCalls = 0;
        const failedCalls: unknown[][] = [], tellCalls: unknown[][] = [];
        const initial = state("s1",{head:"1".repeat(40),changes:[aUnstaged,bStaged]});
        const folder = {
            status:initial,
            target:() => ({project:"p",checkout:"c"}),
            hold:async <T>(work: () => Promise<T>) => work(),
            poll:async () => undefined,
            runStep:async () => ({state:"done"}),
            change:async <T>(_w: string, _d: unknown, run: (send: (a: string, p?: object) => Promise<unknown>, at: {project: string; checkout: string}) => Promise<T>) => {
                const send = async (action: string) => {
                    if (action === "gitStatus") {
                        statusCalls++;
                        if (statusCalls === 1) return initial;
                        const err = offline("gitStatus");
                        if (alreadyTold && statusCalls === 2) markTold(err);
                        throw err;
                    }
                    return {};
                };
                return {value:await run(send,{project:"p",checkout:"c"}),told:false};
            },
        };
        const git = {
            full:true,
            folder,
            failed:(...args: unknown[]) => { failedCalls.push(args); },
            tell:(...args: unknown[]) => { tellCalls.push(args); },
            ask:vi.fn(),
        };
        await new Stashes(git as unknown as Git).takeBack([aUnstaged]);
        expect(failedCalls).toHaveLength(1);
        expect(tellCalls).toHaveLength(1);
        expect(tellCalls[0][1]).toBe("스테이징 복구");
        expect(String(tellCalls[0][2])).toContain("b.txt");
        expect(String(tellCalls[0][2])).toContain("스테이징이 해제된 상태입니다");
        expect(tellCalls[0][3]).toMatchObject({stays:true,next:{label:"다시 스테이징"}});
    }

    // 2) commit.save (simple view): stage a.txt succeeds, post-stage gitStatus fails offline, restore unstageMatching gitStatus also fails offline.
    for (const alreadyTold of [false,true]) {
        let statusCalls = 0;
        const failedCalls: unknown[][] = [], tellCalls: unknown[][] = [];
        const initial = state("s2",{head:"1".repeat(40),changes:[aUnstaged]});
        const folder = {
            checkout:"c",
            scope:{project:"p",checkout:"c"},
            status:initial,
            blocked:"",
            busy:false,
            target:() => ({project:"p",checkout:"c"}),
            hold:async <T>(work: () => Promise<T>) => work(),
            poll:async () => undefined,
            runStep:async () => ({state:"done"}),
            change:async <T>(_w: string, _d: unknown, run: (send: (a: string, p?: object) => Promise<unknown>, at: {project: string; checkout: string}) => Promise<T>) => {
                const send = async (action: string) => {
                    if (action === "gitStatus") {
                        statusCalls++;
                        if (statusCalls === 1) return initial;
                        const err = offline("gitStatus");
                        if (alreadyTold && statusCalls === 2) markTold(err);
                        throw err;
                    }
                    return {};
                };
                return {value:await run(send,{project:"p",checkout:"c"}),told:false};
            },
        };
        const git = {
            full:false,
            folder,
            choices:{change:() => undefined,now:() => () => true},
            held:(work: () => void) => { work(); },
            message:{say:vi.fn()},
            failed:(...args: unknown[]) => { failedCalls.push(args); },
            tell:(...args: unknown[]) => { tellCalls.push(args); },
            ask:vi.fn(),
        };
        const box = new CommitBox(git as unknown as Git);
        box.draw();
        (box as unknown as {message: HTMLTextAreaElement}).message.value = "저장";
        await (box as unknown as {save(): Promise<void>}).save();
        box.end();
        expect(failedCalls).toHaveLength(1);
        expect(tellCalls).toHaveLength(1);
        expect(tellCalls[0][1]).toBe("스테이징 해제");
        expect(String(tellCalls[0][2])).toContain("a.txt");
        expect(String(tellCalls[0][2])).toContain("스테이징된 상태로 남아 있습니다");
        expect(tellCalls[0][3]).toMatchObject({stays:true,next:{label:"스테이징 해제"}});
    }
});

it("keeps recovery notice in message.returned across offline poll errors and reconnect until recovery succeeds (R5 M8)", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",{setTimeout:() => 0});
    Object.assign(document,{removeEventListener:() => undefined});
    Object.defineProperty(StandInElement.prototype,"removeEventListener",{value:() => undefined,configurable:true,writable:true});
    const app = {
        request:async () => ({}),
        change:async () => ({value:{},told:false}),
        onEvents:() => () => undefined,
        failed:vi.fn(),
        say:vi.fn(),
        open:vi.fn(),
    } as unknown as App;
    const root = document.createElement("div");
    Object.assign(root,{prepend:(...nodes: Node[]) => root.append(...nodes)});
    const panel = mountGitPanel(root,app,{project:"p",checkout:"c"}) as unknown as {
        folder: Folder;
        message: {root: StandInElement; returned: StandInElement; fail(e: unknown, o?: object): void; done(about: string): void; clear(): void};
        setVisible(v: boolean): void;
        tell(target: {project: string; checkout: string}, what: string, text: string, opts?: object): (() => void) | undefined;
        dispose(): void;
    };
    const target = {project:"p",checkout:"c"};
    panel.folder.checkout = "c";
    panel.folder.status = state("s",{head:"1".repeat(40)});
    Object.assign(panel.message.returned,{prepend:(...nodes: (string | StandInElement)[]) => panel.message.returned.append(...nodes)});
    Object.defineProperty(panel.message.returned,"childElementCount",{get:() => panel.message.returned.children.length,configurable:true});
    panel.setVisible(true);
    let online = false;
    let close: (() => void) | undefined;
    close = panel.tell(target,"스테이징 복구","다음 파일의 스테이징이 해제된 상태입니다: b.txt. 스테이징 상태를 확인하세요.",{
        stays:true,
        next:{label:"다시 스테이징",run:async () => { if (online) close?.(); }},
    });
    expect(panel.message.returned.hidden).toBe(false);
    expect(panel.message.returned.textContent).toContain("b.txt");

    // Simulate offline poll failure -> reconnect done("state") -> clear(): persistent recovery notice MUST survive!
    panel.message.fail(new RequestError("offline","offline",undefined,{kind:"outside"}),{about:"state"});
    panel.message.done("state");
    panel.message.clear();
    expect(panel.message.returned.hidden).toBe(false);
    expect(panel.message.returned.textContent).toContain("b.txt");

    // Clicking recovery while offline leaves notice visible.
    const retryBtn = panel.message.returned.all.find(e => e.tag === "button" && e.textContent === "다시 스테이징")!;
    retryBtn.press();
    await new Promise(done => setTimeout(done,10));
    expect(panel.message.returned.hidden).toBe(false);

    // Once back online, clicking recovery succeeds and dismisses the persistent notice!
    online = true;
    retryBtn.press();
    await new Promise(done => setTimeout(done,10));
    expect(panel.message.returned.hidden).toBe(true);
    panel.dispose();
});

it("clears reopened CommitBox textarea when closed tab's commit finishes (R5 L6) and swallows offline gitCancel inside run (R5 L7)", async () => {
    // R5 L6: box1 starts commit with "dritter", box1 ends, box2 opens on same checkout showing "dritter", box1 forgets -> box2 clears!
    const mkGit = () => ({
        full:true,
        folder:{checkout:"c1",scope:{project:"p",checkout:"c1"},status:state("s",{head:"1".repeat(40)}),blocked:"",busy:false},
        choices:{change:() => undefined,now:() => () => true},
        held:(w: () => void) => { w(); },
    });
    const box1 = new CommitBox(mkGit() as unknown as Git);
    box1.draw();
    const place1 = (box1 as unknown as {place: string}).place;
    (box1 as unknown as {message: HTMLTextAreaElement}).message.value = "dritter";
    (box1 as unknown as {drafts: {set(id: string, v: string): void}}).drafts.set(place1,"dritter");
    box1.end();

    const box2 = new CommitBox(mkGit() as unknown as Git);
    box2.draw();
    expect((box2 as unknown as {message: HTMLTextAreaElement}).message.value).toBe("dritter");
    (box1 as unknown as {forget(place: string, msg: string): void}).forget(place1,"dritter");
    expect((box2 as unknown as {message: HTMLTextAreaElement}).message.value).toBe("");
    box2.end();

    // R5 L7: aborting preview while away and offline swallows gitCancel inside change.run so createChange never toasts "취소"!
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",{setTimeout:() => 0});
    Object.assign(document,{removeEventListener:() => undefined});
    Object.defineProperty(StandInElement.prototype,"removeEventListener",{value:() => undefined,configurable:true,writable:true});
    const toldToasts: unknown[] = [];
    const failed = vi.fn();
    let rejectPreview: ((e: unknown) => void) | undefined;
    const rawChange = createChange({
        allow:async () => false,
        isRead:() => false,
        failed,
        say:vi.fn(),
        tell:(content: unknown) => { toldToasts.push(content); },
        projectName:() => "one",
        send:(async (action: string) => {
            if (action === "gitCancel") throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitCancel"});
            if (action === "gitPreview") return new Promise((_,no) => { rejectPreview = no; });
            return {};
        }) as never,
    });
    const app = {request:async () => ({}),change:rawChange,onEvents:() => () => undefined,failed,say:vi.fn(),open:vi.fn()} as unknown as App;
    const root = document.createElement("div");
    Object.assign(root,{prepend:(...nodes: Node[]) => root.append(...nodes)});
    const panel = mountGitPanel(root,app,{project:"p",checkout:"c1"}) as unknown as {
        folder: Folder;
        ask(o: SheetOptions): Promise<void>;
        dispose(): void;
    };
    const abort = new AbortController();
    const asking = panel.ask({
        title:"커밋",action:"커밋",quick:true,
        target:{project:"p",checkout:"c1",name:"one"},
        before:state("s",{head:"1".repeat(40)}),
        signal:abort.signal,
        request:() => ({kind:"commit",message:"m"}),
    });
    await vi.waitFor(() => { expect(rejectPreview).toBeDefined(); });
    // User leaves folder before preview answers, aborting preview while gitCancel fails offline!
    panel.folder.checkout = "c2";
    abort.abort();
    rejectPreview!(new RequestError("aborted","aborted"));
    await asking;
    await new Promise(done => setTimeout(done,20));
    expect(toldToasts).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
    panel.dispose();
});

it("marks the commit area with data-clear and relocates shifted uncommitted review remarks by matching line code (R4 L10 & L11)", () => {
    const git = {
        full:true,
        folder:{checkout:"c",scope:{project:"p",checkout:"c"},status:undefined,blocked:"",busy:false},
        choices:{change:() => undefined,now:() => () => true},
        held:(w: () => void) => { w(); },
    };
    const box = new CommitBox(git as unknown as Git);
    expect(box.root.dataset.clear).toBe("");
    expect((box as unknown as {amendLabel: HTMLElement}).amendLabel.dataset.clear).toBe("");
    box.end();

    const diff = {
        binary:false,
        truncated:false,
        partial:false,
        patch:"",
        lines:[
            "@@ -1,4 +1,7 @@",
            "+added 1",
            "+added 2",
            "+added 3",
            " keep",
            "-old line",
            "+target",
            "+target",
        ],
    };
    const spots = spotsOf(diff);
    const notes = [
        {version:"아직 커밋하지 않은 변경",path:"메뉴.txt",line:3,removed:false,code:"target",words:"첫째"},
        {version:"아직 커밋하지 않은 변경",path:"메뉴.txt",line:4,removed:false,code:"target",words:"둘째"},
        {version:"아직 커밋하지 않은 변경",path:"메뉴.txt",line:9,removed:false,code:"no-match",words:"사라진 줄"},
        {version:"커밋 1234",path:"메뉴.txt",line:3,removed:false,code:"target",words:"다른 버전"},
    ];
    const {notes:moved,changed} = relocateNotes(notes,"아직 커밋하지 않은 변경","메뉴.txt",spots);
    expect(changed).toBe(true);
    expect(moved.map(n => n.line)).toEqual([5,6,9,3]);
});

it("covers Batch 7 git UI fixes: plain facts, partial stage protection, IME 229, stash unsure ended, overlapping sheets, runAll cancel copy, compare/conflicts, review, points, branches, branch-actions, changes, dragend, undo", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",{setTimeout:() => 0});
    Object.assign(document,{removeEventListener:() => undefined});
    Object.defineProperty(StandInElement.prototype,"removeEventListener",{value:() => undefined,configurable:true,writable:true});
    Object.defineProperty(StandInElement.prototype,"checkVisibility",{value:() => false,configurable:true,writable:true});

    // 1) factsOf plain vs full wording.
    const preview = {ids:{},warnings:[],facts:{files:[{id:"a",path:"a.txt",code:"M",seen:"1"}]}} as unknown as Preview;
    const textOf = (nodes: unknown[]) => nodes.filter(Boolean).map(n => inPage(n as StandInElement).textContent).join(" ");
    expect(textOf(factsOf({kind:"commit",message:"m"},preview,true))).toContain("저장할 파일");
    expect(textOf(factsOf({kind:"commit",message:"m"},preview,true))).not.toContain("커밋할 파일");
    expect(textOf(factsOf({kind:"commit",message:"m"},preview,false))).toContain("커밋할 파일");
    expect(textOf(factsOf({kind:"stash",message:"",untracked:false},preview,true))).toContain("되돌릴 파일");
    expect(textOf(factsOf({kind:"stash",message:"",untracked:false},preview,true))).not.toContain("stash에 넣을 변경");
    expect(textOf(factsOf({kind:"stash",message:"",untracked:false},preview,false))).toContain("stash에 넣을 변경");

    // 2) CommitBox.save() protects file partially staged between asked & initial + ignores Ctrl+Enter keyCode 229.
    {
        const unstagedA: Row = {id:"ua",seen:"1",path:"a.txt",code:"M",layer:"unstaged"};
        const stagedA: Row = {id:"sa",seen:"2",path:"a.txt",code:"M",layer:"staged"};
        const unstagedB: Row = {id:"ub",seen:"1",path:"b.txt",code:"M",layer:"unstaged"};
        const stagedB: Row = {id:"sb",seen:"2",path:"b.txt",code:"M",layer:"staged"};
        const asked = state("s1",{head:"1".repeat(40),changes:[unstagedA,unstagedB]});
        const initial = state("s2",{head:"1".repeat(40),changes:[stagedA,unstagedA,unstagedB]});
        const afterStage = state("s3",{head:"1".repeat(40),changes:[stagedA,stagedB]});
        const unstagedFiles: string[][] = [];
        let calls = 0;
        const folder = {
            checkout:"c",scope:{project:"p",checkout:"c"},status:asked,blocked:"",busy:false,
            target:() => ({project:"p",checkout:"c"}),
            hold:async <T>(w: () => Promise<T>) => w(),
            poll:async () => undefined,
            runStep:async (step: {request: {kind: string; files?: string[]}}) => {
                if (step.request.kind === "unstage") unstagedFiles.push(step.request.files ?? []);
                return {state:"done"};
            },
            change:async <T>(_w: string, _d: unknown, run: (send: (a: string) => Promise<unknown>, at: {project: string; checkout: string}) => Promise<T>) => {
                const send = async (a: string) => a === "gitStatus" ? (++calls === 1 ? initial : afterStage) : {};
                return {value:await run(send,{project:"p",checkout:"c"}),told:false};
            },
        };
        let capturedEnded: ((unsure?: boolean) => Promise<void>) | undefined;
        let capturedPlain: boolean | undefined;
        const git = {
            full:false,folder,choices:{change:() => undefined,now:() => () => true},held:(w: () => void) => { w(); },
            message:{say:vi.fn()},failed:vi.fn(),tell:vi.fn(),
            ask:vi.fn(async (o: SheetOptions) => { capturedEnded = o.ended as (u?: boolean) => Promise<void>; capturedPlain = o.plain; }),
        };
        const box = new CommitBox(git as unknown as Git);
        box.draw();
        const msg = (box as unknown as {message: StandInElement & {value: string}}).message;
        msg.value = "저장";
        const clickSpy = vi.fn();
        Object.assign((box as unknown as {commitButton: StandInElement}).commitButton,{click:clickSpy});
        const ime = new Event("keydown");
        Object.assign(ime,{key:"Enter",ctrlKey:true,isComposing:false,keyCode:229,preventDefault:vi.fn()});
        msg.dispatchEvent(ime);
        expect(clickSpy).not.toHaveBeenCalled();
        const real = new Event("keydown");
        Object.assign(real,{key:"Enter",ctrlKey:true,isComposing:false,keyCode:13,preventDefault:vi.fn()});
        msg.dispatchEvent(real);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        await (box as unknown as {save(): Promise<void>}).save();
        expect(capturedPlain).toBe(true);
        await capturedEnded?.(false);
        expect(unstagedFiles).toEqual([["sb"]]); // a.txt was already staged before -> NOT unstaged!
        box.end();
    }

    // 3) Stashes.takeBack(): ended(true) (unsure) does NOT call restore()/stage and tells persistent recovery notice.
    {
        const bStaged: Row = {id:"sb",seen:"1",path:"b.txt",code:"M",layer:"staged"};
        const bUnstaged: Row = {id:"ub",seen:"2",path:"b.txt",code:"M",layer:"unstaged"};
        const aUnstaged: Row = {id:"ua",seen:"1",path:"a.txt",code:"M",layer:"unstaged"};
        const init = state("s1",{head:"1".repeat(40),changes:[bStaged,aUnstaged]});
        const after = state("s2",{head:"1".repeat(40),changes:[bUnstaged,aUnstaged]});
        const steps: string[] = [];
        let statusCalls = 0;
        const tell = vi.fn();
        let capturedEnded: ((u?: boolean) => Promise<void>) | undefined;
        let capturedPlain: boolean | undefined;
        const folder = {
            checkout:"c",scope:{project:"p",checkout:"c"},status:init,
            target:() => ({project:"p",checkout:"c"}),
            hold:async <T>(w: () => Promise<T>) => w(),
            poll:async () => undefined,
            runStep:async (step: {request: {kind: string}}) => { steps.push(step.request.kind); return {state:"done"}; },
            change:async <T>(_w: string, _d: unknown, run: (send: (a: string) => Promise<unknown>, at: {project: string; checkout: string}) => Promise<T>) => {
                const send = async (a: string) => a === "gitStatus" ? (++statusCalls === 1 ? init : after) : a === "gitPreview" ? {ids:{},warnings:[],facts:{}} : {};
                return {value:await run(send,{project:"p",checkout:"c"}),told:false};
            },
        };
        const stashes = new Stashes({
            full:false,folder,failed:vi.fn(),tell,
            ask:vi.fn(async (o: SheetOptions) => { capturedEnded = o.ended as (u?: boolean) => Promise<void>; capturedPlain = o.plain; }),
        } as unknown as Git);
        await stashes.takeBack([aUnstaged]);
        expect(capturedPlain).toBe(true);
        await capturedEnded?.(true);
        expect(steps).toEqual(["unstage"]);
        expect(tell).toHaveBeenCalledWith(expect.anything(),"스테이징 복구",expect.stringContaining("b.txt"),expect.objectContaining({stays:true,next:expect.objectContaining({label:"다시 스테이징"})}));
    }

    // 4) GitPanel.ask() overlapping sheet guard + GitPanel.runAll() non-fetch cancel copy.
    {
        const sayCalls: string[] = [];
        const app = {
            request:async (action: string) => action === "gitPreview" ? {ids:{},warnings:["w"],facts:{}}
                : action === "gitRepositories" ? {repositories:[{checkout:"c",name:"c"}]}
                : action === "gitStatus" ? {unchanged:true}
                : action === "gitReferences" ? {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[]}
                : {},
            change:async (o: {about?: string}) => {
                if (o.about?.includes("스테이징")) throw new RequestError("cancelled","작업을 취소했습니다.");
                return {value:{ids:{},warnings:["w"],facts:{}},told:false};
            },
            onEvents:() => () => undefined,failed:vi.fn(),say:vi.fn(),open:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div");
        Object.assign(root,{prepend:(...nodes: Node[]) => root.append(...nodes)});
        const panel = mountGitPanel(root,app,{project:"p",checkout:"c"}) as unknown as {
            folder: Folder;
            message: {say(t: string): void};
            ask(o: SheetOptions): Promise<void>;
            runAll(steps: {request: {kind: string; files?: string[]}; seen: Record<string,string>}[], opts?: object): Promise<boolean>;
            dispose(): void;
        };
        panel.folder.checkout = "c";
        panel.folder.status = state("s",{head:"1".repeat(40)});
        panel.folder.show(true);
        vi.spyOn(panel.message,"say").mockImplementation(t => { sayCalls.push(t); });
        // runAll cancel on non-fetch step must not say "가져오기를 취소했습니다."
        await panel.runAll([{request:{kind:"stage",files:["a"]},seen:{}}]);
        expect(sayCalls.at(-1)).toBe("작업을 취소했습니다.");
        expect(sayCalls.at(-1)).not.toContain("가져오기를 취소했습니다");
        // ask() refuses overlapping non-quick sheet while first sheet is open.
        const ended2 = vi.fn();
        await panel.ask({title:"첫 창",action:"실행",request:() => ({kind:"commit",message:"a"})});
        const dialogsBefore = inPage(document.body).querySelectorAll("form").length;
        await panel.ask({title:"둘째 창",action:"실행",request:() => ({kind:"commit",message:"b"}),ended:ended2});
        expect(inPage(document.body).querySelectorAll("form").length).toBe(dialogsBefore);
        expect(ended2).toHaveBeenCalledWith(false);
        // quick ask needing confirmation while a sheet is open notifies via needConfirm instead of opening second dialog.
        const ended3 = vi.fn();
        await panel.ask({title:"빠른 창",action:"실행",quick:true,request:() => ({kind:"commit",message:"c"}),ended:ended3});
        expect(inPage(document.body).querySelectorAll("form").length).toBe(dialogsBefore);
        expect(ended3).toHaveBeenCalled();
        panel.dispose();
    }

    // 5) Compare.load() failure on conflict row clears ConflictView; Conflicts.takeUp() on non-editable gives back draft & forgets it.
    {
        const giveBack = vi.fn();
        const folder = {checkout:"c",scope:{project:"p",checkout:"c"},status:state("s",{changes:[]}),read:async () => { throw new Error("boom"); },locked:() => false};
        const git = {
            full:true,showFull:vi.fn(),folder,main:document.createElement("div"),choices:{change:() => undefined,now:() => () => true},
            held:(w: () => void) => { w(); },message:{done:vi.fn(),giveBack},detail:{redraw:vi.fn()},changes:{draw:vi.fn()},
            attempt:async (_a: string, work: (c: () => boolean) => Promise<void>) => { try { await work(() => true); return true; } catch { return false; } },
        };
        const compare = new Compare(git as unknown as Git);
        const clearSpy = vi.spyOn(compare.conflicts,"clear");
        await compare.openRow({id:"cf1",seen:"1",path:"a.txt",code:"UU",layer:"conflict"});
        expect(clearSpy).toHaveBeenCalled();
        compare.dispose();

        const conflicts = new Conflicts(git as unknown as Git);
        const view = (conflicts as unknown as {view: {show(d: unknown): void}}).view;
        const edits = (conflicts as unknown as {edits: {set(k: string, v: unknown): void; known(k: string): unknown}}).edits;
        edits.set("ccf1",{path:"a.txt",seen:"1",text:"내 편집"});
        view.show({id:"cf1",seen:"1",path:"a.txt",kind:"UU",base:{label:"b",exists:true,text:""},ours:{label:"o",exists:true,text:""},theirs:{label:"t",exists:true,text:""},
            result:{label:"r",exists:true,text:"<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n",editable:false,crlf:false}});
        (conflicts as unknown as {takeUp(k: unknown): void}).takeUp({path:"a.txt",seen:"1",text:"내 편집"});
        expect(giveBack).toHaveBeenCalledWith(expect.stringContaining("편집할 수 없어"),"내 편집");
        expect(edits.known("ccf1")).toBeUndefined();
        conflicts.end();
    }

    // 6) Review: messageList failure shows retry + error; request() failure passes target/what; open target defers setOptions until focusout.
    {
        let listShouldFail = true;
        const failed = vi.fn(), appFailed = vi.fn();
        const targetObj = {project:"p",checkout:"c"};
        const app = {
            sessionName:(_p: string, id: string) => "세션-" + id,
            request:async (action: string) => {
                if (action === "messageList") {
                    if (listShouldFail) throw new RequestError("offline","offline");
                    return {session:{id:"s1",receives:true},others:[{id:"s2",receives:true}]};
                }
                return {};
            },
            change:async () => { throw new RequestError("offline","offline"); },
            failed:appFailed,
        };
        const folder = {checkout:"c",visible:true,signal:new AbortController().signal,scope:{project:"p",session:"s1"},repositories:[],target:() => targetObj};
        const git = {app,folder,held:(w: () => void) => { w(); },compare:{mark:vi.fn(),focus:vi.fn()},message:{say:vi.fn()},failed};
        const review = new Review(git as unknown as Git);
        document.body.append(review.root);
        review.write({version:"v",path:"a.txt",line:1,removed:false,code:"x"});
        const words = (review as unknown as {words: HTMLTextAreaElement}).words;
        words.value = "수정 필요";
        (review as unknown as {keep(b?: boolean): void}).keep(false);
        await vi.waitFor(() => expect(appFailed).toHaveBeenCalled());
        const none = (review as unknown as {none: HTMLElement}).none;
        const retry = (review as unknown as {retry: HTMLElement}).retry;
        expect(none.textContent).toContain("확인하지 못했습니다");
        expect(retry.hidden).toBe(false);
        // Retry succeeds, then open target select defers option rebuild until focusout.
        listShouldFail = false;
        await review.refresh();
        expect(retry.hidden).toBe(true);
        const targetSel = (review as unknown as {target: StandInElement & {value: string}}).target;
        targetSel.setAttribute("aria-expanded","true");
        (review as unknown as {receivers: string[]}).receivers = ["s2"];
        review.draw();
        expect((review as unknown as {pendingReceivers: boolean}).pendingReceivers).toBe(true);
        targetSel.setAttribute("aria-expanded","false");
        targetSel.dispatchEvent(new Event("focusout"));
        await new Promise(done => setTimeout(done,10));
        expect((review as unknown as {pendingReceivers: boolean}).pendingReceivers).toBe(false);
        expect(targetSel.value).toBe("s2");
        // request() error passes target and what.
        await (review as unknown as {request(): Promise<void>}).request();
        expect(failed).toHaveBeenCalledWith(expect.any(RequestError),targetObj,"‘세션-s2’ 세션의 수정 요청");
        review.end();
    }

    // 7) Points.remove(): failure preserves "recorded" notice and does not reload unless maybeDone; post-nav failure routes to app.failed.
    {
        const choices = new Choices(() => undefined);
        const doneSpy = vi.fn(), failedSpy = vi.fn(), appFailed = vi.fn(), readSpy = vi.fn(async () => ({points:[]}));
        let errToThrow: unknown = new RequestError("git-failed","fail");
        const git = {
            app:{change:async () => { throw errToThrow; },failed:appFailed},
            folder:{scope:{project:"p",session:"s1"},checkout:"c",visible:true,target:() => ({project:"p",checkout:"c"}),read:readSpy},
            choices,held:(w: () => void) => { w(); },message:{done:doneSpy,say:vi.fn()},failed:failedSpy,
            attempt:async (_a: string, work: (c: () => boolean) => Promise<void>) => { await work(() => true); return true; },
        };
        const points = new Points(git as unknown as Git);
        const card = (points as unknown as {card(p: unknown): StandInElement}).card({id:"pt1",project:"p",session:"s1",at:1000,note:"n",states:[]});
        const btn = card.querySelectorAll("button")[0];
        btn.press();
        await new Promise(done => setTimeout(done,10));
        expect(doneSpy).not.toHaveBeenCalled();
        expect(readSpy).not.toHaveBeenCalled();
        expect(failedSpy).toHaveBeenCalledTimes(1);
        // Unconfirmed error DOES reload while still on same session, still preserving "recorded".
        errToThrow = new RequestError("unconfirmed","lost",undefined,{kind:"unsure"});
        btn.press();
        await new Promise(done => setTimeout(done,10));
        expect(doneSpy).not.toHaveBeenCalled();
        expect(readSpy).toHaveBeenCalledTimes(1);
        // Navigate away during remove -> routes to app.failed, does not call git.failed or reload.
        let rejectRemove!: (e: unknown) => void;
        git.app.change = () => new Promise((_,no) => { rejectRemove = no; });
        btn.press();
        choices.change("session");
        rejectRemove(new RequestError("git-failed","late"));
        await new Promise(done => setTimeout(done,10));
        expect(appFailed).toHaveBeenCalledTimes(1);
        expect(readSpy).toHaveBeenCalledTimes(1);
    }

    // 8) Branches: "새 작업 사본" is blocked on empty repo (head: "").
    {
        let menuItems: {label: string; blocked?: string}[] = [];
        const branches = new Branches({
            folder:{status:state("s",{head:""}),scope:{project:"p"}},
            plugins:{items:() => []},
            branchActions:{addWorktree:vi.fn()},
            menu:(_at: unknown, items: {label: string; blocked?: string}[]) => { menuItems = items; },
        } as unknown as Git);
        branches.menu({tree:{id:"t1",path:"/w",name:"w",main:true,here:true,head:"",missing:false,container:false,sessions:[]}},document.createElement("div"));
        expect(menuItems.find(i => i.label === "새 작업 사본")?.blocked).toContain("커밋이 아직 없습니다");
        branches.dispose();
    }

    // 9) BranchActions: otherBranch detached + bring() guards common === undefined and folder switch.
    {
        expect(otherBranch({branch:"main"},state("s",{branch:""}),"보내지","Push를")).toContain("브랜치 없는 상태에서 main(으)로 바뀌어");
        expect(otherBranch({branch:""},state("s",{branch:"main"}),"보내지","Push를")).toContain("main에서 브랜치 없는 상태로 바뀌어");
        const choices = new Choices(() => undefined);
        let resolveRepos!: (v: {repositories: {checkout: string; name: string; branch?: string; common?: string; changes?: number}[]}) => void;
        let capturedNote: HTMLElement | undefined;
        const ba = new BranchActions({
            app:{request:() => new Promise(ok => { resolveRepos = ok; }),open:vi.fn()},
            folder:{scope:{project:"p"},checkout:"c1",signal:new AbortController().signal,target:() => ({project:"p",checkout:"c1"})},
            choices,message:{clear:vi.fn()},
            ask:vi.fn((o: SheetOptions) => { capturedNote = o.fields?.(() => undefined)[0] as HTMLElement; return Promise.resolve(); }),
        } as unknown as Git);
        void ba.bring("feat");
        resolveRepos({repositories:[{checkout:"c1",name:"one"},{checkout:"c2",name:"two",branch:"feat",changes:2}]});
        await new Promise(done => setTimeout(done,10));
        expect(capturedNote?.hidden).toBe(true);
        // Folder switch before reply prevents showing note.
        void ba.bring("feat");
        choices.change("folder");
        resolveRepos({repositories:[{checkout:"c1",name:"one",common:"g"},{checkout:"c2",name:"two",common:"g",branch:"feat",changes:2}]});
        await new Promise(done => setTimeout(done,10));
        expect(capturedNote?.hidden).toBe(true);
    }

    // 10) Changes.menu(): mixed selection of 1 conflict + 2 unstaged counts usable=2.
    {
        const cf: Row = {id:"cf",seen:"1",path:"c.txt",code:"UU",layer:"conflict"};
        const u1: Row = {id:"u1",seen:"1",path:"a.txt",code:"M",layer:"unstaged"};
        const u2: Row = {id:"u2",seen:"1",path:"b.txt",code:"M",layer:"unstaged"};
        let menuItems: {label: string; run(): void}[] = [];
        const takeBack = vi.fn();
        const changes = new Changes({
            full:true,
            folder:{status:state("s",{changes:[cf,u1,u2]}),locked:() => false},
            stashes:{takeBack,create:vi.fn()},
            compare:{openRow:vi.fn()},
            menu:(_at: unknown, items: {label: string; run(): void}[]) => { menuItems = items; },
        } as unknown as Git);
        const picked = (changes as unknown as {picked: Set<string>}).picked;
        picked.add("cf"); picked.add("u1"); picked.add("u2");
        (changes as unknown as {menu(r: Row, at: HTMLElement): void}).menu(u1,document.createElement("div"));
        const revert = menuItems.find(i => i.label.includes("변경 되돌리기"))!;
        expect(revert.label).toBe("파일 2개 변경 되돌리기");
        revert.run();
        expect(takeBack).toHaveBeenCalledWith([u1,u2]);
        changes.dispose();
    }

    // 11) Drag: dragend clears source.
    {
        const drag = new Drag({branchActions:{},menu:vi.fn()} as unknown as Git);
        const a = document.createElement("div"), b = document.createElement("div");
        const refA = {branch:{name:"a",ref:"refs/heads/a",sha:"1",at:0,subject:"",current:false},remote:false};
        const refB = {branch:{name:"main",ref:"refs/heads/main",sha:"2",at:0,subject:"",current:true},remote:false};
        drag.join(a,() => refA);
        drag.join(b,() => refB);
        const start = new Event("dragstart");
        Object.assign(start,{dataTransfer:{effectAllowed:"",setData:vi.fn(),types:["application/x-ccc-branch"]}});
        a.dispatchEvent(start);
        a.dispatchEvent(new Event("dragend"));
        const over = new Event("dragover");
        const preventDefault = vi.fn();
        Object.assign(over,{dataTransfer:{types:["application/x-ccc-branch"]},preventDefault});
        b.dispatchEvent(over);
        expect(preventDefault).not.toHaveBeenCalled();
    }

    // 12) Undo: full-mode stash has plain === undefined, simple-mode revert stash has plain === "되돌린 변경 다시 가져오기".
    {
        const git = {full:false,folder:{checkout:"c",status:state("s",{head:"1",branch:"main"}),refs:{stashes:[{sha:"s1"},{sha:"s2"}],branches:[]}},ask:vi.fn()};
        const undo = new Undo(git as unknown as Git);
        undo.note("c",{kind:"stash",message:"full",untracked:true},git.folder.status,{state:"done",head:"s1"},false);
        expect(undo.plain).toBeUndefined();
        undo.note("c",{kind:"stash",message:"되돌린 변경",untracked:false},git.folder.status,{state:"done",head:"s2"},true);
        expect(undo.plain).toBe("되돌린 변경 다시 가져오기");
        await undo.run();
        expect(git.ask).toHaveBeenCalledWith(expect.objectContaining({title:"되돌린 변경 다시 가져오기",plain:true}));
    }
});

it("Branches cancels narrow-mode delayed jump on filter focus/input, and stageAll pages past behind submodules (Step 4 P2C-11 & P2C-12)", async () => {
    // P2C-11: filter focus and input cancel the 250ms narrow-mode history.locate timer.
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    try {
        const locate = vi.fn();
        const refs = {branches:[{name:"feat",ref:"refs/heads/feat",sha:"abc",at:1,subject:"s",current:false}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[]};
        const git = {
            narrow:true,
            folder:{visible:true,status:state("1"),refs},
            main:{dataset:{tab:"refs"}},
            choices:{now:() => () => true},
            history:{locate},
            drag:{join:vi.fn()},
            menu:vi.fn(),
        };
        const {Branches} = await import("../../web/git/branches.js");
        const branches = new Branches(git as unknown as Git);
        const origBody = inPage(branches.body);
        Object.assign(branches.body,{clientHeight:300,scrollTop:0});
        branches.draw();
        const rowBtn = origBody.all.find(e => e.className.includes("git-row"))!;
        expect(rowBtn).toBeDefined();
        rowBtn.dispatchEvent(new Event("click"));
        const filterEl = inPage(branches.root).all.find(e => e.tag === "input")!;
        filterEl.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(300);
        expect(locate).not.toHaveBeenCalled();

        // Also cancels on oninput:
        rowBtn.dispatchEvent(new Event("click"));
        (filterEl as unknown as {value: string; oninput?: (ev: Event) => void}).value = "fe";
        (filterEl as unknown as {oninput?: (ev: Event) => void}).oninput?.({target:filterEl} as unknown as Event);
        await vi.advanceTimersByTimeAsync(300);
        expect(locate).not.toHaveBeenCalled();
        branches.dispose();
    } finally { vi.useRealTimers(); }

    // P2C-12: stageAll continues to next batch when 1 behind submodule + 999 unstaged rows fill rowLimit (1000).
    const behindSub = {id:"u-sub",path:"sub",layer:"unstaged",code:"M",seen:"ss",behind:true} as Row;
    const batch1 = [behindSub,...Array.from({length:999},(_,i) => ({id:"u" + i,path:"f" + i,layer:"unstaged",code:"M",seen:"s" + i}) as Row)];
    const batch2 = [behindSub,...Array.from({length:50},(_,i) => ({id:"u2-" + i,path:"g" + i,layer:"unstaged",code:"M",seen:"s2-" + i}) as Row)];
    const status1 = state("1",{changes:batch1}), status2 = state("2",{changes:batch2});
    const stagedCounts: number[] = [];
    const folder = {
        status:status1,visible:false,isShown:() => true,isAt:() => true,locked:() => false,
        target:() => ({project:"p",checkout:"c"}),now:async () => status2,
    };
    const git2 = {
        full:true,folder,choices:{now:() => () => true,change:() => undefined},
        runAll:async (steps: {request: {files?: string[]}}[]) => { stagedCounts.push(steps[0].request.files?.length ?? 0); return true; },
        failed:vi.fn(),compare:{openRow:vi.fn()},stashes:{takeBack:vi.fn()},
    };
    const changes = new Changes(git2 as unknown as Git);
    await (changes as unknown as {stageAll(w: (r: Row) => boolean): Promise<void>}).stageAll(r => r.layer !== "staged" && !r.behind);
    expect(stagedCounts).toEqual([999,50]);
    changes.dispose();
});

it("keeps real GitPanel recovery notices across poll outages and handles unconfirmed simple-save commit + recall (R6 M1)", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",{setTimeout:() => 0});
    Object.assign(document,{removeEventListener:() => undefined});
    Object.defineProperty(StandInElement.prototype,"removeEventListener",{value:() => undefined,configurable:true,writable:true});
    const head1 = "1".repeat(40), head2 = "2".repeat(40);
    const unstagedA = {id:"unstaged:a.txt",path:"a.txt",layer:"unstaged",code:"M",seen:"ua"} as Row;
    const stagedA = {id:"staged:a.txt",path:"a.txt",layer:"staged",code:"M",seen:"sa"} as Row;
    const stagedB = {id:"staged:b.txt",path:"b.txt",layer:"staged",code:"M",seen:"sb"} as Row;
    const unstagedB = {id:"unstaged:b.txt",path:"b.txt",layer:"unstaged",code:"M",seen:"ub"} as Row;

    let offline = false;
    let currentStatus = state("s1",{common:"c",head:head1,index:"i",branch:"main",changes:[unstagedA]});
    let commitFailsUnconfirmed = true;
    const runs: {kind: string; files?: string[]}[] = [];
    const req = async (action: string, params?: Record<string,unknown>) => {
        if (action === "gitRepositories") return {repositories:[{checkout:"c",name:"app",path:"/app",common:"c",sessions:0}]};
        if (action === "gitReferences") return {branches:[{name:"main",ref:"refs/heads/main",sha:currentStatus.head,current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false};
        if (action === "pluginContributed") return {contributions:{}};
        if (action === "gitGraph") return {graph:"g",total:0,capped:true,from:0,rows:[]};
        if (action === "gitPointList") return {points:[]};
        if (action === "gitPreview") {
            const reqKind = (params?.request as {kind?: string} | undefined)?.kind;
            return {ids:{index:"i",head:currentStatus.head,branch:"main"},warnings:[],facts:{files:reqKind === "stash" ? [unstagedA] : currentStatus.changes}};
        }
        if (action === "gitCommitDetail") {
            const c = String(params?.commit ?? "");
            return c === head2
                ? {sha:head2,parents:[head1],subject:"저장 메시지",body:"",author:"a",at:2,files:[]}
                : {sha:head1,parents:[],subject:"처음",body:"",author:"a",at:1,files:[]};
        }
        if (action === "gitStatus") {
            if (offline) throw new RequestError("offline","offline",undefined,{kind:"outside",action:"gitStatus"});
            return structuredClone(currentStatus);
        }
        if (action === "gitRun") {
            const r = params?.request as {kind: string; files?: string[]};
            runs.push(r);
            if (r.kind === "stage") {
                currentStatus = state("s-staged-" + runs.length,{common:"c",head:currentStatus.head,index:"i",branch:"main",changes:currentStatus.changes.map(row => row.path === "a.txt" ? stagedA : row.path === "b.txt" ? stagedB : row)});
                return {state:"done"};
            }
            if (r.kind === "unstage") {
                currentStatus = state("s-unstaged-" + runs.length,{common:"c",head:currentStatus.head,index:"i",branch:"main",changes:currentStatus.changes.map(row => row.path === "a.txt" ? unstagedA : row.path === "b.txt" ? unstagedB : row)});
                return {state:"done"};
            }
            if (r.kind === "stash") {
                offline = true;
                return {state:"done"};
            }
            if (r.kind === "commit") {
                if (commitFailsUnconfirmed) {
                    offline = true;
                    throw new RequestError("unconfirmed","응답을 받지 못했습니다.",undefined,{kind:"unsure",action:"gitRun"});
                }
                return {state:"done",head:head2};
            }
        }
        return {};
    };
    const isRead = (a: string) => a === "gitStatus" || a === "gitRepositories" || a === "gitReferences" || a === "gitPreview" || a === "gitCommitDetail" || a === "gitGraph" || a === "gitPointList" || a === "pluginContributed";
    const app = {
        request:req,
        change:createChange({send:req as never,isRead,allow:async () => false,failed:vi.fn(),say:vi.fn(),tell:vi.fn(),projectName:() => undefined}),
        onEvents:() => () => undefined,
        failed:vi.fn(),
        say:vi.fn(),
        open:vi.fn(),
    } as unknown as App;
    const root = document.createElement("div");
    Object.assign(root,{prepend:(...nodes: Node[]) => root.append(...nodes)});
    const panel = mountGitPanel(root,app,{project:"p",checkout:"c"}) as unknown as {
        full: boolean;
        folder: Folder;
        message: {root: StandInElement; returned: StandInElement};
        commit: {save(): Promise<void>; root: StandInElement};
        stashes: Stashes;
        setVisible(v: boolean): void;
        dispose(): void;
    };
    Object.assign(panel.message.returned,{prepend:(...nodes: (string | StandInElement)[]) => panel.message.returned.append(...nodes)});
    Object.defineProperty(panel.message.returned,"childElementCount",{get:() => panel.message.returned.children.length,configurable:true});
    panel.full = false;
    panel.setVisible(true);
    await vi.waitFor(() => expect(panel.folder.status?.head).toBe(head1));
    const msgBox = inPage(panel.commit.root).all.find(e => e.tag === "textarea") as unknown as StandInElement & {value: string};
    msgBox.value = "저장 메시지";

    // Case 1: Simple-view save -> unconfirmed commit -> NO auto-unstage, persistent notice survives offline poll + reconnect, manual retry unstages & dismisses!
    await (panel.commit as unknown as {save(): Promise<void>}).save();
    expect(runs.map(r => r.kind)).toEqual(["stage","commit"]);
    expect(panel.message.returned.hidden).toBe(false);
    expect(panel.message.returned.textContent).toContain("a.txt");
    expect(panel.message.returned.textContent).toContain("스테이징 해제");

    // Offline poll failure + reconnect with same head (commit did NOT happen): notice stays in .git-returned even after .git-notice clears!
    await panel.folder.poll();
    expect(panel.message.returned.hidden).toBe(false);
    offline = false;
    currentStatus = state("s-same",{common:"c",head:head1,index:"i",branch:"main",changes:[stagedA]});
    await panel.folder.poll();
    expect(panel.message.root.hidden).toBe(true);
    expect(panel.message.returned.hidden).toBe(false);
    expect(panel.message.returned.textContent).toContain("a.txt");

    // Retry while offline keeps notice visible; retry while online unstages & dismisses!
    offline = true;
    const unstageBtn = panel.message.returned.all.find(e => e.tag === "button" && e.textContent === "스테이징 해제")!;
    unstageBtn.press();
    await new Promise(done => setTimeout(done,20));
    expect(panel.message.returned.hidden).toBe(false);
    offline = false;
    unstageBtn.press();
    await vi.waitFor(() => expect(panel.message.returned.hidden).toBe(true));
    expect(runs.at(-1)?.kind).toBe("unstage");

    // Case 2: Simple-view save -> unconfirmed commit -> reconnect reveals commit DID succeed (head2) -> recall() auto-dismisses notice!
    runs.length = 0;
    currentStatus = state("s-c2",{common:"c",head:head1,index:"i",branch:"main",changes:[unstagedA]});
    await panel.folder.poll();
    msgBox.value = "저장 메시지";
    await (panel.commit as unknown as {save(): Promise<void>}).save();
    expect(panel.message.returned.hidden).toBe(false);
    offline = false;
    currentStatus = state("s-c2-done",{common:"c",head:head2,index:"i",branch:"main",changes:[]});
    await panel.folder.poll();
    await vi.waitFor(() => expect(panel.message.returned.hidden).toBe(true));

    // Case 3: Real GitPanel takeBack post-stash outage -> .git-returned shows b.txt + 다시 스테이징, survives poll fail + reconnect, retry re-stages!
    runs.length = 0;
    commitFailsUnconfirmed = false;
    currentStatus = state("s-c3",{common:"c",head:head2,index:"i",branch:"main",changes:[stagedB,unstagedA]});
    await panel.folder.poll();
    await panel.stashes.takeBack([unstagedA]);
    expect(runs.map(r => r.kind)).toEqual(["unstage","stash"]);
    expect(panel.message.returned.hidden).toBe(false);
    expect(panel.message.returned.textContent).toContain("b.txt");
    await panel.folder.poll();
    offline = false;
    currentStatus = state("s-c3-back",{common:"c",head:head2,index:"i",branch:"main",changes:[unstagedB]});
    await panel.folder.poll();
    expect(panel.message.root.hidden).toBe(true);
    expect(panel.message.returned.hidden).toBe(false);
    const restageBtn = panel.message.returned.all.find(e => e.tag === "button" && e.textContent === "다시 스테이징")!;
    restageBtn.press();
    await vi.waitFor(() => expect(panel.message.returned.hidden).toBe(true));
    expect(runs.at(-1)?.kind).toBe("stage");
    panel.dispose();
});
