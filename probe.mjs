import { spawn, spawnSync } from "node:child_process";
const word = "사용자-한글-é", child = spawn(process.execPath,["-e","setTimeout(()=>{},60000)",word],{stdio:"ignore"});
await new Promise(r => setTimeout(r,1000));
const show = (name,r) => console.log(name,JSON.stringify({ok:String(r.stdout).includes(word),status:r.status,out:String(r.stdout).trim().slice(-120),err:String(r.stderr).slice(0,200)}));
if (process.platform === "win32") {
    const ps = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${child.pid}"; [pscustomobject]@{ commandLine = [string]$p.CommandLine } | ConvertTo-Json -Compress`;
    for (const [name,start] of [["plain",""],["utf8","[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "]]) show(name,spawnSync("powershell.exe",["-NoProfile","-Command",start + ps],{encoding:"utf8",windowsHide:true}));
} else for (const env of [undefined,{},{LC_ALL:"C"},{LC_ALL:"en_US.UTF-8"},{LC_CTYPE:"UTF-8"},{LC_CTYPE:"UTF-8",LC_TIME:"C",TZ:"UTC"},{LC_ALL:"C.UTF-8"}])
    show(JSON.stringify(env ?? "own"),spawnSync("/bin/ps",["-ww","-p",String(child.pid),"-o","lstart=","-o","command="],{encoding:"utf8",...(env ? {env} : {})}));
child.kill();
