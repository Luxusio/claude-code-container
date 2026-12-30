import { describe, expect, it, vi } from "vitest";
import { terminalSessions } from "../terminal/application/sessions.js";
import type { TerminalHost } from "../terminal/ports/host.js";
import { automaticAnswer, createInput, type Input } from "../../web/terminal/input.js";
import { explore, type Bounds, type Rules } from "./models/terminal-input.js";

const twoTabs: Bounds = {tabs:2,texts:1,faults:1,claims:1}, twoFaults: Bounds = {tabs:1,texts:3,faults:2,claims:0};
const claiming: Bounds = {tabs:1,texts:2,faults:1,claims:2,nobody:true};
const rulesOf = (rules: Rules, ...bounds: Bounds[]) => bounds.flatMap(b => explore(b,rules).violations).map(v => [v.rule,...v.steps].join("\n  "));

describe("every order of typed input, lost answers, replaced servers and claims", () => {
    it("keeps every promise while the terminal keeps the order of requests and a claim is answered before the next key", () => {
        expect(rulesOf({late:false},twoTabs,twoFaults)).toEqual([]);
    });
    it("keeps every promise if a tab types before its claim was answered", () => {
        expect(rulesOf({late:false},claiming)).toEqual([]);
    });
    it("keeps every promise if a request of an ended server arrives late", () => {
        expect(rulesOf({late:true},twoTabs,twoFaults,claiming)).toEqual([]);
    });
    it("keeps every promise with a terminal owner of an earlier version, which cannot tell what arrived", () => {
        expect(rulesOf({late:true,older:true},twoTabs,twoFaults,claiming)).toEqual([]);
    });
    it.each([
        // Behind a fence the claim alone keeps the order. An owner without one still needs the count.
        ["no-sequence",{late:true,older:true},twoFaults,"The texts of a tab are written in the order in which they were typed."],
        ["no-fence",{late:true},twoFaults,"A text that was called undelivered is not written."],
        ["no-lease",{late:false},twoTabs,"Only the tab with the current claim writes."],
        ["sent-again",{late:false},twoFaults,"A text is written at most once."],
        ["lost-is-undelivered",{late:false},twoFaults,"A text that was called undelivered is not written."],
        ["claim-counted-again",{late:false},claiming,"Nothing counts as a repetition before an answer was lost."],
    ] as const)("finds the mistake %s",(broken,rules,bounds,rule) => {
        expect(rulesOf({...rules,broken},bounds).some(found => found.startsWith(rule))).toBe(true);
    });
});

/** The real modules, without the model, in the order that it found. */
it("tells that a text was not written, also after a claim that a read reported first", async () => {
    const written: string[] = [];
    const host = {id:() => "s",now:() => 0,changed() {},requests:{has:() => false,add() {}},
        timeout:(done: () => void) => { queueMicrotask(done); return () => {}; },survivor:() => "gone",reclaim:async () => true,
        open:() => ({pid:1,write:(data: string) => { written.push(data); },resize() {},kill:async () => true})} as unknown as TerminalHost;
    const sessions = terminalSessions(host);
    const {id} = sessions.start({project:"p",client:"other",size:{cols:80,rows:24},label:"Shell",command:{mode:"pty",file:"sh",args:[],cwd:"/",env:{}},
        refs:{checkouts:[],cwdRef:"",environment:"local",profile:"default",runtime:"shell"}});
    const settled = () => new Promise(done => setTimeout(done,0));
    const problem = vi.fn();
    let release = () => {}, lose = false;
    const input = createInput({problem,ask() {},settle:async () => {},image:async () => "",async send(data,lease,sequence) {
        if (lose) throw Object.assign(new Error(),{code:"unconfirmed"}); // the server ended before it passed this on
        const answer = sessions.input("p",id,"tab",data,lease,sequence);
        await new Promise<void>(done => { release = done; });
        return answer;
    }});
    const read = async () => {
        const mark = input.mark(), output = await sessions.read("p",id,0,"tab",0);
        return () => input.accept(mark,output.lease!,output.sequence!);
    };

    const {lease} = sessions.claim("p",id,"tab"); // its answer is still on the way
    (await read())(); // the read that the claim woke is faster
    input.push("one");
    input.push("two");
    input.claimed(lease);
    lose = true;
    release();
    await settled();
    expect(problem.mock.calls.map(([kind]) => kind)).toEqual(["unknown"]);
    (await read())(); // says nothing about the doubt: the request may still be on its way
    expect(input.lease()).toBeUndefined();
    const doubt = input.doubt()!;
    input.settle(doubt,sessions.fence("p",id,"tab",doubt.lease,doubt.sequence));
    expect(problem.mock.calls.map(([kind]) => kind)).toEqual(["unknown","undelivered"]);
    // Now it arrives after all.
    expect(() => sessions.input("p",id,"tab","two",doubt.lease,doubt.sequence)).toThrow(expect.objectContaining({code:"stale-lease"}));
    lose = false;
    input.push("three");
    await settled();
    expect(written).toEqual(["one","three"]);
});

