import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { RunDetail } from "../../web/automation/model.js";
import { runDetail } from "../../web/automation/runs.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** What a run shows that waits like this, and where its buttons lead. */
function shown(wait: object) {
    const open = vi.fn(), root = new StandInElement("div");
    const run = {id:"r",rule:"a",name:"a",version:1,project:"p",createdAt:0,event:{type:"schedule",at:0,data:{}},status:"limit",retried:false,
        steps:[{id:"job",type:"session.delegate",activity:{path:"job",state:"waiting",attempts:[],wait:{id:"w",reason:"limit",key:"k",...wait}}}]} as unknown as RunDetail;
    const nodes = runDetail(run,{app:{open} as unknown as App,title:t => t,startedBy:t => t,act:async () => undefined,leave() { /* not asked for */ },replies:new Map()});
    root.append(...nodes.filter(n => !!n) as never[]);
    return {open,button:(label: string) => root.querySelectorAll("button").find(b => b.textContent.includes(label))};
}

it("leads to the environment of the project while a run waits for its container", () => {
    const {open,button} = shown({cause:"container",question:"실행 환경 화면에서 준비하세요."});
    button("실행 환경 열기")!.press();
    expect(open).toHaveBeenCalledWith("environments",{project:"p"});
    expect(shown({cause:"places"}).button("실행 환경 열기")).toBeUndefined();
});
