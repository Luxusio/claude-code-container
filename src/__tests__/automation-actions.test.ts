import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ruleActions, type ActionPorts } from "../../web/automation/actions.js";
import type { RuleDetail } from "../../web/automation/model.js";
import { answered, begin, blank, type Work } from "../../web/automation/work.js";
import { createChange } from "../../web/app/change.js";
import { RequestError, type Send } from "../../web/app/contract.js";

const rule = (id: string, more: Partial<RuleDetail> = {}) => ({id,name:id,enabled:false,revision:1,versions:[],reviewed:[],since:0,problems:[],unread:[],
    definition:blank(),...more}) as unknown as RuleDetail;
const saved = (id: string, more?: Partial<RuleDetail>) => begin({rule:rule(id,more),name:id,draft:blank()});
const created = (name: string) => begin({name,draft:blank()});

interface Call { action: string; params: Record<string,any>; answer(value: unknown): void; refuse(error: unknown): void }
let calls: Call[], onScreen: Work | undefined, used: number, listed: string[];
const told = {tell:vi.fn(), wait:vi.fn(), draw:vi.fn()}, showProblems = vi.fn(), started = vi.fn(), renewed = vi.fn(), replaced = vi.fn(), failed = vi.fn(), say = vi.fn(), confirm = vi.fn(async () => true);
beforeEach(() => {
    calls = [];
    used = 0;
    listed = [];
    onScreen = undefined;
});
afterEach(() => { vi.clearAllMocks(); });
/** Every request but the one for the list waits until the test answers it. */
function setup() {
    const request = (action: string, params: object) => new Promise((answer,refuse) => { calls.push({action,params:structuredClone(params),answer,refuse}); });
    const change = createChange({allow:async () => false,isRead:a => a === "automationRead" || a === "automationList",send:request as Send,failed,say,tell:vi.fn(),projectName:() => undefined});
    return ruleActions({
        app:{request,change,say,confirm}, head:told, question:{next:() => new AbortController().signal},
        onScreen:(w: Work) => w === onScreen, used:() => used, listed:() => listed, stored:answered,
        showProblems,started,renewed,replaced,moved:vi.fn(),removed:vi.fn(),list:async () => undefined,refresh:vi.fn(),failed,
    } as unknown as ActionPorts);
}
const next = (action: string, at = 0) => vi.waitFor(() => {
    const call = calls.filter(c => c.action === action)[at];
    if (!call) throw new Error("No " + action);
    return call;
});
const settledNow = async (promise: Promise<unknown>) => {
    let ended = false;
    void promise.then(() => { ended = true; });
    await new Promise(done => setTimeout(done,5));
    return ended;
};

it("lets requests of two rules run at the same time, and says that a second one of the same rule has to wait", async () => {
    const actions = setup(), a = saved("a"), b = saved("b");
    onScreen = a;
    const first = actions.save(a);
    await actions.apply(a);
    expect(told.wait).toHaveBeenLastCalledWith(true);
    onScreen = b;
    const second = actions.save(b);
    expect(calls.map(c => c.params.rule)).toEqual(["a","b"]);
    calls[1].answer(rule("b",{revision:2}));
    await second;
    calls[0].answer(rule("a",{revision:2}));
    await first;
    expect([a.rule!.revision,b.rule!.revision]).toEqual([2,2]);
});

it("waits for a new rule that may be the one to open, and not for the sake of a rule that was there before", async () => {
    const actions = setup(), w = created("새 자동화");
    listed = ["old"];
    const applying = actions.apply(w), known = actions.known("new");
    expect(await settledNow(actions.known("old"))).toBe(true);
    expect(await settledNow(known)).toBe(false);
    (await next("automationCreate")).answer(rule("new"));
    await known;
    // Now the rule belongs to the Work, and the rest of the request changes it once more.
    const settled = actions.settled("new");
    expect(await settledNow(settled)).toBe(false);
    expect(await settledNow(actions.settled("old"))).toBe(true);
    (await next("automationRead")).answer(rule("new"));
    (await next("automationActivate")).answer(rule("new",{enabled:true,revision:2}));
    await Promise.all([settled,applying]);
    expect(w.rule).toMatchObject({enabled:true,revision:2});
});

it("asks for the same rule again after a lost answer, and saves what was changed since over it", async () => {
    const actions = setup(), w = created("새 자동화");
    let running = actions.save(w);
    calls[0].refuse(new RequestError("unconfirmed","",undefined,{kind:"unsure"}));
    await running;
    w.draft.limit = 9;
    running = actions.save(w);
    expect(calls[1]).toMatchObject({action:"automationCreate",params:{requestId:calls[0].params.requestId,draft:{limit:3}}});
    calls[1].answer(rule("new"));
    const second = await next("automationSave");
    expect(second.params).toMatchObject({rule:"new",revision:1,draft:{limit:9}});
    second.answer(rule("new",{revision:2}));
    await running;
    expect(w.rule!.revision).toBe(2);
});

