import { afterEach, describe, expect, it, vi } from "vitest";
import { openCommands, sessionCommands } from "../../web/app/commands.js";
import { keys, search } from "../../web/app/search.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

afterEach(() => { vi.unstubAllGlobals(); });

const item = (label: string, hint = "") => ({label,hint});
const labels = (query: string, items: {label: string; hint: string}[]) => search(items,query).map(i => i.label);

describe("search", () => {
    it("matches a Korean word at every moment of its composition", () => {
        const items = [item("터미널","도구"),item("프로젝트 추가","폴더 연결")];
        // What an input method shows between the first key and the finished word.
        for (const step of ["ㅍ","프","플","프로","프롲","프로제","프로젝","프로젝트"]) expect(labels(step,items)).toEqual(["프로젝트 추가"]);
        expect(labels("ㅌㅓ",items)).toEqual(["터미널"]);
        // A final consonant moves to the next syllable, also one of two.
        expect(keys("닭이")).toBe("ㄷㅏㄹㄱㅇㅣ");
        expect(keys("과")).toBe("ㄱㅗㅏ");
        // Decomposed names, as macOS writes them.
        expect(labels("설정",[item("설정".normalize("NFD"))])).toHaveLength(1);
    });
    it("needs every word, in the name or the hint, and puts names that begin with it first", () => {
        const items = [item("Claude 1","shop-api"),item("새 세션","shop-api"),item("shop-api","프로젝트"),item("Codex 2","shop-web")];
        expect(labels("SHOP api",items)).toEqual(["shop-api","Claude 1","새 세션"]);
        expect(labels("claude shop",items)).toEqual(["Claude 1"]);
        expect(labels("zzz",items)).toEqual([]);
        expect(labels("  ",items)).toHaveLength(4);
    });
});

it("offers the sessions of the current project first and leaves out archived projects", () => {
    const session = (id: string) => ({session:{id,title:"Claude " + id,source:"ccc",phase:"running",refs:{runtime:"claude"}},depth:0});
    const shown: unknown[] = [], made: (string | undefined)[] = [];
    const store = {
        view:() => ({project:"b"}),show:(view: unknown) => { shown.push(view); },
        projects:() => [{id:"a",name:"alpha",archived:false},{id:"b",name:"beta",archived:false},{id:"c",name:"old",archived:true},{id:"d",name:"2026-12-23",archived:false,loose:true}],
        rows:(project: string) => ({active:[session(project + "1")],archived:[]}),
    } as unknown as Parameters<typeof sessionCommands>[0];
    const list = sessionCommands(store,project => made.push(project));
    expect(list.map(c => c.label)).toEqual(["Claude b1","Claude a1","Claude d1","새 세션","새 스레드","새 스레드","beta","alpha"]);
    // A session without a project does not name the folder that CCC made for it.
    expect(list.slice(2,4).map(c => c.hint)).toEqual(["최근 · 종료됨","프로젝트 없이"]);
    list[1].run();
    list[3].run();
    list[4].run();
    expect(shown).toEqual([{project:"a",session:"a1"}]);
    expect(made).toEqual([undefined,"b"]);
});

it("finds tools before conversations of before, also if the name of one begins with the word",() => {
    standInPage();
    Object.assign(document,{querySelector:() => null});
    const command = (label: string, hint: string) => ({label,hint,run() { /* nothing */ }});
    openCommands([command("변경 사항","도구 · Git")],[command("git 정리","가게")],null);
    type Shown = StandInElement & {id: string; value: string};
    const all = (document.body as unknown as StandInElement).all as Shown[], field = all.find(e => e.tag === "input")!, shown = () => all.find(e => e.id === "command-list")!.children.map(e => (e as StandInElement).textContent);
    expect(shown()).toHaveLength(2);
    field.value = "git";
    field.dispatchEvent(new Event("input"));
    expect(shown().map(t => t.includes("변경 사항"))).toEqual([true,false]);
});