/** An input whose last request has no answer. */
async function doubted() {
    const problem = vi.fn(), ask = vi.fn();
    const send = async () => { throw Object.assign(new Error(),{code:"unconfirmed"}); };
    const input = createInput({problem,ask,send,settle:async () => {},image:async () => ""});
    input.claimed(1);
    input.push("a");
    await vi.waitFor(() => expect(ask).toHaveBeenCalled());
    return {input,doubt:input.doubt()!,problems:() => problem.mock.calls.map(([kind]) => kind)};
}
it("does not call everything arrived if a text was dropped while the last one was checked", async () => {
    const {input,doubt,problems} = await doubted();
    input.push("b");
    expect(input.settle(doubt,{lease:2,arrived:true})).toBe(false);
    expect(problems()).toEqual(["unknown","unknown","undelivered"]);
    const quiet = await doubted();
    expect(quiet.input.settle(quiet.doubt,{lease:2,arrived:true})).toBe(true);
    expect(quiet.problems()).toEqual(["unknown"]);
});
it("reports offline when not ready without doubt, and unknown when typing during automatic-report doubt (P5B-2)", async () => {
    const offlineProblems = vi.fn(), offlineAsk = vi.fn();
    const offlineInput = createInput({problem:offlineProblems,ask:offlineAsk,send:async () => { throw Object.assign(new Error(),{code:"offline"}); },settle:async () => {},image:async () => ""});
    offlineInput.claimed(1);
    offlineInput.push("a");
    await vi.waitFor(() => expect(offlineAsk).toHaveBeenCalled());
    offlineInput.push("b");
    expect(offlineProblems.mock.calls.map(([kind]) => kind)).toEqual(["offline","offline"]);

    const autoProblems = vi.fn(), autoAsk = vi.fn();
    const autoInput = createInput({problem:autoProblems,ask:autoAsk,send:async () => { throw Object.assign(new Error(),{code:"unconfirmed"}); },settle:async () => {},image:async () => ""});
    autoInput.claimed(1);
    autoInput.report("\x1b[O");
    await vi.waitFor(() => expect(autoAsk).toHaveBeenCalled());
    expect(autoProblems).not.toHaveBeenCalled();
    autoInput.push("x");
    expect(autoInput.doubt()?.dropped).toBe(true);
    expect(autoProblems.mock.calls.map(([kind]) => kind)).toEqual(["unknown"]);
    expect(autoInput.settle(autoInput.doubt()!,{lease:2,arrived:true})).toBe(false);
    expect(autoProblems.mock.calls.map(([kind]) => kind)).toEqual(["unknown","undelivered"]);
});
it("says that nobody can tell what became of the last text if the terminal ends before it answered", async () => {
    const {input,problems} = await doubted();
    input.revoke(input.mark());
    expect(input.doubt()).toBeUndefined();
    expect(problems()).toEqual(["unknown","undecided"]);
});
it("does not take what the terminal sends by itself for a dropped text of the user", async () => {
    const {input,doubt,problems} = await doubted();
    input.report("\x1b[O");
    expect(input.settle(doubt,{lease:2,arrived:true})).toBe(true);
    expect(problems()).toEqual(["unknown"]);
});
it("reports a failed request only for text of the user, also for text that waited behind it", async () => {
    const run = async (waiting: (input: Input) => void) => {
        const problem = vi.fn(), ask = vi.fn();
        let fail: (error: Error) => void = () => {};
        const input = createInput({problem,ask,send:() => new Promise((_,reject) => { fail = reject; }),settle:async () => {},image:async () => ""});
        input.claimed(1);
        waiting(input);
        fail(Object.assign(new Error(),{code:"unconfirmed"}));
        await vi.waitFor(() => expect(ask).toHaveBeenCalled());
        const revoked = input.doubt()!;
        const result = input.settle(revoked,{lease:2,arrived:revoked.typed});
        return [result,problem.mock.calls.map(([kind]) => kind)];
    };
    // A report waits behind a key that arrived.
    expect(await run(input => { input.push("a"); input.report("\x1b[O"); })).toEqual([true,["unknown"]]);
    // Only a report is lost.
    expect(await run(input => input.report("\x1b[O"))).toEqual([true,[]]);
    // A key waits behind a lost report.
    expect(await run(input => { input.report("\x1b[O"); input.push("a"); })).toEqual([false,["unknown","undelivered"]]);
});
it("names what is known about each text if the terminal ends during the check", async () => {
    const {input,problems} = await doubted();
    input.report("\x1b[O");
    input.revoke(input.mark());
    expect(problems()).toEqual(["unknown","undecided"]);
    const waiting = createInput({problem:() => { throw new Error("nothing of the user is lost"); },ask() {},send:async () => ({}),
        settle:async () => {},image:async () => ""});
    waiting.report("\x1b[I"); // the input right is not known yet
    waiting.revoke(waiting.mark());
});

