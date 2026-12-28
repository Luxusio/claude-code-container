// What a terminal answers has to reach the program, also through the console of Windows, which answers some questions itself.
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { nativeTerminalHost } from "../terminal/adapters/node-pty.js";
import { answerConsole } from "../terminal/adapters/windows-console.js";
import { reportAnswer } from "../terminal/domain/program-status.js";
import { gone, temporaryHome } from "./helpers/terminal-owner.js";

const opening = "\x1b[1t\x1b[c", kind = "\x1b[?1;2c";

it("answers only the question that the console asks before its program starts", () => {
    const after = (...chunks: string[]) => {
        const written: string[] = [], shown: string[] = [], read = answerConsole(text => written.push(text),chunk => shown.push(chunk));
        for (const chunk of chunks) read(chunk);
        return [written,shown.join("")];
    };
    expect(after(opening + "\x1b[?1004hC:\\>")).toEqual([[kind],"\x1b[?1004hC:\\>"]);
    expect(after("\x1b[1","t\x1b[c","C:\\>","\x1b[c")).toEqual([[kind],"C:\\>\x1b[c"]);
    for (const other of [["C:\\>",opening],["\x1b[2J\x1b[m"],["\x1b[1;1H","a"]]) expect(after(...other)).toEqual([[],other.join("")]);
});

function open(home: string, program: string) {
    const state = join(home,"state"), file = join(home,"program.cjs"), told = {output:"",ended:undefined as number | undefined};
    mkdirSync(state,{mode:0o700});
    writeFileSync(file,program);
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string,string] => e[1] !== undefined));
    const shell = nativeTerminalHost(() => undefined,state).open({mode:"pty",file:process.execPath,args:[file],cwd:home,env},{cols:400,rows:24},
        data => { told.output += data; },code => { told.ended = code ?? -1; });
    return {shell,told};
}
function home() {
    const folder = realpathSync.native(temporaryHome());
    onTestFinished(() => rmSync(folder,{recursive:true,force:true,maxRetries:20,retryDelay:200}));
    return folder;
}

// Claude Code and Codex ask both questions at once. They don't believe an answer to the first one that comes after the answer to the second one.
it("lets CCC answer whether it understands OSC 7501 before anyone says what kind of terminal it is",{timeout:60_000}, async () => {
    const {shell,told} = open(home(),`let got = "";
        process.stdin.setRawMode(true);
        process.stdin.on("data",data => { got += data; if (/\\x1b\\[\\?[\\d;]*c$/.test(got)) console.log("GOT<" + Buffer.from(got).toString("hex") + ">"); });
        process.stdout.write("\\x1b]7501;?\\x07\\x1b[c");`), started = Date.now();
    try {
        await vi.waitFor(() => { expect(told.output).toContain("7501;?"); },{timeout:20_000,interval:20});
        // The newer console of Windows waits three seconds if nobody answers it.
        if (process.platform === "win32") expect(Date.now() - started).toBeLessThan(2900);
        shell.write(reportAnswer + kind);
        await vi.waitFor(() => { expect(told.output).toContain("GOT<" + Buffer.from(reportAnswer + kind).toString("hex") + ">"); },{timeout:10_000});
        expect(told.output).not.toContain("\x1b[1t");
    } finally { await shell.kill(); }
});

it("tells the end of a program at once that left another one in its terminal",{timeout:60_000}, async () => {
    const {shell,told} = open(home(),`const left = require("node:child_process").spawn(process.execPath,["-e","setInterval(() => {},1000)"],{stdio:"inherit"});
        left.unref();
        console.log("LEFT<" + left.pid + ">");
        setTimeout(() => process.exit(3),500);`);
    try {
        await vi.waitFor(() => { expect(told.ended).toBe(3); },{timeout:20_000});
        const left = Number(/LEFT<(\d+)>/.exec(told.output)?.[1]);
        expect(left).toBeGreaterThan(0);
        expect(await gone(left,10_000)).toBe(true);
    } finally { await shell.kill(); }
});
