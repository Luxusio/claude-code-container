import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import "../../web/app/messages.js";
import { mount } from "../../web/files/editor-panel.js";
import { openFile } from "../../web/files/selection.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/editor",() => ({edit:(_root: HTMLElement, _path: string, text: string) => ({text:() => text,replace() {},focus() {},dispose() {}})}));
beforeEach(standInPage);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const settle = () => new Promise(done => setTimeout(done,20));

it("says in the editor which file it cannot show and offers its folder, until another file opens", async () => {
    const at = {project:"p",checkout:"c"}, asked: string[] = [];
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    const request = async (action: string, {path}: {path?: string}) => {
        asked.push(action);
        if (path?.endsWith(".xlsx")) throw new RequestError("file-binary","Binary files cannot be edited.");
        if (path?.endsWith(".csv")) throw new RequestError("file-binary","Only UTF-8 text files can be edited.",{encoding:true},{action:"fileRead"});
        return {revision:"1",mode:0o644,text:"안녕"};
    };
    const root = inPage(document.createElement("div")), app = {request,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    const seen = () => root.all.filter(e => (e as unknown as {className?: string}).className?.includes("ui-notice")).map(e => e.textContent).join();
    openFile({...at,path:"예산/표.xlsx",from:at});
    await settle();
    expect(seen()).toContain("‘표.xlsx’ 파일을 여기서 열지 못했습니다");
    expect(seen()).toContain("그 파일을 만든 프로그램에서 여세요");
    expect(app.failed).not.toHaveBeenCalled();
    root.all.find(e => e.tag === "button" && /열기$/.test(e.textContent) && !e.textContent.includes("목록"))!.press();
    expect(asked).toContain("folderReveal");
    openFile({...at,path:"주문.csv",from:at});
    await settle();
    expect(seen()).toContain("UTF-8이 아닌 방식(예: EUC-KR)");
    openFile({...at,path:"메모.txt",from:at});
    await settle();
    expect(seen()).toBe("");
    panel.dispose();
});

it("turns a lost verification read after fileWrite into an unconfirmed save, not offline", async () => {
    const at = {project:"p",checkout:"c"};
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    let current = "안녕";
    let onChange: (() => void) | undefined;
    const editorMod = await import("../../web/editor");
    vi.spyOn(editorMod,"edit").mockImplementation(((_root: HTMLElement, _path: string, text: string, changed: () => void) => {
        current = text;
        onChange = changed;
        return {text:() => current,replace(next: string) { current = next; },focus() {},dispose() {}};
    }) as never);
    const request = async (action: string) => {
        if (action === "fileRead") return {revision:"1",mode:0o644,text:"안녕"};
        throw new Error("unexpected " + action);
    };
    let doneResult: unknown;
    const rawChange = createChange({
        send:(async action => {
            if (action === "fileWrite") return {revision:"2"};
            if (action === "fileRead") throw new RequestError("offline","",undefined,{kind:"outside",action:"fileRead",about:at});
            throw new Error("unexpected " + action);
        }) as never,
        isRead:action => action === "fileRead",
        allow:async () => false,failed:vi.fn(),say:vi.fn(),tell:vi.fn(),projectName:() => undefined,
    });
    const change: App["change"] = async options => {
        const result = await rawChange(options);
        doneResult = options.done(result.value);
        return result;
    };
    const root = inPage(document.createElement("div")), app = {request,change,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    openFile({...at,path:"메모.txt",from:at});
    await settle();
    current = "바꿈";
    onChange?.();
    root.all.find(e => e.tag === "button" && e.textContent === "저장")!.press();
    await settle();
    const notices = root.all.filter(e => (e as unknown as {className?: string}).className?.includes("ui-notice")).map(e => e.textContent).join("\n");
    expect(notices).toContain("처리됐는지 확인하지 못했습니다");
    expect(notices).not.toContain("서버 연결이 끊겼습니다");
    expect(doneResult).toMatchObject({kind:"unsure",title:"저장됐는지 확인하지 못했습니다"});
    panel.dispose();
});

it("omits folder reveal action when opening failed due to offline, unknown-checkout, or folder-missing", async () => {
    const at = {project:"p",checkout:"c"};
    setPage({store:{scope:() => at,project:() => undefined,on:() => () => undefined},connection:{reachable:async () => true}} as never);
    let nextCode = "offline";
    const request = async () => { throw new RequestError(nextCode,"",{},{action:"fileRead"}); };
    const root = inPage(document.createElement("div")), app = {request,failed:vi.fn()}, panel = mount(root as unknown as HTMLElement,app as unknown as App,at);
    const buttons = () => root.all.filter(e => e.tag === "button").map(e => e.textContent);
    for (const code of ["offline","unknown-checkout","folder-missing"]) {
        nextCode = code;
        openFile({...at,path:"a.txt",from:at});
        await settle();
        expect(buttons().some(label => /탐색기|Finder|폴더 열기/.test(label)),code).toBe(false);
    }
    nextCode = "file-binary";
    openFile({...at,path:"a.xlsx",from:at});
    await settle();
    expect(buttons().some(label => /탐색기|Finder|폴더 열기/.test(label)),"file-binary").toBe(true);
    panel.dispose();
});