it("sends a pasted file of 200 KB whole and in order, and refuses only what is far larger", async () => {
    const problem = vi.fn(), sent: string[] = [], text = Array.from({length:13000},(_,i) => i + " 가 😀 const").join("\r");
    const input = createInput({problem,ask() {},settle:async () => {},image:async () => "",async send(data) { sent.push(data); return {}; }});
    input.claimed(1);
    input.push(text);
    await vi.waitFor(() => expect(input.busy()).toBe(false));
    expect(text.length).toBeGreaterThan(200_000);
    expect(sent.join("") === text).toBe(true);
    expect(sent.every(part => part.length <= 16384 && !/^[\uDC00-\uDFFF]/.test(part))).toBe(true);
    expect(problem).not.toHaveBeenCalled();
    input.push("a".repeat(3_000_000));
    expect(problem).toHaveBeenCalledWith("too-large");
});

it("recognizes Kitty keyboard query and DCS automatic answers without matching user keys", () => {
    for (const answer of ["\x1b[?0u","\x1b[?5u","\x1bP>|xterm.js(5.5.0)\x1b\\","\x1bP!|00000000\x1b\\","\x1bP1+r544e=787465726d\x1b\\","\x1bP0+r\x1b\\"]) {
        expect(automaticAnswer(answer),answer).toBe(true);
    }
    for (const key of ["\x1b[97u","\x1b[13;2u","\x1b[1;2R","a"]) {
        expect(automaticAnswer(key),key).toBe(false);
    }
});

it("cancels in-flight image delivery cleanly on dispose without sending or reporting problems", async () => {
    const send = vi.fn(async () => ({})), problem = vi.fn();
    let resolveImg!: (path: string) => void, rejectImg!: (error: Error) => void;
    const input1 = createInput({send,problem,ask() {},settle:async () => {},image:() => new Promise<string>(ok => { resolveImg = ok; })});
    input1.claimed(1);
    input1.push(new Blob(["x"],{type:"image/png"}));
    input1.dispose();
    resolveImg("/img/1.png ");
    await new Promise(done => setTimeout(done,10));
    expect(send).not.toHaveBeenCalled();
    expect(problem).not.toHaveBeenCalled();

    const input2 = createInput({send,problem,ask() {},settle:async () => {},image:() => new Promise<string>((_,fail) => { rejectImg = fail; })});
    input2.claimed(1);
    input2.push(new Blob(["x"],{type:"image/png"}));
    input2.dispose();
    rejectImg(new Error("upload failed"));
    await new Promise(done => setTimeout(done,10));
    expect(send).not.toHaveBeenCalled();
    expect(problem).not.toHaveBeenCalled();
});

it("emits 'undelivered' instead of 'offline' on follow-up push after non-offline delivery failure, duplicate, or unsettle (Pass 7 terminal #3)", async () => {
    // 1) Non-offline error (stale-lease) -> follow-up push emits "undelivered", NOT "offline":
    const problems1: string[] = [];
    const input1 = createInput({
        send:async () => { throw Object.assign(new Error("stale"),{code:"stale-lease"}); },
        problem:kind => { problems1.push(kind); },
        ask() {},settle:async () => {},image:async () => "",
    });
    input1.claimed(1);
    input1.push("a");
    await vi.waitFor(() => expect(problems1).toEqual(["undelivered"]));
    input1.push("b");
    expect(problems1).toEqual(["undelivered","undelivered"]);
    input1.dispose();

    // 2) Duplicate answer -> follow-up push emits "undelivered":
    const problems2: string[] = [];
    const input2 = createInput({
        send:async () => ({duplicate:true}),
        problem:kind => { problems2.push(kind); },
        ask() {},settle:async () => {},image:async () => "",
    });
    input2.claimed(1);
    input2.push("a");
    await vi.waitFor(() => expect(problems2).toEqual(["undelivered"]));
    input2.push("b");
    expect(problems2).toEqual(["undelivered","undelivered"]);
    input2.dispose();

    // 3) Actual offline error -> follow-up push STILL emits "offline", and revoke() resets offline flag to "undelivered":
    const problems3: string[] = [];
    const input3 = createInput({
        send:async () => { throw Object.assign(new Error("off"),{code:"offline"}); },
        problem:kind => { problems3.push(kind); },
        ask() {},settle:async () => {},image:async () => "",
    });
    input3.claimed(1);
    input3.push("a");
    await vi.waitFor(() => expect(problems3).toEqual(["offline"]));
    input3.push("b");
    expect(problems3).toEqual(["offline","offline"]);
    input3.revoke(input3.mark());
    input3.push("c");
    expect(problems3).toEqual(["offline","offline","undelivered"]);
    input3.dispose();
});

