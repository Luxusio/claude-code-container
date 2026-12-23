import { expect, it } from "vitest";
import { ProgramStatus, readReport } from "../terminal/domain/program-status.js";

const osc = (body: string, end = "\x1b\\") => "\x1b]7501;" + body + end;
const after = (...output: string[]) => {
    const status = new ProgramStatus();
    for (const part of output) status.read(part);
    return status.state;
};

it("reads what a program says, however its output is cut", () => {
    const text = "one\x1b[31mtwo" + osc("state=working:progress=40") + "three" + osc("state=blocked:kind=permission","\x07") + "four";
    expect(after(text)).toBe("blocked");
    for (let i = 1; i < text.length; i++) expect(after(text.slice(0,i),text.slice(i)),"cut at " + i).toBe("blocked");
    expect(after(...text)).toBe("blocked");
    expect(after("plain","\x1b]0;title\x07")).toBeUndefined();
});

it("ignores a report as a whole if it does not follow the rules", () => {
    for (const body of ["","progress=4","state=sleeping","state=working:id=a//b","state=working:id=" + "x".repeat(33),"state=working:id=" + Array(9).fill("a").join("/")])
        expect(readReport(body),body).toBeUndefined();
    // Unknown keys and pairs that cannot be read leave the rest.
    expect(readReport("state=idle:state=done:color=red:nonsense:id=build/test")).toEqual({id:"build/test",state:"done"});
    expect(after(osc("state=working:msg=" + "A".repeat(4096)))).toBeUndefined();
    expect(after(osc("state=done"),osc("state=nonsense"))).toBe("done");
});

it("shows the part that needs the user most, and clears a part with everything below", () => {
    const parts = [osc("state=working"),osc("state=blocked:id=build/test"),osc("state=error:id=lint")];
    expect(after(...parts)).toBe("blocked");
    expect(after(...parts,osc("state=clear:id=build"))).toBe("error");
    expect(after(...parts,osc("state=clear"))).toBeUndefined();
    expect(after(...parts,"\x1bc")).toBeUndefined();
});

it("keeps only a result once the prompt is back, and that until it was seen", () => {
    const prompt = "\x1b]133;A\x07";
    expect(after(osc("state=working"),osc("state=blocked:id=a"),prompt)).toBeUndefined();
    const status = new ProgramStatus();
    status.read(osc("state=done") + prompt);
    expect(status.state).toBe("done");
    status.seen();
    expect(status.state).toBeUndefined();
});

it("keeps a limited number of parts and forgets what was not heard of for longest", () => {
    const status = new ProgramStatus();
    status.read(osc("state=blocked:id=first"));
    for (let i = 0; i < 256; i++) status.read(osc("state=idle:id=n" + i));
    expect(status.state).toBe("idle");
});

it("says when it is asked, and only then", () => {
    const status = new ProgramStatus();
    expect(status.read("ls\r\n\x1b[0m").asked).toBe(false);
    expect(status.read(osc("?")).asked).toBe(true);
    expect(status.state).toBeUndefined();
});
