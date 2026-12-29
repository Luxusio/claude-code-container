import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import "../../web/app/messages.js";
import { mount } from "../../web/files/editor-panel.js";
import { openFile } from "../../web/files/selection.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/editor",() => ({edit:(_root: HTMLElement, _path: string, text: string) => ({text:() => text,replace() {},focus() {},dispose() {}})}));
beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });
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
