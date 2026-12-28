import { expect, it } from "vitest";
import { RequestError, type Send } from "../../web/app/contract.js";
import { createRuleMaker } from "../../web/boards/making.js";
import { startRule } from "../../web/boards/rule.js";

const rule = (prompt: string) => startRule({project:{id:"p1",name:"shop"},runtime:"claude",environment:"docker",prompt},[]);
/** The part of the server that keeps automations. */
function server(problems: {text: string; warning?: boolean}[] = []) {
    const kept = new Set<string>();
    const send = (async (action: string, params: {rule?: string}) => {
        if (action === "automationCreate") { const id = "r" + (kept.size + 1); kept.add(id); return {id}; }
        if (action === "automationDelete") { kept.delete(params.rule!); return {}; }
        return {id:params.rule,revision:1,problems,unread:[]};
    }) as unknown as Send;
    return {kept,send};
}

it("says why the automation of a list cannot start", async () => {
    const {send} = server([{text:"경고",warning:true},{text:"이 단계에는 프로젝트가 필요합니다."}]);
    await expect(createRuleMaker().make(send,rule("x"))).rejects.toThrow("이 단계에는 프로젝트가 필요합니다.");
});

it("removes an automation that no list uses in the end", async () => {
    const {kept,send} = server(), making = createRuleMaker(), full = () => Promise.reject(new RequestError("full","",undefined,{kind:"state"}));
    await expect(making.use(await making.make(send,rule("a")),full)).rejects.toThrow();
    // Pressing again goes on with the same one. Another text needs another one.
    await making.make(send,rule("a"));
    expect([...kept]).toEqual(["r1"]);
    const second = await making.make(send,rule("b"));
    expect([...kept]).toEqual([second]);
    expect(making.left()).toBe(true);
    await making.drop(send);
    expect(kept.size).toBe(0);
});

it("keeps the automation that a list uses or may use", async () => {
    for (const save of [async () => undefined,() => Promise.reject(new RequestError("unconfirmed","",undefined,{kind:"unsure"}))]) {
        const {kept,send} = server(), making = createRuleMaker();
        await making.use(await making.make(send,rule("a")),save).catch(() => undefined);
        expect(making.left()).toBe(false);
        await making.drop(send);
        expect(kept.size).toBe(1);
    }
});
