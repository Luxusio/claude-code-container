import { describe, expect, it, vi } from "vitest";
import { archivedCommands, pageCommands, sessionCommands } from "../../web/app/commands.js";
import { keys, search } from "../../web/app/search.js";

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

it("offers archived projects and archived sessions via archivedCommands", () => {
    const shown: unknown[] = [], loaded: string[] = [];
    const store = {
        view:() => ({project:"a"}),show:(view: unknown) => { shown.push(view); },loadSessions:async (id: string) => { loaded.push(id); },
        projects:() => [
            {id:"a",name:"alpha",archived:false},
            {id:"c",name:"old-proj",archived:true},
            {id:"d",name:"loose",archived:true,loose:true},
        ],
        rows:(project: string) => ({active:[],archived:project === "a" ? [{session:{id:"s-arch",title:"옛 대화",source:"ccc",state:"exited",completed:true,refs:{runtime:"claude"}},depth:0}] : []}),
    } as unknown as Parameters<typeof archivedCommands>[0];
    const items = archivedCommands(store);
    expect(items.map(i => [i.label,i.hint,i.archived])).toEqual([
        ["old-proj","보관한 프로젝트",true],
        ["옛 대화","alpha · 보관됨",true],
    ]);
    items[0].run();
    items[1].run();
    expect(shown).toEqual([{project:"c"},{project:"a",session:"s-arch"}]);
    expect(loaded).toEqual(["c"]);
});

it("pageCommands opens pages and settings with an explicit empty scope via app.open (L24)", () => {
    const opened: unknown[][] = [];
    const app = {open:(panel: string, scope?: object) => { opened.push([panel,scope]); }};
    const items = pageCommands(app as never,{tools:[],external:[],openTool:vi.fn(),newProject:vi.fn()});
    items.find(c => c.label === "작업")!.run();
    items.find(c => c.label === "일반 설정")!.run();
    items.find(c => c.label === "실행 환경")!.run();
    expect(opened).toEqual([["tasks",{}],["settings",{}],["environments",{}]]);
});

it("renders external plugin runtimes as '플러그인 · 다른 터미널' instead of raw plugin IDs (Batch 10B)", () => {
    const ext = (id: string, archived = false) => ({
        session:{id,title:"raw",source:"external",state:archived ? "exited" : "running",completed:archived,refs:{runtime:"acme/secret-agent"}},
        depth:0,
    });
    const store = {
        view:() => ({project:"a"}),show:vi.fn(),loadSessions:vi.fn(async () => undefined),
        projects:() => [{id:"a",name:"alpha",archived:false}],
        rows:() => ({active:[ext("s1",false)],archived:[ext("s2",true)]}),
    } as unknown as Parameters<typeof sessionCommands>[0] & Parameters<typeof archivedCommands>[0];
    expect(sessionCommands(store,vi.fn())[0].label).toBe("플러그인 · 다른 터미널");
    expect(archivedCommands(store)[0].label).toBe("플러그인 · 다른 터미널");
});
