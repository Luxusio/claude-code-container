import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { confirm } from "../../web/ui/organisms/dialog.js";
import { draftOf, isTyping } from "../../web/ui/organisms/draft.js";
import { form } from "../../web/ui/organisms/form.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
});
afterEach(() => { vi.unstubAllGlobals(); });

const settle = () => new Promise(done => setTimeout(done));
function gate() {
    let open!: () => void;
    const opened = new Promise<void>(done => { open = done; });
    return {opened,open};
}
function opened(steps: {prepare?(): unknown; submit(): unknown}) {
    const result = form({title:"t",about:"",action:"go",body:[],failed:() => undefined,...steps});
    const box = inPage(document.body).querySelectorAll("dialog")[0], sent = box.querySelectorAll("form")[0];
    const cancel = box.querySelectorAll("button").find(b => b.textContent === "취소")!;
    const submit = () => { (sent as unknown as {onsubmit(event: Event): void}).onsubmit(new Event("submit",{cancelable:true})); };
    return {result,box,cancel,submit};
}

it("can be closed while it prepares, and then changes nothing", async () => {
    const ready = gate(), change = vi.fn(), {result,box,cancel,submit} = opened({prepare:() => ready.opened,submit:change});
    submit();
    await settle();
    expect(box.getAttribute("closedby")).toBeNull();
    cancel.press();
    expect(await result).toBe(false);
    ready.open();
    await settle();
    expect(change).not.toHaveBeenCalled();
});

it("cannot be closed while the change is being sent", async () => {
    const sent = gate(), {result,box,cancel,submit} = opened({prepare:() => undefined,submit:() => sent.opened});
    submit();
    await settle();
    expect(box.getAttribute("closedby")).toBe("none");
    cancel.press();
    expect(box.open).toBe(true);
    sent.open();
    expect(await result).toBe(true);
});

it("gives the focus to the safe answer of a question that comes while the user types elsewhere", () => {
    const focused = (question: object) => {
        void confirm({title:"?",action:"열기",...question});
        return inPage(document.body).querySelectorAll("dialog").at(-1)!.all.filter(e => (e as unknown as {autofocus?: boolean}).autofocus).map(e => e.textContent);
    };
    expect([focused({}),focused({sudden:true}),focused({danger:true})]).toEqual([["열기"],["취소"],["취소"]]);
});

it("keeps what the user typed when a dialog is left by accident, and not what the dialog has filled in by itself", () => {
    const field = () => ({tagName:"INPUT",type:"text",value:"",defaultValue:"",dispatchEvent() { /* nobody listens */ }});
    const open = () => { const own = field(); return {own,left:draftOf("")("프로젝트 만들기",{querySelectorAll:() => [own]} as never)}; };
    const first = open();
    first.own.value = first.own.defaultValue = "잘못 고른 폴더";
    first.left(true);
    const second = open();
    expect(second.own.value).toBe("");
    second.own.value = "내가 쓴 이름";
    second.left(true);
    const third = open();
    expect(third.own.value).toBe("내가 쓴 이름");
    third.left(false);
});

it("knows of words in an open dialog, which a reload would take away", () => {
    const own = {tagName:"TEXTAREA",value:"",defaultValue:""}, left = draftOf("typing")("작업 추가",{querySelectorAll:() => [own]} as never);
    expect(isTyping()).toBe(false);
    own.value = "긴 글";
    expect(isTyping()).toBe(true);
    left(true);
    expect(isTyping()).toBe(false);
});
