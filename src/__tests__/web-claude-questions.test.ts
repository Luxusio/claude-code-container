import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { createTalk } from "../../web/talk/view.js";
import { openingQuestion } from "../../web/terminal/opening.js";
import { followScreen } from "../../web/terminal/screen.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

// The screens of Claude Code 2.1.358 as its terminal showed them.
const screens = Object.fromEntries(readFileSync(new URL("fixtures/claude-questions.txt",import.meta.url),"utf8").replace(/\r\n/g,"\n").split(/^## /m).slice(1).map(s => [s.slice(0,s.indexOf("\n")),s.slice(s.indexOf("\n") + 1)]));
const asked = (name: string) => openingQuestion("claude",screens[name]), keys = (name: string) => asked(name)!.text.split("\n").slice(1);
afterEach(() => { vi.unstubAllGlobals(); });

it("says that Enter ends Claude while it asks about the folder, and follows the marked line", () => {
    expect(asked("trust")).toMatchObject({name:"trust",title:"Claude가 이 폴더를 믿어도 되는지 묻습니다",from:1});
    expect(keys("trust")).toEqual(["지금 Enter · ‘No, exit’: Claude를 끝냅니다.","↓ 키로 고르고 Enter · ‘Yes, I trust’: 이 폴더를 믿고 시작합니다."]);
    expect(keys("trustMoved")).toEqual(["지금 Enter · ‘Yes, I trust’: 이 폴더를 믿고 시작합니다.","↑ 키로 고르고 Enter · ‘No, exit’: Claude를 끝냅니다."]);
    expect(keys("trustNarrow")).toEqual(keys("trust"));
});
it("says that the answer is about more than the folder if Claude asks about its repository", () => {
    expect(asked("repository")?.name).toBe("repository");
    expect(keys("repository")).toEqual(["지금 Enter · ‘No, exit’: Claude를 끝냅니다.","↓ 키로 고르고 Enter · ‘Yes, I trust’: 저장소 전체를 믿고 시작합니다."]);
});
it("says that Enter ends Claude while it asks about the mode without questions", () => {
    expect(asked("bypass")?.name).toBe("bypass");
    expect(keys("bypass")).toEqual(["지금 Enter · ‘No, exit’: Claude를 끝냅니다.","↓ 키로 고르고 Enter · ‘Yes, I accept’: 묻지 않는 방식으로 시작합니다."]);
});
it("explains the question about the automatic mode, also in a narrow terminal", () => {
    expect(asked("auto")?.name).toBe("auto");
    expect(keys("auto")).toEqual(["지금 Enter · ‘Yes, set auto mode’: 지금부터 자동 모드를 쓰고, 다음에도 그렇게 시작합니다.","↓ 키로 고르고 Enter · ‘No, keep’: 지금 방식을 그대로 씁니다."]);
    const narrow = screens.auto.replace("mode your default permission","mode your\n  default permission").replace("mode as my","mode as\n    my");
    expect(openingQuestion("claude",narrow)?.text).toBe(asked("auto")?.text);
});
it("explains the question about the colors", () => { expect(asked("theme")).toMatchObject({name:"theme",title:"Claude가 터미널에서 쓸 색을 묻습니다"}); });
it("explains the question about the key", () => {
    expect(asked("key")?.name).toBe("key");
    expect(keys("key").map(k => k.split(":")[0])).toEqual(["지금 Enter · ‘No’","↑ 키로 고르고 Enter · ‘Yes’"]);
});
it("explains the notes before the start", () => { expect(asked("notes")).toMatchObject({name:"notes"}); expect(asked("notes")!.text).toContain("Enter를 누르세요"); });
it("explains both screens of the login", () => {
    expect([asked("login")?.name,asked("code")?.name]).toEqual(["login","code"]);
    expect(keys("login").map(k => k.split(":")[0])).toEqual(["지금 Enter · ‘Claude account with subscription’","↓ 키로 고르고 Enter · ‘Anthropic Console account’","↓ 키로 고르고 Enter · ‘3rd-party platform’"]);
});
it("explains the question about a server of the project", () => {
    expect(asked("mcp")?.name).toBe("mcp");
    expect(keys("mcp").map(k => k.split(":")[0])).toEqual(["지금 Enter · ‘Continue without’","↑ 키로 고르고 Enter · ‘Use this MCP server’","↑ 키로 고르고 Enter · ‘Use this and all future’"]);
});
it("explains the question about files outside of the folder", () => {
    expect(asked("imports")?.name).toBe("imports");
    expect(keys("imports")[0]).toBe("지금 Enter · ‘No, disable external’: 그 파일 없이 시작합니다.");
});
it("explains the question about the limit, below what was said before", () => {
    expect(asked("limit")?.name).toBe("limit");
    expect(keys("limit").map(k => k.split(":")[0])).toEqual(["지금 Enter · ‘Stop and wait for limit’","↓ 키로 고르고 Enter · ‘Wait here, then continue’","↓ 키로 고르고 Enter · ‘Upgrade your plan’"]);
});
it("says nothing of what it does not know for certain", () => {
    expect(asked("began")).toBeUndefined();
    // The words of a question in the conversation, above the line where the user writes.
    for (const name of ["trust","bypass","auto","theme","notes","code","limit"]) expect(openingQuestion("claude",screens[name] + "\n" + screens.began)).toBeUndefined();
    // Other answers mean something else, and another tool too.
    expect(openingQuestion("claude",screens.trust.replace("No, exit","No, look only"))).toBeUndefined();
    expect(openingQuestion("codex",screens.trust)).toBeUndefined();
    expect(openingQuestion("claude","Pick a colour\n ❯ Red\n   Blue")).toBeUndefined();
});

const session = {id:"s",project:"p",state:"running",createdAt:1,refs:{runtime:"claude"},activity:{state:"waiting",since:1}};
/** The owner of the terminal: once the whole output, and then nothing new. */
const reads = (text: string) => (action: string, params: {after?: number; wait: number; client?: string}) => action === "sessionRead"
    ? params.after ? new Promise(() => undefined) : Promise.resolve({data:text.replaceAll("\n","\r\n"),cursor:text.length,gap:false,exited:false,cols:110,rows:40,sizes:[{at:0,cols:110,rows:40}]})
    : params.wait ? new Promise(() => undefined) : Promise.resolve({state:"1",entries:[],listens:false,busy:false,said:[],entered:[]});

it("reads the screen of a terminal that is not shown", async () => {
    const told: string[] = [], end = new AbortController();
    void followScreen(reads(screens.trust) as never,session,text => { told.push(text); },end.signal);
    await vi.waitFor(() => expect(told).toHaveLength(1));
    end.abort();
    expect(openingQuestion("claude",told[0])?.text).toBe(asked("trust")?.text);
});
it.each([["trust","Claude가 이 폴더를 믿어도 되는지 묻습니다"],["began","시작하기 전에 답할 것이 있습니다. 로그인, 폴더 확인, 도구 설정일 수 있습니다"]])("names in the conversation what the terminal asks: %s", async (name, words) => {
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    standInPage();
    setPage({connection:{reachable:() => Promise.resolve()},store:{on:() => () => undefined,sessions:() => []}} as never);
    const request = vi.fn(reads(screens[name])), talk = createTalk({request,failed:vi.fn(),onEvents:() => () => undefined} as unknown as App,{terminal() {},changed() {}}), root = inPage(talk.root);
    talk.setVisible(true);
    talk.show(session as never,true);
    await vi.waitFor(() => expect(request.mock.calls.some(([action,{after}]) => action === "sessionRead" && after)).toBe(true),5000);
    expect(root.textContent).toContain(words);
    talk.dispose();
});