it("deliver() ignores stale failures/duplicates after claimed()/revoke() and push() returns acceptance boolean (Pass 8 terminal #1 & #2)", async () => {
    // 1) push() returns false when !ready or too-large, true when accepted:
    const pPush: string[] = [];
    const inPush = createInput({
        send:async () => ({}),
        problem:k => { pPush.push(k); },
        ask() {},settle:async () => {},image:async () => "",
    });
    inPush.claimed(1);
    expect(inPush.push("hello")).toBe(true);
    expect(inPush.push("x".repeat(3_000_000))).toBe(false);
    expect(pPush).toEqual(["too-large"]);
    inPush.revoke(inPush.mark());
    expect(inPush.push("blocked")).toBe(false);
    expect(pPush).toEqual(["too-large","undelivered"]);
    inPush.dispose();

    // 2) Stale send on lease 1 fails after claimed(2) + queued new input -> preserves lease 2 and delivers new input!
    let rejectLease1!: (e: Error) => void;
    const sent2: [string,number,number][] = [];
    const probs2: string[] = [];
    const ask2 = vi.fn();
    const in2 = createInput({
        send:async (data,lease,seq) => {
            sent2.push([data,lease,seq]);
            if (lease === 1) return new Promise((_,rej) => { rejectLease1 = rej; });
            return {};
        },
        problem:k => { probs2.push(k); },
        ask:ask2,settle:async () => {},image:async () => "",
    });
    in2.claimed(1);
    expect(in2.push("old")).toBe(true);
    await vi.waitFor(() => expect(sent2).toEqual([["old",1,1]]));
    in2.claimed(2);
    expect(in2.push("fresh")).toBe(true);
    rejectLease1(Object.assign(new Error("stale"),{code:"stale-lease"}));
    await vi.waitFor(() => expect(sent2).toEqual([["old",1,1],["fresh",2,1]]));
    expect(in2.lease()).toBe(2);
    expect(in2.doubt()).toBeUndefined();
    expect(probs2).toEqual(["undelivered"]);
    expect(ask2).not.toHaveBeenCalled();
    in2.dispose();

    // 3) Stale unconfirmed send after revoke() (session exited/drained) reports "undecided", never sets stuck doubt/"unknown" or calls ask():
    let rejectUncertain!: (e: Error) => void;
    const probs3: string[] = [];
    const ask3 = vi.fn();
    const in3 = createInput({
        send:() => new Promise((_,rej) => { rejectUncertain = rej; }),
        problem:k => { probs3.push(k); },
        ask:ask3,settle:async () => {},image:async () => "",
    });
    in3.claimed(1);
    expect(in3.push("last")).toBe(true);
    await vi.waitFor(() => expect(rejectUncertain).toBeTypeOf("function"));
    in3.revoke(in3.mark());
    rejectUncertain(Object.assign(new Error("lost"),{code:"unconfirmed"}));
    await new Promise(r => setTimeout(r,15));
    expect(in3.doubt()).toBeUndefined();
    expect(probs3).toEqual(["undecided"]);
    expect(ask3).not.toHaveBeenCalled();
    in3.dispose();

    // 4) Stale send on lease 1 resolves with {duplicate: true} after claimed(2) + queued "fresh" -> preserves lease 2 and delivers "fresh"!
    let resolveDup!: (v: {duplicate?: boolean}) => void;
    const sent4: [string,number,number][] = [];
    const probs4: string[] = [];
    const ask4 = vi.fn();
    const in4 = createInput({
        send:async (data,lease,seq) => {
            sent4.push([data,lease,seq]);
            if (lease === 1) return new Promise<{duplicate?: boolean}>(ok => { resolveDup = ok; });
            return {};
        },
        problem:k => { probs4.push(k); },
        ask:ask4,settle:async () => {},image:async () => "",
    });
    in4.claimed(1);
    expect(in4.push("old")).toBe(true);
    await vi.waitFor(() => expect(sent4).toEqual([["old",1,1]]));
    in4.claimed(2);
    expect(in4.push("fresh")).toBe(true);
    resolveDup({duplicate:true});
    await vi.waitFor(() => expect(sent4).toEqual([["old",1,1],["fresh",2,1]]));
    expect(in4.lease()).toBe(2);
    expect(in4.doubt()).toBeUndefined();
    expect(probs4).toEqual(["undelivered"]);
    expect(ask4).not.toHaveBeenCalled();
    in4.dispose();
});
