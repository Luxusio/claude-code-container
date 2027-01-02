import { describe, expect, it, vi } from "vitest";
import { terminalSessions } from "../terminal/application/sessions.js";
import type { TerminalHost } from "../terminal/ports/host.js";
import { byWord, createInput, type Input } from "../../web/terminal/input.js";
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
    input.push("two\r");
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
    expect(() => sessions.input("p",id,"tab","two\r",doubt.lease,doubt.sequence)).toThrow(expect.objectContaining({code:"stale-lease"}));
    lose = false;
    vi.spyOn(performance,"now").mockReturnValueOnce(performance.now() + 1000); // the user has looked at the screen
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
    expect(problems()).toEqual(["unknown","offline","undelivered"]);
    const quiet = await doubted();
    expect(quiet.input.settle(quiet.doubt,{lease:2,arrived:true})).toBe(true);
    expect(quiet.problems()).toEqual(["unknown"]);
});
it("takes nothing behind a gap until the user has seen it, takes the line back or asks for the input", async () => {
    const now = vi.spyOn(performance,"now"), sent: string[] = [], problem = vi.fn();
    let time = 5000, offline = false, uncertain = false, lease = 0;
    now.mockImplementation(() => time);
    try {
        const input = createInput({problem,ask() {},settle:async ms => { time += ms ?? 0; },image:async () => "",async send(data) {
            if (offline) throw Object.assign(new Error(),{code:"offline"});
            if (uncertain) throw Object.assign(new Error(),{uncertain:true});
            sent.push(data);
            return {};
        }});
        const type = async (text: string) => { for (const key of text) { time += 90; input.push(key); await new Promise(done => setTimeout(done,0)); } };
        const written = () => sent.splice(0).join("");
        const gap = async () => { await type("rm "); offline = true; await type("old &"); offline = false; expect(written()).toBe("rm "); };
        input.claimed(++lease);
        await gap(); input.claimed(++lease,false);
        await type("& rm new\rls\r");
        expect(written()).toBe("");
        expect(problem).toHaveBeenLastCalledWith("undelivered");
        time += 1000; await type("ls\r");
        expect(written()).toBe("ls\r");
        // The answer that it did not arrive comes long after the last key.
        await type("rm -rf "); uncertain = true; await type("tmp/"); uncertain = false;
        const doubt = input.doubt()!; time += 1500;
        input.settle(doubt,{lease:++lease,arrived:false}); expect(problem).toHaveBeenLastCalledWith("undelivered");
        time += 100; await type("src\r");
        expect(written()).toBe("rm -rf ");
        time += 1000; await type("ls\r");
        expect(written()).toBe("ls\r");
        await gap(); input.claimed(++lease,false);
        await type("x\x03ls\r");
        expect(written()).toBe("\x03ls\r");
        await gap(); input.claimed(++lease);
        await type("ls\r");
        expect(written()).toBe("ls\r");
    } finally { now.mockRestore(); }
});
it("does not send the words for a picture that could not be stored", async () => {
    const sent: string[] = [], problem = vi.fn();
    const input = createInput({problem,ask() {},settle:async () => {},image:async () => { throw new Error("full"); },async send(data) { sent.push(data); return {}; }});
    input.claimed(1);
    input.push(new Blob(["x"])); await vi.waitFor(() => { expect(problem).toHaveBeenCalledWith("image",expect.anything(),false); });
    input.push("look at this"); input.push("\r"); await new Promise(done => setTimeout(done,20));
    expect(sent).toEqual([]);
    expect(problem).toHaveBeenLastCalledWith("undelivered");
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

it("sends nothing that was typed behind a picture that cannot be sent, and says so", async () => {
    for (const [image,said] of [[new Blob(["x"]),["image",expect.any(Error),true]],[Promise.resolve(undefined),["undelivered"]]] as const) {
        const problem = vi.fn(), sent: string[] = [];
        const input = createInput({problem,ask() {},settle:async () => {},image:async () => { throw new Error("full"); },async send(data) { sent.push(data); return {}; }});
        input.claimed(1);
        input.push("rm -r "); input.push(image); input.push("\r"); input.report("\x1b[O");
        await vi.waitFor(() => expect(input.busy()).toBe(false));
        expect(sent).toEqual(["rm -r ","\x1b[O"]);
        expect(problem.mock.calls).toEqual([said]);
    }
});
it("keeps the place of a picture that the browser is still asked for", async () => {
    const problem = vi.fn(), sent: string[] = [];
    let give!: (images: Blob[]) => void;
    const input = createInput({problem,ask() {},settle:async () => {},image:async () => "/a.png ",async send(data) { sent.push(data); return {}; }});
    input.claimed(1);
    input.push("cat "); input.push(new Promise<Blob[]>(done => { give = done; })); input.push("\r");
    await new Promise(done => setTimeout(done));
    expect(sent).toEqual(["cat "]);
    give([new Blob(["x"])]);
    await vi.waitFor(() => expect(sent).toEqual(["cat ","/a.png ","\r"]));
    expect(problem).not.toHaveBeenCalled();
});

const far = (n: number) => "\x1b[M@" + String.fromCharCode(0xa0 + n) + "!";
it("sends the reports of a mouse together that wait for the same answer, as bytes and apart from text", async () => {
    const sent: [string,boolean?][] = [], answers: (() => void)[] = [];
    const input = createInput({problem:vi.fn(),ask() {},settle:async () => {},image:async () => "",
        send:(data,_lease,_sequence,bytes) => { sent.push(bytes ? [data,true] : [data]); return new Promise(done => { answers.push(() => done({})); }); }});
    input.claimed(1);
    input.report(far(0),true);
    for (let i = 1; i <= 50; i++) input.report(far(i % 60),true);
    input.push("한");
    while (input.busy()) { answers.shift()?.(); await Promise.resolve(); }
    expect(sent).toEqual([[far(0),true],[Array.from({length:50},(_,i) => far(i + 1)).join(""),true],["한"]]);
});
it("loses only the report of the mouse that an owner of an earlier version refuses, and asks it once", async () => {
    const problem = vi.fn(), ask = vi.fn(), written: string[] = [];
    let seen = 0, asked = 0, answer = () => {};
    const input = createInput({problem,ask,settle:async () => {},image:async () => "",async send(data,_lease,sequence,bytes) {
        await new Promise<void>(done => { answer = done; });
        if (bytes) { asked++; throw Object.assign(new Error(),{code:"bad-request"}); }
        if (sequence !== seen + 1) throw Object.assign(new Error(),{code:"input-order"});
        seen = sequence; written.push(data);
        return {};
    }});
    const all = async () => { while (input.busy()) { answer(); await Promise.resolve(); } };
    input.claimed(1);
    input.push("a"); input.push(far(1),true); input.push("b"); input.report(far(2),true); input.push("c");
    await all();
    input.push(far(3),true); input.push("d");
    await all();
    expect([written.join(""),asked,problem.mock.calls,ask.mock.calls]).toEqual(["abcd",1,[],[]]);
});
it("counts anew after a claim that came while a report was being refused", async () => {
    const sequences: number[] = [];
    let refuse = () => {};
    const input = createInput({problem:vi.fn(),ask() {},settle:async () => {},image:async () => "",send(_data,_lease,sequence,bytes) {
        if (!bytes) { sequences.push(sequence); return Promise.resolve({}); }
        return new Promise((_done,no) => { refuse = () => no(Object.assign(new Error(),{code:"bad-request"})); });
    }});
    input.claimed(1);
    input.push(far(1),true); input.push("a");
    input.claimed(2);
    refuse();
    await vi.waitFor(() => expect(sequences).toEqual([1]));
});

it("goes by words with Option and an arrow, as the terminal of macOS does, and leaves every other key alone", () => {
    expect(["\x1b[1;3D","\x1b[1;3C","\x1b[1;5D","\x1b[D","\x1b[1;3A","a"].map(byWord)).toEqual(["\x1bb","\x1bf","\x1b[1;5D","\x1b[D","\x1b[1;3A","a"]);
});
