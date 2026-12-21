import { expect, it, vi } from "vitest";
import { treeRows, type TreeSession } from "../../web/app/tree.js";
import { parse } from "../../web/app/store.js";
import { decode, encode } from "../../web/files/text.js";
import { createInput, droppedPath, pastedText, type InputPorts } from "../../web/terminal/input.js";

const s = (id: string, parent?: string, extra: Partial<TreeSession> = {}): TreeSession => ({id,parent,state:"running",source:"ccc",...extra});
const shape = (rows: {id: string; depth: number}[]) => rows.map(r => r.depth + r.id);

it("nests sessions below their creator at any depth, each once, and keeps the place of ended ones", () => {
    expect(shape(treeRows([s("c","b"),s("a"),s("b","a"),s("d","c"),s("e")]).active)).toEqual(["0a","1b","2c","3d","0e"]);
    // The creator was removed. Its children stay together.
    const gone = treeRows([s("x","gone"),s("y","gone"),s("z")]).active;
    expect(shape(gone)).toEqual(["0gone","1x","1y","0z"]);
    expect(gone[0].session).toBeUndefined();
    // An archived creator stays visible while something it created still works.
    const mixed = treeRows([s("a",undefined,{completed:true}),s("b","a"),s("c","a",{completed:true}),s("d",undefined,{source:"external",state:"exited"})]);
    expect(shape(mixed.active)).toEqual(["0a","1b"]);
    expect(shape(mixed.archived)).toEqual(["0c","0d"]);
    // A damaged relation hides nothing and does not loop.
    expect(treeRows([s("a","b"),s("b","a"),s("c","c")]).active.map(r => r.id).sort()).toEqual(["a","b","c"]);
    expect(treeRows([s("a"),s("a")]).active).toHaveLength(1);
});

function terminal(send: InputPorts["send"], image: InputPorts["image"] = async () => "") {
    const problem = vi.fn(), ask = vi.fn();
    return {problem,ask,input:createInput({send,image,settle:async () => undefined,problem,ask})};
}
const idle = () => new Promise(done => setTimeout(done,5));

it("sends input once, in order, across slow images and large pastes", async () => {
    const sent: [string,number,number][] = [];
    const release: (() => void)[] = [];
    const {input} = terminal(async (data,lease,sequence) => { sent.push([data,lease,sequence]); return {}; },
        blob => new Promise(done => release.push(() => done("<" + blob.type + ">"))));
    input.push("early"); // typed before the server has named the input right
    await idle();
    expect(sent).toEqual([]);
    input.accept(input.mark(),7,3);
    input.push(new Blob([],{type:"image/one"}));
    input.push(new Blob([],{type:"image/two"}));
    input.push("after");
    await idle();
    expect(sent).toEqual([["early",7,4]]);
    release[0](); await idle(); release[1](); await idle();
    expect(sent.map(([d]) => d)).toEqual(["early","<image/one>","<image/two>","after"]);
    const long = "가".repeat(4095) + "😀" + "나".repeat(5000);
    input.push(long);
    await vi.waitFor(() => expect(sent.slice(4).map(([d]) => d).join("")).toBe(long));
    expect(sent.slice(4).every(([d]) => d.length <= 4096 && !/^[\uDC00-\uDFFF]/.test(d))).toBe(true);
    expect(sent.map(([,,n]) => n)).toEqual(sent.map((_,i) => 4 + i));
});

it("never repeats input whose answer was lost, and finds out whether it arrived", async () => {
    const lost = Object.assign(new Error(),{code:"unconfirmed"});
    const send = vi.fn<InputPorts["send"]>(async () => ({}));
    const {input,problem,ask} = terminal(send);
    input.accept(0,1,0);
    send.mockRejectedValueOnce(lost);
    const old = input.mark();
    input.push("rm x\r");
    await idle();
    expect(ask).toHaveBeenCalledOnce();
    expect(problem).toHaveBeenLastCalledWith("unknown");
    input.push("typed meanwhile"); // refused, not queued for later
    expect(problem).toHaveBeenLastCalledWith("offline");
    input.accept(old,1,0); // answer of a read that began before the failure
    expect(input.lease()).toBeUndefined();
    problem.mockClear();
    input.accept(input.mark(),1,1); // it did arrive
    expect(problem).not.toHaveBeenCalled();
    input.push("a");
    await idle();
    expect(send).toHaveBeenLastCalledWith("a",1,2);

    send.mockRejectedValueOnce(lost);
    input.push("b");
    await idle();
    input.accept(input.mark(),1,2); // it did not
    expect(problem).toHaveBeenLastCalledWith("undelivered");
    // The lost request arrives late after all and takes the next number.
    send.mockResolvedValueOnce({duplicate:true});
    input.push("c");
    await idle();
    expect(problem).toHaveBeenLastCalledWith("undelivered");
    expect(send.mock.calls.map(([d]) => d)).toEqual(["rm x\r","a","b","c"]);
});

it("drops input when another window takes over, and starts anew after a claim", async () => {
    const send = vi.fn<InputPorts["send"]>(async () => ({}));
    const {input,problem} = terminal(send);
    input.accept(0,1,0);
    const before = input.mark();
    input.revoke(before);
    input.push("x");
    await idle();
    expect(send).not.toHaveBeenCalled();
    expect(problem).toHaveBeenCalledWith("offline");
    input.claimed(2);
    input.revoke(before); // late answer from before the claim
    input.push("y");
    await idle();
    expect(send).toHaveBeenCalledExactlyOnceWith("y",2,1);
});

it("inserts a path like a dropped file, without a line end", () => {
    expect(droppedPath("/a b/$(x)'한.png",false)).toBe("/a\\ b/\\$\\(x\\)\\'한.png ");
    expect(droppedPath("/a.png",true)).toBe("\x1b[200~/a.png \x1b[201~");
});

it("pastes text that cannot leave the paste or press keys", () => {
    expect(pastedText("title\x1b[201~\ntouch x\r\n\t한글\x9b201~\x03\x7f끝")).toBe("title[201~\ntouch x\r\n\t한글201~끝");
});

it("opens the Inbox for a damaged address", () => {
    for (const hash of ["#p/%","#v/%E0%A4","","#p","#x/y"]) expect(parse(hash)).toEqual({page:"inbox"});
    expect(parse("#p/a/b")).toEqual({project:"a",session:"b"});
    expect(parse("#v/test.kit%2Fboard")).toEqual({page:"test.kit/board"});
});

it("writes back every line end as it was read", () => {
    for (const [content,shown,mixed] of [["a\nb\n","a\nb\n",false],["\uFEFFa\r\nb\r\n","a\nb\n",false],["a\nb\r\nc\n","a\nb\r\nc\n",true],["a\rb\n","a\rb\n",true],["a\r\r\nb\r\n","a\r\r\nb\r\n",true],["a\rb","a\rb",true],["",  "",false]] as const) {
        const file = decode(content);
        expect([file.text,file.mixed]).toEqual([shown,mixed]);
        expect(encode(file,file.text)).toBe(content);
    }
    expect(encode(decode("a\r\nb\r\n"),"a\nX\nb\n")).toBe("a\r\nX\r\nb\r\n");
    expect(encode(decode("a\nb\r\nc\n"),"a\nb\r\ncX\n")).toBe("a\nb\r\ncX\n");
});
