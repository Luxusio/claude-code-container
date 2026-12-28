// What a repeated spawn_agent hears from a new server while the terminal owner does not answer. Linux. Run from a built checkout:
//   node scripts/real-tests/system-unconfirmed.mjs
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, terminals, until } from "./messages-support.mjs";

/** An agent that calls the tool whenever a file asks for it, so it needs no terminal owner. The owner also holds the port that agents
 *  know, so this one speaks to the socket of the server behind it. A server that was killed leaves its socket, and nobody answers there. */
const agent = `
const fs=require("node:fs"),http=require("node:http"),{CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME}=process.env,folder=HOME+"/.ccc/server/state/";
const send=(body,socketPath)=>new Promise((done,fail)=>{
 const req=http.request(url+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},socketPath},res=>{
  let text="";res.on("data",d=>{text+=d}).on("end",()=>done(JSON.parse(text))).on("error",fail)});
 req.on("error",fail).end(JSON.stringify(body));
});
const sockets=()=>fs.readdirSync(folder).filter(name=>name.endsWith(".agents")).map(name=>folder+name);
process.stdout.write("<<ready claude>>");
setInterval(async()=>{
 let input;try{input=JSON.parse(fs.readFileSync(HOME+"/ask","utf8"));fs.unlinkSync(HOME+"/ask")}catch{return}
 let text;
 try{
  const body={jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"spawn_agent",arguments:input}};
  const answer=await Promise.any(sockets().map(path=>send(body,path)));
  text=answer.result.content[0].text;
 }catch(e){text="unreachable"}
 fs.writeFileSync(HOME+"/answer.new",text);fs.renameSync(HOME+"/answer.new",HOME+"/answer");
},50);`;

await sandbox(async ({home,serve,runs}) => {
    writeFileSync(join(home,"bin/claude"),"#!" + process.execPath + "\n" + agent);
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    await terminals(() => server,project).open("claude");
    const request = {provider:"codex",mode:"terminal",task:"stay",request_id:randomUUID()}, answer = join(home,"answer");
    const ask = async () => {
        writeFileSync(join(home,"ask.new"),JSON.stringify(request));
        renameSync(join(home,"ask.new"),join(home,"ask"));
        await until(() => existsSync(answer),"an answer",30000);
        const text = readFileSync(answer,"utf8");
        renameSync(answer,answer + ".old");
        return text;
    };
    const first = await ask();
    assert.match(first,/^\{"id":"[0-9a-f-]{36}"\}$/);
    assert.equal(await ask(),first);
    const {pid} = JSON.parse(readFileSync(join(home,".ccc/server/pty/owner.json"),"utf8")).identity;
    await server.end("SIGKILL");
    process.kill(pid,"SIGSTOP");
    try {
        const starting = serve();
        // The check may end before the server has started.
        starting.catch(() => undefined);
        assert.match(await until(async () => { const text = await ask(); return text !== "unreachable" && text; },"the new server",30000),/^CCC cannot tell/);
        process.kill(pid,"SIGCONT");
        server = await starting;
    } finally { process.kill(pid,"SIGCONT"); }
    assert.equal(await until(async () => { const text = await ask(); return text.startsWith("{") && text; },"the child",30000),first);
    assert.equal(runs().length,1);
    console.log("PASS a new server claims a delegated terminal only once the owner has shown it");
});