it("creates the corrected rule after a refusal", async () => {
    const actions = setup(), w = created("새 자동화"), running = actions.save(w);
    calls[0].refuse(new RequestError("invalid","",undefined,{kind:"input"}));
    await running;
    w.draft.limit = 9;
    void actions.save(w);
    expect(calls[1]).toMatchObject({action:"automationCreate",params:{draft:{limit:9}}});
});

it("keeps a secret in the Work that asked, whatever is open when it comes", async () => {
    const actions = setup(), w = saved("a",{webhook:{url:"u",ready:false}});
    onScreen = w;
    const running = actions.renew(w);
    onScreen = saved("b");
    (await next("automationWebhook")).answer({url:"u",secret:"s"});
    await running;
    expect(w).toMatchObject({secret:{text:"s",shown:false},rule:{webhook:{ready:true}}});
    expect(renewed).toHaveBeenCalledWith(w);
});

it("says whether the user did something since the request, so that an answer does not open another view then", async () => {
    const actions = setup(), w = saved("a",{enabled:true}), problems = [{text:"x"}];
    onScreen = w;
    for (const [does,free] of [[() => undefined,true],[() => { used++; },false]] as const) {
        calls = [];
        let running = actions.start(w,w.rule!);
        const start = await next("automationStart");
        does();
        start.answer({run:"r"});
        await running;
        expect(started).toHaveBeenLastCalledWith("r",free);
        running = actions.save(w);
        const save = await next("automationSave");
        does();
        save.refuse(new RequestError("invalid","",{problems}));
        await running;
        expect(showProblems).toHaveBeenLastCalledWith(w,problems,free);
    }
});

it("tells the outcome of a rule that was left", async () => {
    const actions = setup(), w = saved("a",{problems:[{text:"x"}] as RuleDetail["problems"]});
    await actions.apply(w);
    expect(say).toHaveBeenCalledWith(expect.stringContaining("‘a’ 자동화: 고칠 문제가 있어 적용하지 않았습니다."));
    const running = actions.save(w);
    calls[0].refuse(new RequestError("changed",""));
    await running;
    expect(failed).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({about:expect.stringContaining("‘a’")}));
});

it("tries a rule once with what is on screen, and neither turns it on nor applies the same version again", async () => {
    const actions = setup(), w = saved("a");
    onScreen = w;
    w.name = "b";
    let running = actions.attempt(w);
    (await next("automationSave")).answer(rule("a",{revision:2}));
    (await next("automationRead")).answer(rule("a",{revision:2}));
    const activate = await next("automationActivate");
    expect(activate.params).toEqual({rule:"a",revision:2,enabled:false});
    activate.answer(rule("a",{revision:3,active:1}));
    const start = await next("automationStart");
    expect(start.params).toMatchObject({rule:"a",off:true});
    start.answer({run:"r"});
    await running;
    calls = [];
    running = actions.attempt(w);
    (await next("automationStart")).answer({run:"s"});
    await running;
    expect(calls.map(c => c.action)).toEqual(["automationStart"]);
});

it("carries out a click that comes while CCC saves by itself, with the rule as it is then, and only the first one", async () => {
    const actions = setup(), w = saved("a",{enabled:true});
    onScreen = w;
    w.draft.limit = 9;
    actions.keep(w);
    const save = await next("automationSave"), clicked = actions.enable(w,w.rule!,false);
    expect(told.wait).not.toHaveBeenCalledWith(true);
    // Changed while the save is on its way: that is saved too before the click gets its turn.
    w.draft.limit = 8;
    actions.keep(w);
    await actions.enable(w,w.rule!,false);
    expect(told.wait).toHaveBeenLastCalledWith(true);
    expect(calls).toHaveLength(1);
    save.answer(rule("a",{enabled:true,revision:2}));
    (await next("automationSave",1)).answer(rule("a",{enabled:true,revision:3}));
    const enable = await next("automationEnable");
    expect(enable.params).toEqual({rule:"a",enabled:false});
    enable.answer(rule("a",{revision:4}));
    await clicked;
    expect(w.rule).toMatchObject({enabled:false,revision:4});
    expect(calls).toHaveLength(3);
});

it("asks before a start by hand with what the user has to know, and not with what the clock would say", async () => {
    const actions = setup(), w = saved("a",{enabled:true});
    const asked = async (type: string, sample?: string) => {
        w.draft.trigger = {type,settings:{}};
        w.sample = sample;
        confirm.mockClear();
        await actions.start(w,w.rule!);
        return (confirm.mock.lastCall as unknown as [{text: string}])[0].text;
    };
    confirm.mockResolvedValue(false);
    expect(await asked("schedule")).not.toContain("{");
    expect(await asked("schedule",'{"late":true}')).toContain('"late"');
    expect(await asked("issue.assigned")).toContain("ABC-123");
    // Without the button of 홈 only the user can say which issue is meant.
    w.draft.steps = [{id:"start",type:"issue.start",title:"시작",input:{issue:"{{issue.key}}"}}];
    expect(await asked("manual",'{"issue":{"key":"ABC-7"}}')).toContain("ABC-7");
    await expect(asked("manual")).rejects.toThrow();
    expect(told.tell).toHaveBeenLastCalledWith(expect.stringContaining("홈의 이슈 목록에서"),expect.anything());
    confirm.mockResolvedValue(true);
});

