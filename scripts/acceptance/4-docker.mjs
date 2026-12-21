// The real Docker for acceptance scenario 4, behind the same kind of front as scripts/real-tests/environment-container.mjs
// (which runs its own test when it is loaded, so its front cannot be imported). The front only isolates names: the shared
// CCC volumes become volumes of this run, the SSH agent becomes an empty file, everything created carries the label of
// this run, and pull, build, tag, push and image removal are refused. Every status and identity check stays real.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const socketFile = "/var/run/docker.sock", label = "ccc.environment.test=";

/** `program(name, source)` puts a Node program into the PATH of the server. */
export function isolatedDocker(home, program) {
    const real = spawnSync("which",["docker"],{encoding:"utf8"}).stdout.trim();
    assert(real && existsSync(socketFile),"Docker is not running");
    const ask = (...args) => spawnSync(real,args,{encoding:"utf8",timeout:60000,maxBuffer:64 * 1024 * 1024});
    const docker = (...args) => {
        const result = ask(...args);
        assert.equal(result.status,0,"docker " + args[0] + ": " + result.stderr);
        return result.stdout.trim();
    };
    const image = docker("image","inspect","ccc:latest","--format","{{.Id}}");
    const prepared = docker("images","-q","ccc-identity").split("\n").filter(Boolean).some(id => JSON.parse(docker("image","inspect",id))[0].Config.Labels?.["ccc.identity.base"] === image);
    assert(prepared,"No identity image exists for ccc:latest, and this script never builds one");
    const images = () => docker("images","--no-trunc","--format","{{.Repository}}:{{.Tag}} {{.ID}}").split("\n").sort().join("\n");
    const before = images();

    const run = "ccc-acc4-" + randomUUID().slice(0,8), log = join(home,"docker.log"), agent = join(home,"no-agent");
    writeFileSync(log,""); writeFileSync(agent,"");
    const volumes = Object.fromEntries(["mise-cache","codex-packages"].map(kind => ["ccc-" + kind + "-v1-desktop-1000-1000",run + "-" + kind]));
    const mine = () => docker("ps","-aq","--no-trunc","--filter","label=" + label + run).split("\n").filter(Boolean);
    program("docker",`
const {spawnSync,spawn}=require("node:child_process"),fs=require("node:fs");
const volumes=${JSON.stringify(volumes)},agent="/run/host-services/ssh-auth.sock",socket=${JSON.stringify(agent)};
const original=process.argv.slice(2);
let at=0; while(original[at]?.startsWith("-")) at+=original[at].includes("=")||original[at]==="--version"?1:2;
const verb=original[at];
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(original.slice(at,at+3))+"\\n");
if(["pull","build","buildx","tag","push","rmi","load","import","commit"].includes(verb)||verb==="image"&&original[at+1]!=="inspect"||verb==="volume"&&["rm","prune"].includes(original[at+1])||verb==="system"&&original[at+1]==="prune"){console.error("refused in this test: "+verb);process.exit(95);}
const args=original.map(a=>{
 if(a==="ccc"&&["inspect","image"].includes(verb)) return ${JSON.stringify(image)};
 for(const [name,own] of Object.entries(volumes)) if(a===name||a.startsWith(name+":")) return own+a.slice(name.length);
 return a.startsWith(agent+":")?socket+a.slice(agent.length):a;
});
if(verb==="run"||verb==="create") args.splice(at+1,0,"--pull=never","--label",${JSON.stringify(label + run)});
if(verb==="wait"||verb==="exec"){const c=spawn(${JSON.stringify(real)},args,{stdio:"inherit"});for(const s of ["SIGTERM","SIGINT","SIGHUP"])process.on(s,()=>c.kill(s));c.on("close",code=>process.exit(code??1));}
else{
 const r=spawnSync(${JSON.stringify(real)},args,{stdio:["inherit","pipe","inherit"],maxBuffer:64*1024*1024});
 let out=r.stdout;
 if(args.includes("inspect")) try{
  const value=JSON.parse(out.toString());
  for(const row of [value].flat()){
   for(const m of row.Mounts||[]){
    for(const [name,own] of Object.entries(volumes)) if(m.Type==="volume"&&m.Name===own){m.Name=name;m.Source=m.Source.replace(own,name);}
    if(m.Source.endsWith(socket)) m.Source=agent;
   }
   if(row.HostConfig?.Binds) row.HostConfig.Binds=row.HostConfig.Binds.map(b=>{for(const [name,own] of Object.entries(volumes)) if(b.startsWith(own+":")) return name+b.slice(own.length);return b.startsWith(socket+":")?agent+b.slice(socket.length):b;});
  }
  out=JSON.stringify(value);
 }catch{}
 process.stdout.write(out);process.exitCode=r.status??1;
}
`);
    /** Removes only what carries the label of this run. */
    function clean() { for (const id of mine()) docker("rm","-f",id); for (const name of Object.values(volumes)) ask("volume","rm",name); }
    try { for (const name of Object.values(volumes)) docker("volume","create","--label",label + run,name); }
    catch (error) { clean(); throw error; }
    return {
        docker, mine, clean,
        env:{DOCKER_HOST:"unix://" + realpathSync(socketFile),CCC_RUNTIME:"docker",CCC_DISABLE_PROXY:"1"},
        verbs:() => readFileSync(log,"utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)[0]),
        /** What is left of this run, and whether an image changed. */
        left:() => ({containers:mine(),volumes:docker("volume","ls","-q","--filter","label=" + label + run),latest:docker("image","inspect","ccc:latest","--format","{{.Id}}") === image,images:images() === before}),
    };
}
