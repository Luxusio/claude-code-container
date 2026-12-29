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

// Lines of Korean letters that somebody types, wrapped at the end of the screen, in terminals of many widths.
const build = Math.max(Number(require("node:os").release().split(".")[2]),21376), score = {}; let shown = 0, again = false, before = "";
async function scene(shell, args, seed, times) {
    let s = seed; const rand = m => (s = (s * 1103515245 + 12345) % 2147483648) % m;
    let size = [30,24]; const term = new Terminal({cols:30,rows:24,allowProposedApi:true,scrollback:5000,reflowCursorLine:true,windowsPty:{backend:"conpty",buildNumber:build}});
    const p = pty.spawn(shell,args,{cols:30,rows:24,cwd:"C:\\",useConptyDll:true,name:"xterm-256color",env:process.env});
    p.onData(d => { term.write(d); if (d.includes("\x1b[c")) p.write("\x1b[?1;2c"); if (d.includes("\x1b[6n")) term.write("",() => p.write(`\x1b[${term.buffer.active.cursorY + 1};${term.buffer.active.cursorX + 1}R`)); });
    await delay(4000);
    async function compare(what) {
        await delay(250); const real = await look(p.pid), b = term.buffer.active, mine = Array.from({length:term.rows},(_,y) => b.getLine(b.baseY + y)?.translateToString(true).trimEnd() ?? "?");
        const cursor = b.cursorX === real.x && b.cursorY === real.y, text = plain(mine) === plain(real.rows), one = score[shell + " " + what.split(" ")[0]] ??= [0,0,0];
        one[0]++; if (cursor) one[1]++; if (text) one[2]++;
        if (!(cursor && text)) {
            if (shown++ < 8) console.log(`MISMATCH ${shell} ${what}: console ${real.head} mine ${b.cursorX},${b.cursorY}\n` + real.rows.map((r,i) => `${String(i).padStart(2)} |${r}|   |${mine[i]}| ${b.getLine(b.baseY + i)?.isWrapped ? "w" : ""}`).join("\n") + "\nBEFORE\n" + before);
            again = true;
        }
        before = mine.map((r,i) => `${i} |${r}| ${b.getLine(b.baseY + i)?.isWrapped ? "w" : ""}`).join("\n") + `\n${b.cursorX},${b.cursorY}`;
    }
    const letters = "가나다라마바사 아자차카타파하ab";
    for (let i = 0; i < times; i++) {
        p.write("\x1b"); await delay(150);
        // One fault is counted once.
        if (again) { again = false; p.write("cls\r"); await delay(500); }
        p.write("echo " + Array.from({length:8 + rand(60)},() => letters[rand(letters.length)]).join("")); await delay(350); await compare("typed");
        const next = [17 + rand(45),24 + rand(3)]; term.write("",() => resizeLikeConsole(term,...next)); await delay(50); p.resize(...next);
        await compare(`resize ${size} to ${next}`); size = next;
        p.write("나"); await compare("more after " + next);
        if (rand(5) === 0) { p.write("\r"); await compare("ran at " + next); }
    }
    p.kill();
}
setTimeout(() => { console.log("LATE"); report(); process.exit(1); },9 * 60000).unref();
const report = () => { for (const [k,[n,c,t]] of Object.entries(score)) console.log(`${k}: ${n} times, cursor right ${c}, text right ${t}`); };
shown = 0; await scene("cmd.exe",[],7,60); shown = 0; await scene("powershell.exe",["-NoLogo","-NoProfile"],8,40);
report(); process.kill(process.pid,"SIGKILL");
