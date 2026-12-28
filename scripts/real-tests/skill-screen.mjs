// The screen of an app stands beside its skill in agents/ccc.json. The real Claude and Codex CLIs must send the same skill to the model as without it.
// A local stand-in answers them, in a temporary HOME: no login and no real API.
//   node scripts/real-tests/skill-screen.mjs
import { strict as assert } from "node:assert";
import { trialHome } from "./trial-home.cjs";
import http from "node:http"; import {spawn} from "node:child_process"; import fs from "node:fs"; import {join} from "node:path"; import os from "node:os";
const seen=[]; const srv=http.createServer((q,r)=>{let b="";q.on("data",d=>b+=d).on("end",()=>{seen.push({url:q.url,b});
  if(q.url.includes("/v1/messages")&&!q.url.includes("count_tokens")){const ev=(t,d)=>r.write(`event: ${t}\ndata: ${JSON.stringify({type:t,...d})}\n\n`);r.writeHead(200,{"content-type":"text/event-stream"});
   ev("message_start",{message:{id:"m",type:"message",role:"assistant",model:"x",content:[],stop_reason:null,usage:{input_tokens:1,output_tokens:1}}});ev("content_block_start",{index:0,content_block:{type:"text",text:""}});ev("content_block_delta",{index:0,delta:{type:"text_delta",text:"ok"}});ev("content_block_stop",{index:0});ev("message_delta",{delta:{stop_reason:"end_turn"},usage:{output_tokens:1}});ev("message_stop",{});return r.end()}
  if(q.url.includes("/responses")){r.writeHead(200,{"content-type":"text/event-stream"});const m={type:"message",id:"a",role:"assistant",content:[{type:"output_text",text:"ok"}]};
   for(const d of [{type:"response.created",response:{id:"r"}},{type:"response.output_item.done",output_index:0,item:m},{type:"response.completed",response:{id:"r",output:[m],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}])r.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);return r.end()}
  r.writeHead(404,{"content-type":"application/json"});r.end("{}")})});
await new Promise(d=>srv.listen(0,"127.0.0.1",d)); const base="http://127.0.0.1:"+srv.address().port;
const run=(c,a,cwd,env)=>new Promise(d=>{const p=spawn(c,a,{cwd,env,stdio:["ignore","pipe","pipe"]});let o="";p.stdout.on("data",x=>o+=x);p.stderr.on("data",x=>o+=x);const k=setTimeout(()=>p.kill(),90000);p.on("close",x=>{clearTimeout(k);d({x,o})})});
const out={};
for(const extra of [false,true]){const root=fs.mkdtempSync(join(fs.realpathSync(os.tmpdir()),"skill-")),home=join(root,"home"),work=join(root,"work");
 for(const d of [".claude/skills",".agents/skills"]){const f=join(work,d,"release-note");fs.mkdirSync(f,{recursive:true});fs.mkdirSync(home,{recursive:true});
  fs.writeFileSync(join(f,"SKILL.md"),"---\nname: release-note\ndescription: Writes a release note from the changes.\n---\n\nMARKER-BODY. Write the release note.\n\nInput: $ARGUMENTS\n");
  if(extra){fs.mkdirSync(join(f,"agents"));fs.writeFileSync(join(f,"agents/ccc.json"),JSON.stringify({version:1,name:"SCREEN-MARKER",fields:[{id:"period",label:"기간",type:"choice",options:["이번 주","지난주"]}]}))}}
 fs.mkdirSync(join(home,".codex"));fs.writeFileSync(join(home,".codex/config.toml"),`model="gpt-5"\nmodel_provider="local"\n[model_providers.local]\nname="local"\nbase_url="${base}/v1"\nwire_api="responses"\nenv_key="FAKE"\n[projects."${work}"]\ntrust_level="trusted"\n`);
 const env={PATH:process.env.PATH,...trialHome(home),CODEX_HOME:join(home,".codex"),FAKE:"x",ANTHROPIC_API_KEY:"stand-in",ANTHROPIC_BASE_URL:base,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1",TERM:"dumb"};
 const git=await run("git",["init","-q"],work,env);
 for(const [n,c,a] of [["claude","claude",["-p","--output-format","stream-json","--verbose","/release-note 기간: 이번 주"]],["codex","codex",["exec","--skip-git-repo-check","$release-note 기간: 이번 주"]]]){
  seen.length=0;const r=await run(c,a,work,env);const all=seen.map(s=>s.b).join("\n");
  const texts=[];for(const s of seen){try{JSON.parse(s.b,(k,v)=>{if(typeof v==="string"&&/MARKER|release-note/.test(v))texts.push(v.replaceAll(root,"<root>"));return v})}catch{}}
  out[n+extra]={exit:r.x,requests:seen.length,body:all.includes("MARKER-BODY"),args:all.includes("이번 주"),screen:all.includes("SCREEN-MARKER")||all.includes("ccc.json"),listed:n==="claude"?/"skills":\[[^\]]*release-note/.test(r.o):undefined,warn:/ccc\.json|invalid skill|failed to load/i.test(r.o),texts};
  if(!seen.length||r.x)console.log(n,r.o.slice(-1500))}
 fs.rmSync(root,{recursive:true,force:true})}
srv.close();
const norm = t => JSON.stringify(t).replace(/skill-\w+/g,"T");
for (const n of ["claude","codex"]) {
    const plain = out[n + false], extra = out[n + true];
    for (const o of [plain,extra]) assert.ok(o.exit === 0 && o.body && o.args && !o.screen && !o.warn,n + " " + JSON.stringify({...o,texts:undefined}));
    assert.equal(norm(extra.texts),norm(plain.texts));
    console.log("PASS " + n + " sends the same skill with and without agents/ccc.json");
}
