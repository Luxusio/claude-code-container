// Throwaway: how a pasted text reaches a program of Windows, and Codex, in both consoles.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";
const source = String.raw`
using System; using System.IO; using System.Text; using System.Runtime.InteropServices;
public static class P {
  [StructLayout(LayoutKind.Explicit)] public struct R { [FieldOffset(0)] public ushort T; [FieldOffset(4)] public int Down; [FieldOffset(8)] public ushort Rep; [FieldOffset(10)] public ushort Vk; [FieldOffset(12)] public ushort Sc; [FieldOffset(14)] public ushort Ch; [FieldOffset(16)] public uint St; }
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32")] static extern bool GetConsoleMode(IntPtr h, out uint m);
  [DllImport("kernel32")] static extern bool SetConsoleMode(IntPtr h, uint m);
  [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool ReadConsoleInputW(IntPtr h, [Out] R[] r, uint n, out uint c);
  [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool WriteConsoleW(IntPtr h, string s, uint n, out uint c, IntPtr z);
  public static void Run(string kind, string file) {
    IntPtr i = GetStdHandle(-10), o = GetStdHandle(-11); uint m, c; GetConsoleMode(o, out m); SetConsoleMode(o, m | 4);
    GetConsoleMode(i, out m); uint raw = (m & ~(uint)(1|2|4|0x200)) | 8; if (kind != "native") raw |= 0x200; SetConsoleMode(i, raw);
    string q = "\x1b[?2004h\x1b[?2004$p\x1b[?9001$p" + (kind == "win32" ? "\x1b[?9001h" : "") + "ready"; WriteConsoleW(o, q, (uint)q.Length, out c, IntPtr.Zero);
    var s = new StringBuilder(); var r = new R[256]; var clock = System.Diagnostics.Stopwatch.StartNew(); bool end = false;
    while (!end) { ReadConsoleInputW(i, r, 256, out c); s.Append("@" + clock.ElapsedMilliseconds + "(" + c + ") ");
      for (int k = 0; k < c; k++) if (r[k].T == 1) { char x = (char)r[k].Ch; if (x == 'Q') end = true;
        s.Append((r[k].Down != 0 ? "+" : "-") + (r[k].Vk == 0 ? "" : "v" + r[k].Vk) + (r[k].St == 0 ? "" : "s" + r[k].St) + (x < 33 ? "<" + (int)x + ">" : "'" + x + "'") + " "); } else s.Append("T" + r[k].T + " "); }
    File.WriteAllText(file, s.ToString(), Encoding.UTF8); }
}`;
await task("G99","붙여넣기와 콘솔",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"a.md":"a\n"}}); t.settleCodex(project);
    writeFileSync(join(t.home,"p.ps1"),"\ufeffparam($kind,$file)\nAdd-Type -TypeDefinition @'" + source + "\n'@\n[P]::Run($kind,$file)\n");
    const texts = {one:"한 줄 one",code:"    if (값) {\n\t\t셋();\n\n\n    }\n끝",lines:"첫 줄\n둘째 줄\n\n넷째 줄",table:"품목\t값\n컵\t9,900\n접시\t12,000"};
    for (const own of [false,true]) {
        process.env.TRY_OWN = own ? "1" : ""; const name = own ? "NEW" : "OLD";
        for (const kind of ["native","vt","win32"]) await t.also(`${name} records ${kind}`,async () => {
            const to = join(t.home,`${name}-${kind}.txt`), w = t.terminal(project,{cols:140}); await delay(1500); const from = w.raw().length;
            w.enter(`powershell -NoProfile -ExecutionPolicy Bypass -File "${join(t.home,"p.ps1")}" ${kind} "${to}"`);
            await until(() => w.raw().slice(from).includes("ready"),"ready",30000); await delay(800);
            w.type("\x1b[200~" + "가 b(\n\tC\n\n끝".replaceAll("\n","\r") + "\x1b[201~"); await delay(700); w.type("\r"); await delay(300); w.type("Q");
            await until(() => existsSync(to),"file",8000).catch(() => undefined); await delay(300);
            console.log(`  ${name} ${kind}: ` + (existsSync(to) ? readFileSync(to,"utf8") : "NOTHING")); console.log("  host got " + JSON.stringify(w.raw().slice(from).slice(-400))); w.close();
        });
        for (const wait of [2000,8000]) await t.also(`${name} codex, wait ${wait}`,async () => {
            const w = t.terminal(project,{cols:140}); w.enter("codex"); await w.sees("›",40000); await delay(wait);
            console.log("  asked: " + JSON.stringify([...w.raw().matchAll(/\x1b\[\?[\d;]*(?:\$p|[hl])/g)].map(m => m[0].slice(2)).join(" ")));
            for (const [what,text] of Object.entries(texts)) {
                const before = t.said.codex.length; w.type("\x1b[200~" + text.replaceAll("\n","\r") + "\x1b[201~"); await delay(700); const shown = w.screen().slice(-700); w.type("\r"); await delay(4000);
                const got = t.said.codex.slice(before); console.log(`  ${got.length === 1 && got[0] === text ? "same" : "DIFFERENT"} ${what}: ${JSON.stringify(got)}` + (got[0] === text ? "" : "\n" + shown));
            }
            w.close();
        });
    }
});
