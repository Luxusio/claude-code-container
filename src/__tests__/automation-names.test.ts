import { describe, expect, it, vi } from "vitest";
import { namesFrom } from "../../web/automation/names.js";
import { detailOf, lookOf } from "../../web/automation/blockview.js";
import { sources, startedFrom, type Catalog, type Definition } from "../../web/automation/model.js";
import { whenText } from "../../web/automation/simple.js";

const settled = () => new Promise(done => setTimeout(done));
function page(lists: Record<string,{choices: {value: string; label: string}[]; uses?: string[]} | Error>) {
    let time = 1000000;
    const asked: {from: string; given: object}[] = [], changed = vi.fn();
    const request = (async (_action: string, params: {from: string; given: object}) => {
        asked.push(params);
        const found = lists[params.from];
        if (found instanceof Error) throw found;
        return {uses:[],...found};
    }) as unknown as Parameters<typeof namesFrom>[0]["request"];
    return {names:namesFrom({request},changed,() => time),asked,changed,later(ms: number) { time += ms; }};
}
describe("the names of values",() => {
    it("shows the present name, asks once for many places and again after some minutes",async () => {
        const lists = {"slack/channel":{choices:[{value:"C1",label:"#alerts"}]}}, p = page(lists);
        expect([p.names.of("slack/channel",{},"C1"),p.names.of("slack/channel",{},"C1")]).toEqual(["확인하는 중…","확인하는 중…"]);
        await settled();
        expect([p.names.of("slack/channel",{},"C1"),p.names.of("slack/channel",{},"C2"),p.asked.length,p.changed.mock.calls.length]).toEqual(["#alerts","C2 (이름을 찾지 못함)",1,1]);
        lists["slack/channel"].choices = [{value:"C1",label:"#incidents"}];
        p.later(6 * 60000);
        expect(p.names.of("slack/channel",{},"C1"),"the old name until the new one is there").toBe("#alerts");
        await settled();
        expect(p.names.of("slack/channel",{},"C1")).toBe("#incidents");
    });
    it("reads a list again when a field that it depends on has changed, and for nothing else",async () => {
        const p = page({"slack/author":{choices:[{value:"A1",label:"Grafana (앱)"},{value:"U1",label:"민수"}],uses:["channel"]}});
        await p.names.read("slack/author",{channel:"C1",contains:"x"});
        await p.names.read("slack/author",{channel:"C1",contains:"xy"});
        expect([p.asked.length,p.names.of("slack/author",{channel:"C1"},"A1, U1")]).toEqual([1,"Grafana (앱), 민수"]);
        await p.names.read("slack/author",{channel:"C2"});
        expect(p.asked).toHaveLength(2);
    });
    it("keeps the value in view if the service does not answer, and does not ask without end",async () => {
        const p = page({"slack/channel":new Error("no")});
        p.names.of("slack/channel",{},"C1");
        await settled();
        for (let i = 0; i < 5; i++) expect(p.names.of("slack/channel",{},"C1")).toBe("C1 (이름을 찾지 못함)");
        expect(p.asked).toHaveLength(1);
    });
    it("stands in the blocks instead of the IDs",async () => {
        const p = page({"slack/channel":{choices:[{value:"C1",label:"#alerts"}]},"slack/place":{choices:[{value:"U1",label:"민수 (DM)"}]}});
        await Promise.all([p.names.read("slack/channel",{}),p.names.read("slack/place",{})]);
        const catalog: Catalog = {codeError:null,events:[],names:p.names,triggers:[{id:"slack/message",title:"새 글",output:{},settings:[{key:"channel",title:"채널",type:"text",choicesFrom:"slack/channel"}]}],
            operations:[{id:"slack/send",title:"Slack에 보내기",effect:"write",input:{type:"object",properties:{to:{type:"string",title:"받는 곳","x-ccc-choices":"slack/place"}}},output:{}}]};
        const d: Definition = {trigger:{type:"slack/message",settings:{channel:"C1"}},steps:[{id:"a",type:"slack/send",input:{to:"U1"}}],limit:1};
        expect([whenText(d,id => id,catalog)[1],detailOf(d.steps[0],lookOf(d,[],catalog,[]))]).toEqual(["채널: #alerts","받는 곳: 민수 (DM)"]);
    });
    it("knows the values that a button of 홈 gives, and says that it starts there",() => {
        const catalog: Catalog = {codeError:null,events:[],names:page({}).names,triggers:[{id:"manual",title:"직접 시작",output:{},settings:[]}],operations:[]};
        const by = (path: string): Definition => ({trigger:{type:"manual",settings:{}},steps:[{id:"a",type:"x",input:{text:"{{" + path + "}} 하기"}}],limit:1});
        expect(["issue.key","app.ask","steps.a.x"].map(p => startedFrom(by(p)))).toEqual(["issue","app",undefined]);
        expect(sources(by("issue.key"),0,catalog).map(s => s.path)).toEqual(expect.arrayContaining(["issue.key","issue.title","issue.url"]));
        expect(whenText(by("issue.key"),id => id,catalog)[0]).toBe("이슈 목록에서 시작 버튼을 누르면");
    });
});
