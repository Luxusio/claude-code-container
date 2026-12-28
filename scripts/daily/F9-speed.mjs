// how long a very long paste takes without CCC
import {task,delay} from "./kit.mjs"; import {createRequire} from "node:module"; import {writeFileSync} from "node:fs"; import {join} from "node:path";
await task("F9","speed without CCC",async t=>{ const p=t.folder("shop",{git:true}); t.settleClaude(p); t.settleCodex(p);
 const text=Array.from({length:6000},(_,i)=>`${i+1}번째 줄: 오늘 판 사과는 ${i*7}개`).join("\n"),n=Buffer.byteLength(text);
 await t.also("raw reader",async()=>{ writeFileSync(join(p,"r.mjs"),`process.stdin.setRawMode(true);let n=0,c=0,b;console.log("READY");process.stdin.on("data",d=>{b??=Date.now();n+=d.length;c++;if(n>=${n}){console.log("RAW "+(Date.now()-b)+" ms in "+c+" reads");process.exit();}});`);
  const w=t.terminal(p); w.enter("node r.mjs"); await w.sees("READY"); w.type(text); console.log((await w.sees(/RAW .*/,60000))[0]); w.close(); });
 for (const [tool,ready] of [["claude",6000],["codex",5000]]) await t.also(tool,async()=>{ const w=t.terminal(p); w.enter(tool); await delay(ready); if(w.screen().includes("auto mode your")) w.type("\x1b"); await delay(1000);
  const from=Date.now(); w.type("\x1b[200~"+text+"\x1b[201~"); await w.sees(/\[Pasted (text|Content)|6000번째 줄/i,120000); console.log("ALONE",tool,Date.now()-from,"ms"); w.close(); });
});
