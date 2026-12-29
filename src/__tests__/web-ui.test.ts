import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { button, field, iconButton, input, notice, row, select, setButton, toggle, type NoticeKind } from "../../web/ui/index.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });

it("does nothing when a blocked button is pressed, and says why to a screen reader", () => {
    const run = vi.fn(), made = button("저장",run,{submit:true,blocked:"이름을 입력하세요."}), element = inPage(made);
    expect(element.press(),"the form around it is not sent").toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(element.getAttribute("aria-description")).toBe("이름을 입력하세요.");
    expect(made.disabled,"a disabled button could not get the focus").toBeUndefined();
    setButton(made,{blocked:""});
    expect(element.press()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(element.getAttribute("aria-description")).toBeNull();
});

it("runs once however often a busy button is pressed, and is usable again after a failure", async () => {
    let end = (_error?: Error) => { /* replaced */ };
    const run = vi.fn(() => new Promise<void>((done,fail) => { end = error => { if (error) fail(error); else done(); }; }));
    const made = button("보내기",run), element = inPage(made), unhandled = vi.fn();
    process.once("unhandledRejection",unhandled);
    element.press(); element.press();
    expect(run).toHaveBeenCalledTimes(1);
    expect(element.getAttribute("aria-busy")).toBe("true");
    expect(element.textContent,"the label keeps the width and the name").toBe("보내기");
    end();
    await vi.waitFor(() => expect(element.getAttribute("aria-busy")).toBeNull());
    element.press();
    end(new Error("x"));
    await vi.waitFor(() => expect(element.getAttribute("aria-busy")).toBeNull());
    // Whoever forgot to handle it finds it at the page, which shows it as an error of CCC.
    await vi.waitFor(() => expect(unhandled).toHaveBeenCalledTimes(1));
});

it("names an icon button and changes only what is asked for", () => {
    const made = iconButton("close","닫기",undefined,{blocked:"저장 중"}), element = inPage(made);
    expect([element.getAttribute("aria-label"),made.dataset.tip]).toEqual(["닫기","닫기"]);
    setButton(made,{busy:true});
    expect(element.getAttribute("aria-disabled")).toBe("true");
});

it("tells whether a button that switches a filter is on, and leaves other buttons without that state", () => {
    const made = button("통신",undefined,{pressed:true});
    expect(made.getAttribute("aria-pressed")).toBe("true");
    setButton(made,{pressed:false});
    expect(made.getAttribute("aria-pressed")).toBe("false");
    setButton(made,{busy:true});
    expect(made.getAttribute("aria-pressed")).toBe("false");
    expect(button("저장").getAttribute("aria-pressed")).toBeNull();
});

it("connects a field with its name, its hint and its error", () => {
    const control = input(), {root,error} = field("이름",control,{hint:"짧게"}), element = inPage(control);
    const label = inPage(root).all.find(e => e.tag === "label")!;
    expect((label as unknown as HTMLLabelElement).htmlFor).toBe(control.id);
    const withId = (id: string) => inPage(root).all.find(e => (e as unknown as HTMLElement).id === id)!;
    const described = () => element.getAttribute("aria-describedby")!.split(" ").map(id => withId(id).textContent);
    expect(described()).toEqual(["짧게"]);
    error("너무 깁니다.");
    expect([element.getAttribute("aria-invalid"),described()]).toEqual(["true",["너무 깁니다.","짧게"]]);
    error();
    expect([element.getAttribute("aria-invalid"),described()]).toEqual([null,["짧게"]]);
});

it("offers to repeat only what had no effect, and interrupts only for an error of CCC", () => {
    const offered = (kind: NoticeKind) => {
        const element = inPage(notice({kind,text:"x",...(kind === "defect" ? {incident:"1",copy:"1"} : {})},{again() { /* repeat */ },check() { /* read */ }}));
        return [element.getAttribute("role"),element.all.filter(e => e.tag === "button").map(e => e.textContent)];
    };
    expect(offered("input")).toEqual(["status",[]]);
    expect(offered("state")).toEqual(["status",[]]);
    expect(offered("outside")).toEqual(["status",["다시 시도"]]);
    expect(offered("unsure")).toEqual(["status",["상태 확인"]]);
    expect(offered("defect")).toEqual(["alert",["상태 확인","오류 정보 복사"]]);
});

it("offers to load a page of another version again, once, also where a notice gets no next step", () => {
    const buttons = (actions?: object) => inPage(notice({kind:"state",text:"x",reload:true},actions)).all.filter(e => e.tag === "button").map(e => e.textContent);
    expect(buttons()).toEqual(["페이지 새로고침"]);
    expect(buttons({next:{label:"페이지 새로고침",run() { /* reload */ }}})).toEqual(["페이지 새로고침"]);
});

it("shows the old value of a switch again when the change failed", async () => {
    const unhandled = vi.fn();
    process.once("unhandledRejection",unhandled);
    const box = inPage(toggle("알림",{onchange:() => Promise.reject(new Error("x"))})).all[0] as unknown as HTMLInputElement;
    box.checked = true;
    box.onchange!(new Event("change"));
    await vi.waitFor(() => expect(box.checked).toBe(false));
    await vi.waitFor(() => expect(unhandled).toHaveBeenCalled());
});

it("never chooses an option that is blocked, and puts no action inside a line that is a button", () => {
    expect(select([{value:"a",label:"A",blocked:"꺼짐"},{value:"b",label:"B"}],{value:"a"}).value).toBe("b");
    const line = inPage(row({title:"x",open() { /* open */ },actions:[button("닫기")]}));
    expect(line.children.map(c => (c as typeof line).tag)).toEqual(["button","button"]);
});

it("links a line only to a web page, in a new tab that knows nothing of this one", () => {
    const main = (href: string) => inPage(row({title:"x",href})).children[0] as ReturnType<typeof inPage>;
    expect(main("https://example.org/1")).toMatchObject({tag:"a",href:"https://example.org/1",target:"_blank",rel:"noopener noreferrer"});
    expect(main("javascript:alert(1)").tag).toBe("div");
});
