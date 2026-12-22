import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Preview, Status } from "../git/domain/model.js";
import type { App } from "../../web/app/contract.js";
import { newsOf } from "../../web/git/facts.js";
import { Folder } from "../../web/git/folder.js";
import { gitSandbox } from "./helpers/git-repository.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });

it("tells the server which requests only read, so that their failure is never reported as a possible change", () => {
    const box = gitSandbox();
    try {
        const {actions} = box.feature();
        const changing = Object.entries(actions).filter(([,action]) => !action.reads).map(([name]) => name).sort();
        expect(changing).toEqual(["gitCancel","gitPointAdd","gitPointRemove","gitRun","gitTrust"]);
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
    const folder = new Folder({request} as unknown as App,{project:"p"},{draw:ignore,references:ignore,readable:ignore,none:ignore,
        failed(error) { throw error; },async status() { shown.push(folder.status!.stamp); }});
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
