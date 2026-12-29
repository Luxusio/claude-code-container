import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { writeFileSync, existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { resizeLikeConsole } from "../src/terminal/domain/console-size.ts";
import { setTimeout as delay } from "node:timers/promises";
const require = createRequire(join(process.cwd(),"package.json")), pty = require("node-pty"), {Terminal} = require("@xterm/headless");
const tmp = process.env.RUNNER_TEMP, work = join(tmp,"a folder with a rather long name so that 홍 길동 긴 폴더"); mkdirSync(work,{recursive:true});
writeFileSync(join(work,"fill.js"),'let s = Number(process.argv[2]); for (let i = 0; i < Number(process.argv[3]); i++) { s = (s * 1103515245 + 12345) % 2147483648; console.log((i + " ").padEnd(s % 110,"가나다라 abc마")); }');
writeFileSync(join(tmp,"look.ps1"),`
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class L {
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool FreeConsole();
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AttachConsole(int pid);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateFileW(string n,uint a,uint s,IntPtr p,uint c,uint f,IntPtr t);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [StructLayout(LayoutKind.Sequential)] public struct C { public short X, Y; }
 [StructLayout(LayoutKind.Sequential)] public struct I { public C size; public C cur; public short attr; public short l,t,r,b; public C max; }
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetConsoleScreenBufferInfo(IntPtr h, out I i);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool ReadConsoleOutputCharacterW(IntPtr h, [Out] char[] s, uint n, C at, out uint got);
 public static string Look(int pid) {
  FreeConsole(); if (!AttachConsole(pid)) return "attach " + Marshal.GetLastWin32Error();
  IntPtr h = CreateFileW("CONOUT$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero); I i; GetConsoleScreenBufferInfo(h,out i);
  var o = new StringBuilder(); o.Append(i.size.X + " " + i.size.Y + " " + i.cur.X + " " + i.cur.Y + " " + i.t + " " + i.b + "\\n");
  for (short y = 0; y < i.size.Y; y++) { var c = new char[i.size.X]; uint g; C at; at.X = 0; at.Y = y; ReadConsoleOutputCharacterW(h,c,(uint)i.size.X,at,out g); o.Append(new string(c,0,(int)g).TrimEnd() + "\\n"); }
  CloseHandle(h); FreeConsole(); return o.ToString();
 }
}
'@
$in = [Console]::OpenStandardInput(); $r = New-Object IO.StreamReader($in)
while ($l = $r.ReadLine()) { $p = $l.Split('|'); [IO.File]::WriteAllText($p[1] + '.tmp',[L]::Look([int]$p[0])); [IO.File]::Move($p[1] + '.tmp',$p[1]) }
`);
const helper = spawn("powershell.exe",["-NoProfile","-ExecutionPolicy","Bypass","-File",join(tmp,"look.ps1")],{stdio:["pipe","inherit","inherit"]});
let n = 0;
/** Windows can tell a wide letter once or twice. */
const plain = rows => rows.map(r => r.replaceAll(" ","").replace(/([가-힣])\1/g,"$1")).join("\n");
async function look(pid) { const f = join(tmp,"look" + ++n + ".txt"); helper.stdin.write(pid + "|" + f + "\n"); for (let i = 0; i < 600 && !existsSync(f); i++) await delay(50); const [head,...rows] = readFileSync(f,"utf8").split("\n"); const [cols,high,x,y] = head.split(" ").map(Number); return {head,cols,rows:rows.slice(0,high),x,y}; }
/** The rows above the screen stay above it, as the console has forgotten them. */
export function follow(term, cols, rows) {
    const b = term._core.buffer;
    if (term.buffer.active.type !== "normal") return term.resize(cols,rows);
    const mark = b.addMarker(b.ybase);
    term.resize(cols,rows);
    const cursor = b.ybase + b.y, wasAtEnd = b.ydisp === b.ybase; let top = mark.isDisposed ? b.ybase : mark.line; mark.dispose();
    top = Math.max(top,cursor - rows + 1);
    const move = top - b.ybase;
    if (!move) return;
    const blank = b.getBlankLine(b.getNullCell().fg !== undefined ? {fg:0,bg:0,extended:b.getNullCell().extended,isBgDefault(){return true}} : undefined);
    while (b.lines.length < top + rows) b.lines.push(b.lines.get(0).constructor ? new (b.lines.get(0).constructor)(cols,b.getNullCell()) : blank);
    while (b.lines.length > top + rows) b.lines.pop();
    b.ybase = top; b.y = cursor - top; if (wasAtEnd) b.ydisp = top;
}
const kinds = {now:{},cursorLine:{reflowCursorLine:true},follow:{follow:true},both:{fixed:true,reflowCursorLine:true}};
const build = Math.max(Number(require("node:os").release().split(".")[2]),21376), score = {};
let shown = 0;
async function scene(dll, shell, args, seed) {
    let s = seed; const rand = m => (s = (s * 1103515245 + 12345) % 2147483648) % m;
    let size = [151,46], raw = "";
    const terms = Object.fromEntries(Object.entries(kinds).map(([k,o]) => [k,{o,term:new Terminal({cols:size[0],rows:size[1],allowProposedApi:true,scrollback:5000,reflowCursorLine:!!o.reflowCursorLine,windowsPty:{backend:"conpty",buildNumber:build}})}]));
    const p = pty.spawn(shell,args,{cols:size[0],rows:size[1],cwd:work,useConptyDll:dll,name:"xterm-256color",env:process.env});
    p.onData(d => { raw += d; for (const {term} of Object.values(terms)) term.write(d); if (d.includes("\x1b[c")) p.write("\x1b[?1;2c"); if (d.includes("\x1b[6n")) terms.now.term.write("",() => p.write(`\x1b[${terms.now.term.buffer.active.cursorY + 1};${terms.now.term.buffer.active.cursorX + 1}R`)); });
    await delay(3500);
    const rows = t => { const b = t.buffer.active; return Array.from({length:t.rows},(_,y) => b.getLine(b.baseY + y)?.translateToString(true).trimEnd() ?? "?"); };
    async function compare(what) {
        await delay(600); const real = await look(p.pid);
        for (const [k,{term}] of Object.entries(terms)) {
            const mine = rows(term), b = term.buffer.active, key = `${dll ? "new" : "old"} ${shell} ${what.split(" ")[0]} ${k}`; score[key] ??= [0,0,0];
            const cursor = b.cursorX === real.x && b.cursorY === real.y, text = plain(mine) === plain(real.rows);
            score[key][0]++; if (cursor) score[key][1]++; if (text) score[key][2]++;
            if (dll && k === "both" && !(cursor && text) && shown++ < 12) { const at = mine.findIndex((r,i) => plain([r]) !== plain([real.rows[i]])); console.log(`MISMATCH seed ${seed} ${shell} ${what} ${k}: console ${real.head} mine ${b.cursorX},${b.cursorY} first row ${at}\n console: ${JSON.stringify(real.rows.slice(Math.max(0,at - 1),at + 3))}\n mine:    ${JSON.stringify(mine.slice(Math.max(0,at - 1),at + 3))}`); }
        }
        // They start from the same again, so that one fault is counted once.
        return real;
    }
    await compare("start");
    for (let i = 0; i < 7; i++) {
        if (rand(4) === 0) { p.write(shell === "cmd.exe" ? "cls\r" : "clear\r"); await delay(300); }
        p.write(`node fill.js ${rand(9999)} ${rand(3) ? rand(20) : 60}\r`); await delay(900);
        await compare("output");
        const next = [40 + rand(130),12 + rand(45)]; raw = "";
        for (const {term,o} of Object.values(terms)) term.write("",() => o.fixed ? resizeLikeConsole(term,...next) : o.follow ? follow(term,...next) : term.resize(...next));
        await delay(50); p.resize(...next);
        await compare(`resize ${size} to ${next}`); if (i < 2 && seed === 1) console.log(`${dll ? "new" : "old"} ${shell} ${size}>${next} sent ${raw.length}: ${JSON.stringify(raw.slice(0,300))}`);
        size = next;
        p.write("echo x"); await delay(300); await compare("typed"); p.write("\r"); await compare("ran");
    }
    p.kill();
}
setTimeout(() => { console.log("LATE"); report(); process.exit(1); },11 * 60000).unref();
const report = () => { for (const [k,[n,c,t]] of Object.entries(score)) console.log(`${k}: ${n} times, cursor right ${c}, text right ${t}`); };
for (const seed of [1,2,3,4]) for (const [shell,args] of [["cmd.exe",[]],["powershell.exe",["-NoLogo","-NoProfile"]]]) await scene(true,shell,args,seed);
for (const [shell,args] of [["cmd.exe",[]],["powershell.exe",["-NoLogo","-NoProfile"]]]) await scene(false,shell,args,1);
report(); process.kill(process.pid,"SIGKILL");
