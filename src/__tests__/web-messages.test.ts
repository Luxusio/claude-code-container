import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    const create = document.createElement.bind(document);
    // Not in a document, so the panel puts its content there with every drawing.
    Object.assign(document,{activeElement:null,createElement:(tag: string) => Object.assign(create(tag),{isConnected:false,contains:() => false})});
});
afterEach(() => { vi.unstubAllGlobals(); });
const settle = () => new Promise(done => setTimeout(done));

it("says that a result is being read only if the server says so, and shows the text when it is there", async () => {
    const {mount} = await import("../../web/messages/panel.js");
    const job = {id:"job",title:"일",runtime:"codex",state:"exited",phase:"completed",mode:"job",receives:false,linked:false,relation:"child"};
    const view = {session:{id:"s",title:"s",runtime:"claude",state:"running",phase:"open",receives:true,queued:0,delegates:false,parentMissing:false},
        others:[job],messages:[]};
    const answers: ((answer: object) => void)[] = [];
    let heard: (events: ServerEvent[], gap: boolean) => void = () => undefined;
    const app = {failed:vi.fn(),onEvents(_types: string[], handle: typeof heard) { heard = handle; return () => undefined; },
        request:(action: string) => action === "messageList" ? Promise.resolve(view) : new Promise(done => answers.push(done))};
    const root = inPage(document.createElement("div"));
    const panel = mount(root as unknown as HTMLElement,app as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    await settle();
    root.all.find(e => e.tag === "button" && e.textContent === "결과")!.press();
    const changed = () => heard([{sequence:1,at:1,type:"delegate.changed",project:"p",session:"job"}],false);
    const shown = () => root.all.filter(e => e.className === "msgs-body").map(e => e.textContent);
    answers[0]({phase:"completed",reading:true});
    await settle();
    expect(shown()).toEqual(["결과를 읽는 중입니다."]);
    changed();
    changed();
    expect(answers).toHaveLength(3);
    answers[2]({phase:"completed",result:"THE ANSWER"});
    await settle();
    answers[1]({phase:"completed",reading:true});
    await settle();
    expect(shown(),"a late answer does not count").toEqual(["THE ANSWER"]);
    changed();
    answers[3]({phase:"completed"});
    await settle();
    expect(shown()).toEqual(["남긴 내용이 없습니다."]);
    expect(app.failed).not.toHaveBeenCalled();
    panel.dispose();
});