it("offers to save a name again that did not arrive, because no button does that", async () => {
    const actions = setup(), w = onScreen = saved("a");
    w.name = "b";
    const saving = actions.rename(w);
    (await next("automationRename")).refuse(new RequestError("offline","",undefined,{kind:"outside"}));
    await saving;
    failed.mock.calls[0][1].again();
    const again = await next("automationRename",1);
    expect(again.params).toEqual({rule:"a",revision:1,name:"b"});
    again.answer(rule("a",{name:"b",revision:2}));
    await vi.waitFor(() => expect(w.saved).toContain('"b"'));
});

it("keeps w.rule and w.theirs intact until overwrite save succeeds, then clears w.theirs", async () => {
    const actions = setup(), w = onScreen = saved("a");
    const theirs = rule("a",{revision:5,name:"theirs"});
    w.name = "mine";
    w.theirs = theirs;

    // 1) Refused due to unread invalid JSON -> does not send or clobber w.rule/w.theirs.
    w.unread = "{";
    await actions.save(w,theirs);
    expect(calls).toHaveLength(0);
    expect(w.rule!.revision).toBe(1);
    expect(w.theirs).toBe(theirs);

    // 2) Rejected save -> w.rule stays rev 1 and w.theirs stays visible for retry.
    w.unread = undefined;
    const failedSave = actions.save(w,theirs);
    const first = await next("automationSave");
    expect(first.params.revision).toBe(5);
    first.refuse(new RequestError("offline","",undefined,{kind:"outside"}));
    await failedSave;
    expect(w.rule!.revision).toBe(1);
    expect(w.theirs).toBe(theirs);

    // 3) Succeeding save -> sends theirs.revision, updates w.rule, clears w.theirs.
    const okSave = actions.save(w,theirs);
    const second = await next("automationSave",1);
    expect(second.params.revision).toBe(5);
    second.answer(rule("a",{revision:6,name:"mine"}));
    await okSave;
    expect(w.rule!.revision).toBe(6);
    expect(w.theirs).toBeUndefined();
});

it("passes question.next() AbortSignal to start, remove, and renew confirm dialogs", async () => {
    const actions = setup(), w = onScreen = saved("a",{enabled:true,webhook:{url:"u",ready:true}});
    confirm.mockResolvedValue(false);
    await actions.start(w,w.rule!);
    await actions.remove(w,w.rule!);
    await actions.renew(w);
    expect(confirm).toHaveBeenCalledTimes(3);
    for (const [opts] of confirm.mock.calls as unknown as [{signal?: AbortSignal}][]) expect(opts.signal).toBeInstanceOf(AbortSignal);
    expect(calls).toHaveLength(0);
    confirm.mockResolvedValue(true);
});

it("syncs metadata on same-content enable and preserves OCC when another window changed content (P5C-4)", async () => {
    const actions = setup();
    // 1) Same content: replaces w.rule metadata (clears stopped & stale theirs, updates next & revision).
    const w1 = onScreen = saved("a",{enabled:false,revision:1,stopped:"오류",next:100});
    w1.theirs = rule("a",{revision:2,name:"옛 충돌"});
    const r1 = actions.enable(w1,w1.rule!,true);
    (await next("automationEnable")).answer(rule("a",{enabled:true,revision:2,next:200}));
    await r1;
    expect(w1.rule).toMatchObject({enabled:true,revision:2,next:200});
    expect(w1.rule!.stopped).toBeUndefined();
    expect(w1.theirs).toBeUndefined();
    expect(replaced).not.toHaveBeenCalled();

    // 2) Changed content + unsaved local edits: preserves old revision for OCC, sets w.theirs, updates enabled switch.
    calls = [];
    const w2 = onScreen = saved("a",{enabled:false,revision:1});
    w2.name = "내 이름";
    const r2 = actions.enable(w2,w2.rule!,true);
    (await next("automationEnable")).answer(rule("a",{enabled:true,revision:3,name:"다른 이름"}));
    await r2;
    expect(w2.rule).toMatchObject({enabled:true,revision:1});
    expect(w2.theirs).toMatchObject({revision:3,name:"다른 이름"});
    expect(replaced).not.toHaveBeenCalled();
    // Next save must still send old revision 1, not 3!
    const saving = actions.save(w2);
    const saveCall = await next("automationSave");
    expect(saveCall.params.revision).toBe(1);
    saveCall.refuse(new RequestError("changed",""));
    await saving;

    // 3) Changed content + clean local work: keeps old revision and invokes ports.replaced(rule.id, {work, rule}).
    calls = [];
    replaced.mockClear();
    const w3 = onScreen = saved("a",{enabled:false,revision:1});
    const r3 = actions.enable(w3,w3.rule!,true);
    const newer = rule("a",{enabled:true,revision:3,name:"다른 이름"});
    (await next("automationEnable")).answer(newer);
    await r3;
    expect(w3.rule).toMatchObject({enabled:true,revision:1});
    expect(replaced).toHaveBeenCalledWith("a",{work:w3,rule:newer});
});
