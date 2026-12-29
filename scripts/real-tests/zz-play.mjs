// Plays a fixed list of steps against a trial on the same machine and writes down what came back. Throwaway.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [port,plan,out] = process.argv.slice(2), base = "http://127.0.0.1:" + port;
for (let i = 0; i < 300; i++) { try { await fetch(base,{method:"POST",body:JSON.stringify({who:"ai",what:"messages"})}); break; } catch { await new Promise(d => setTimeout(d,2000)); } }
let last = "", id = "", log = "";
const all = JSON.parse(readFileSync(plan,"utf8"));
for (const [at,[who,what,given,note]] of all.entries()) {
    const missing = [];
    // "@words" stands for the ref in the line of the last answer that has these words, "@words#2" for the second such line.
    const value = (typeof given === "string" ? given : JSON.stringify(given ?? {})).replace(/"@([^"#]+)(?:#(\d+))?"/g,(_all,words,nth = "1") => { const ref = last.split("\n").filter(l => l.includes(words) && /ref=/.test(l))[nth - 1]?.match(/ref=(\w+)/)?.[1]; if (!ref) missing.push(words); return JSON.stringify(ref ?? "missing"); }).replace("$last",id);
    const began = Date.now(); let answer;
    try { answer = missing.length ? "(kit: the last answer has no place called " + missing.join(", ") + ", step left out)" : await (await fetch(base,{method:"POST",body:JSON.stringify({who,what,value}),signal:AbortSignal.timeout(240_000)})).text(); } catch (e) { answer = "ERROR " + e.message; }
    // Nobody answers a card before the next step of the person, so only what needs none comes back.
    const runs = /^\(call (\d+) still/.exec(answer)?.[1];
    if (runs && all[at + 1]?.[0] === "ai" && all[at + 1][1] !== "wait") answer = await (await fetch(base,{method:"POST",body:JSON.stringify({who:"ai",what:"wait",value:runs})})).text();
    // The first start takes minutes. An agent would end its turn and be told.
    for (let i = 0; who === "ai" && /"state":"starting"/.test(answer) && i < 60; i++) { await new Promise(d => setTimeout(d,5000)); answer = await (await fetch(base,{method:"POST",body:JSON.stringify({who:"ai",what:"borrowed_see",value:"{}"})})).text(); }
    if (who === "ai" && /ref=/.test(answer)) last = answer;
    id = /\(call (\d+) still/.exec(answer)?.[1] ?? id;
    log += "\n=== " + who + " " + what + " " + value + (note ? "   // " + note : "") + "  (" + ((Date.now() - began) / 1000).toFixed(1) + " s)\n" + answer.slice(0,4000) + "\n";
}
writeFileSync(join(out,"transcript.txt"),log); console.log(log);
