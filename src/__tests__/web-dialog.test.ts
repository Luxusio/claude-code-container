import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
