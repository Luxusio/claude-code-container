// Throwaway: the same things in the console of node-pty and in the one of Windows. Run it twice, the second time without the files of the newer one.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeTerminalHost } from "../../dist/terminal/adapters/node-pty.js";
import { hasOwnConsole } from "../../dist/terminal/adapters/windows-console.js";

const home = realpathSync.native(mkdtempSync(join(tmpdir(),"cmp-"))), state = join(home,"state"); mkdirSync(state);
const host = nativeTerminalHost(() => undefined,state), env = Object.fromEntries(Object.entries(process.env)), delay = ms => new Promise(d => setTimeout(d,ms));
console.log("OWN CONSOLE " + hasOwnConsole() + ", build " + host.console + ", kept: " + readdirSync(state,{recursive:true}).join(" "));
const until = async (what, check, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(10)) if (await check()) return true; console.log("  !! never: " + what); return false; };
function open(file, args, size = {cols:100,rows:30}) {
    const told = {out:"",at:undefined,code:undefined}, screen = host.screen(size,false), from = Date.now();
    const shell = host.open({mode:"pty",file,args,cwd:home,env},size,d => { told.out += d; told.first ??= Date.now() - from; screen.write(d); },code => { told.code = code; told.at = Date.now(); });
    return {shell,told,screen,resize(cols,rows) { screen.resize({cols,rows}); shell.resize(cols,rows); },
        text:async () => (await screen.picture()).output.replace(/\x1b\[\d*C/g,m => " ".repeat(parseInt(m.slice(2)) || 1)).replace(/\x1b[[\]][?\d;]*[A-Za-z]/g,"").replace(/\x1b./g,"")};
}
const program = (name, text) => { const file = join(home,name); writeFileSync(file,text); return file; };
const count = () => Object.fromEntries(["OpenConsole.exe","conhost.exe"].map(n => [n,spawnSync("tasklist",["/FI","IMAGENAME eq " + n,"/NH"],{encoding:"utf8"}).stdout.split(n).length - 1]));
const step = async (name, run) => { console.log("== " + name); try { await run(); } catch (e) { console.log("  !! " + e.stack); } };
const raw = program("raw.cjs",`process.stdin.setRawMode(true); let all = Buffer.alloc(0); process.stdin.on("data",d => { all = Buffer.concat([all,d]); if (all.includes("~~")) { console.log("GOT<" + all.toString("hex") + ">"); all = Buffer.alloc(0); } }); process.stdout.write(process.argv[2] ? "\\x1b[?2004hREADY" : "READY");`);

await step("keys and pastes as a program that draws its own screen gets them",async () => {
    const s = open(process.execPath,[raw,"1"],{cols:2000,rows:30}); await until("ready",() => s.told.out.includes("READY"));
    console.log("  first output after " + s.told.first + " ms");
    for (const [name,text] of Object.entries({korean:"한글 입력 뷁 닭볶음",emoji:"좋아요😀👩‍💻",decomposed:"한글".normalize("NFD"),paste:"\x1b[200~첫 줄\r둘째 줄\r\t끝\x1b[201~",lines:"하나\r둘\r셋",newlines:"하나\n둘",ctrlC:"\x03",escape:"\x1b",arrows:"\x1b[A\x1b[B\x1b[C\x1b[D",altEnter:"\x1b\r",shiftTab:"\x1b[Z",ctrlArrow:"\x1b[1;5C",back:"\x7f\x08",f5:"\x1b[15~",del:"\x1b[3~",mouse:"\x1b[<0;10;5M\x1b[<0;10;5m",long:"가나다라마바사".repeat(1500)})) {
        s.told.out = ""; const from = Date.now(); s.shell.write(text); await delay(150); s.shell.write("~~");
        if (!await until(name,() => /GOT<[0-9a-f\r\n]*>/.test(s.told.out))) continue;
        const got = Buffer.from(/GOT<([0-9a-f\s]*)>/.exec(s.told.out.replace(/\x1b\[[?\d;]*[A-Za-z]/g,""))?.[1].replace(/\s/g,"") ?? "","hex").toString();
        console.log("  " + (got === text + "~~" ? "same     " : "DIFFERENT") + " " + name + (got === text + "~~" ? "" : " " + JSON.stringify(got.slice(0,120)) + " length " + got.length + " for " + text.length) + " " + (Date.now() - from) + " ms");
    }
    await s.shell.kill();
});
await step("a shell: Korean, several lines, Ctrl+C",async () => {
    const s = open("powershell.exe",["-NoLogo","-NoProfile"]); await until("prompt",async () => /PS [^\n]*> ?$/.test((await s.text()).trimEnd() + " "));
    s.shell.write("echo '한글 [뷁] 😀'.Length\r"); await delay(1500);
    s.shell.write("echo '첫째 줄'\recho '둘째 줄'\recho '셋째 줄'\r"); await delay(1500);
    s.shell.write("ping -t 127.0.0.1\r"); await delay(2500); s.shell.write("\x03"); await delay(1000);
    s.shell.write("echo AFTER\r"); await delay(1000);
    console.log((await s.text()).trimEnd().split("\n").map(l => "  | " + l.trimEnd()).join("\n"));
    await s.shell.kill();
    const c = open("cmd.exe",["/d","/c","ping -t 127.0.0.1"]); await delay(1500); c.shell.write("\x03"); await until("end by Ctrl+C",() => c.told.at !== undefined); console.log("  Ctrl+C ends a program with code " + c.told.code);
    await c.shell.kill();
});
await step("long lines and another width",async () => {
    const lines = ["A" + "가나다 ".repeat(60) + "끝A","B" + "0123456789".repeat(25) + "endB","C 짧은 줄"];
    const s = open(process.execPath,[program("long.cjs",`for (const l of ${JSON.stringify(lines)}) console.log(l); process.stdin.resume(); process.stdout.write("DONE> ");`)]);
    await until("printed",() => s.told.out.includes("DONE>")); await delay(300);
    for (const [cols,rows] of [[60,30],[140,40],[45,20],[100,30]]) {
        s.resize(cols,rows); await delay(700);
        const text = await s.text(), flat = text.replace(/[\r\n]/g,"").replace(/ /g,"");
        console.log("  " + cols + "x" + rows + ": " + lines.map(l => flat.split(l.replace(/ /g,"")).length - 1).join(" ") + " times each line whole, " + text.trimEnd().split("\n").length + " rows");
    }
    await s.shell.kill();
});
await step("many quick changes of the size",async () => {
    const s = open(process.execPath,[program("sizes.cjs",`process.stdout.on("resize",() => {}); setInterval(() => process.stdout.write("\\x1b[H\\x1b[2J" + process.stdout.columns + "x" + process.stdout.rows + "."),100);`)]);
    await delay(500); for (let i = 0; i < 40; i++) { s.resize(60 + i * 2,20 + i % 15); await delay(15); }
    s.resize(97,33); console.log("  the program knows the last one: " + await until("size",async () => (await s.text()).trim().startsWith("97x33."),5000)); await s.shell.kill();
});
await step("much output",async () => {
    const s = open(process.execPath,[program("much.cjs",`for (let i = 1; i <= 50000; i++) console.log(i + " 가나다라 " + "x".repeat(i % 150)); console.log("ALLDONE");`)]), from = Date.now();
    await until("all",() => s.told.out.includes("ALLDONE"),60000); await until("exit",() => s.told.at !== undefined);
    const seen = new Set([...s.told.out.replace(/\x1b\[[?\d;]*[A-Za-z]/g,"").matchAll(/(\d+) 가나다라/g)].map(m => m[1])).size;
    console.log("  " + seen + " of 50000 lines, output after " + (s.told.at - from) + " ms, code " + s.told.code); await s.shell.kill();
});
await step("the last words of a program that ends at once",async () => {
    let good = 0; for (let i = 0; i < 20; i++) { const s = open(process.execPath,["-e","process.stdout.write('마지막'.repeat(3000) + 'LAST'); process.exit(7)"]); await until("end",() => s.told.at !== undefined); if (s.told.out.includes("LAST") && s.told.code === 7) good++; await s.shell.kill(); }
    console.log("  " + good + " of 20 whole");
});
await step("a server that an ended shell left behind",async () => {
    for (const [name,options] of Object.entries({"in the same console":"{stdio:'inherit'}","on its own":"{stdio:'ignore',detached:true}"})) {
        const s = open(process.execPath,[program("leave.cjs",`const c = require("node:child_process").spawn(process.execPath,["-e","setInterval(() => {},1000)"],${options}); c.unref(); console.log("LEFT<" + c.pid + ">"); setTimeout(() => process.exit(0),500);`)]);
        await until("left",() => s.told.out.includes("LEFT<")); const pid = Number(/LEFT<(\d+)>/.exec(s.told.out)?.[1]), from = Date.now();
        await until("the end is told",() => s.told.at !== undefined,20000); const after = s.told.at - from; await delay(3000);
        let alive = true; try { process.kill(pid,0); } catch { alive = false; }
        console.log("  " + name + ": the end is told after " + after + " ms, the server " + (alive ? "goes on" : "has ended")); if (alive) process.kill(pid); await s.shell.kill();
    }
});
await step("twenty sessions end at once",async () => {
    const before = count(), all = Array.from({length:20},() => open("powershell.exe",["-NoLogo","-NoProfile"]));
    await until("prompts",() => all.every(s => s.told.out.includes("PS ")),60000); const during = count(), from = Date.now();
    const ended = await Promise.all(all.map(s => s.shell.kill())); console.log("  all said to be ended: " + ended.every(Boolean) + " in " + (Date.now() - from) + " ms");
    await until("no console is left",() => { const c = count(); return c["OpenConsole.exe"] <= before["OpenConsole.exe"] && c["conhost.exe"] <= before["conhost.exe"] + 1; },10000);
    console.log("  before " + JSON.stringify(before) + ", with 20 " + JSON.stringify(during) + ", after " + JSON.stringify(count()) + ", handles of this process still: " + process.getActiveResourcesInfo().length);
});
await step("a further terminal after all that",async () => { const s = open("cmd.exe",["/d","/c","echo 다시"]); await until("text",() => s.told.out.includes("다시")); console.log("  opens, code " + (await until("end",() => s.told.at !== undefined),s.told.code)); await s.shell.kill(); });
process.exit(0);
