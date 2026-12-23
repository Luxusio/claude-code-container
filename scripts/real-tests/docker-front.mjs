import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Places a thin `docker` in the folder `bin` for the PATH of a test. It changes the names of resources and nothing else, so a test
 *  never touches the image `ccc` or the volumes of the user. Every decision, status and identity check of CCC stays real.
 *  `image`: a file with what stands for the image `ccc`. `volumes`: own volumes instead of the shared ones, by name.
 *  `socket`: an empty file instead of the SSH agent. `label`: on everything that is started. `log`: one line per call.
 *  `silent`: while this file exists, Docker does not answer. `builds`: CCC may build its image for the user, and nothing else.
 *  @param {string} bin
 *  @param {{docker: string, image: string, volumes?: Record<string, string>, socket?: string, label?: string, log?: string, silent?: string, builds?: boolean}} options */
export function dockerFront(bin, {docker, image, volumes = {}, socket, label, log, silent, builds = false}) {
    writeFileSync(join(bin,"docker"),`#!${process.execPath}
const {spawnSync,spawn}=require("node:child_process"),fs=require("node:fs");
const {docker,image,volumes,socket,label,log,silent,builds}=${JSON.stringify({docker,image,volumes,socket,label,log,silent,builds})},agent="/run/host-services/ssh-auth.sock";
const original=process.argv.slice(2);
let at=0; while(original[at]?.startsWith("-")) at+=original[at].includes("=")||original[at]==="--version"?1:2;
const verb=original[at];
if(log) fs.appendFileSync(log,JSON.stringify(original.slice(at,at+3))+"\\n");
if(silent&&verb==="container"&&fs.existsSync(silent)){console.error("Cannot connect to the Docker daemon");process.exit(1);}
const own=builds&&["build","tag"].includes(verb)&&original.some(a=>/^ccc-identity(-base)?:/.test(a));
if(!own&&(["pull","build","tag","push"].includes(verb)||verb==="image"&&original[at+1]!=="inspect"||verb==="volume"&&original[at+1]==="rm")){console.error("refused in this test: "+verb);process.exit(95);}
const args=original.map(a=>{
 if((a==="ccc"||a==="ccc:latest")&&["inspect","image","images","build","tag","rmi"].includes(verb)){
  const mine=fs.readFileSync(image,"utf8");
  // The list of images knows names only.
  return verb==="images"&&mine.startsWith("sha256:")?a:mine;
 }
 for(const [name,mine] of Object.entries(volumes)) if(a===name||a.startsWith(name+":")) return mine+a.slice(name.length);
 return socket&&a.startsWith(agent+":")?socket+a.slice(agent.length):a;
});
if(verb==="run"&&label) args.splice(at+1,0,"--pull=never","--label",label);
const env={...process.env,DOCKER_HOST:process.env.DOCKER_HOST};
if(["wait","exec","build"].includes(verb)){const c=spawn(docker,args,{stdio:"inherit",env});for(const s of ["SIGTERM","SIGINT","SIGHUP"])process.on(s,()=>c.kill(s));c.on("close",code=>process.exit(code??1));}
else{
 const r=spawnSync(docker,args,{stdio:["inherit","pipe","inherit"],env,maxBuffer:64*1024*1024});
 let out=r.stdout;
 if(args.includes("inspect")) try{
  const value=JSON.parse(out.toString());
  for(const row of [value].flat()){
   for(const m of row.Mounts||[]){
    for(const [name,mine] of Object.entries(volumes)) if(m.Type==="volume"&&m.Name===mine){m.Name=name;m.Source=m.Source.replace(mine,name);}
    if(socket&&m.Source.endsWith(socket)) m.Source=agent;
   }
   if(row.HostConfig?.Binds) row.HostConfig.Binds=row.HostConfig.Binds.map(b=>{for(const [name,mine] of Object.entries(volumes)) if(b.startsWith(mine+":")) return name+b.slice(mine.length);return socket&&b.startsWith(socket+":")?agent+b.slice(socket.length):b;});
  }
  out=JSON.stringify(value);
 }catch{}
 process.stdout.write(out);process.exitCode=r.status??1;
}
`,{mode:0o755});
}
