import {execFileSync} from "node:child_process"; import {mkdtempSync,writeFileSync,realpathSync} from "node:fs"; import {tmpdir} from "node:os"; import {join} from "node:path"; import {setTimeout as delay} from "node:timers/promises";
const d=realpathSync(mkdtempSync(join(tmpdir(),"diag-"))),files=["a.txt","b.png","c.png"].map(n=>{const f=join(d,n);writeFileSync(f,n);return f;});
const js=(...a)=>execFileSync("osascript",["-l","JavaScript","-e",...a],{encoding:"utf8",stdio:["ignore","pipe","inherit"]}).trim();
const copy=(end,ref,own)=>js(`ObjC.import("AppKit"); const values=${JSON.stringify(files)},board=$.NSPasteboard.generalPasteboard; board.clearContents;
 const ok=board.writeObjects($(values.map((p,i)=>{const item=$.NSPasteboardItem.alloc.init,url=$.NSURL.fileURLWithPath(p); item.setStringForType((${ref}&&!i?url.fileReferenceURL:url).absoluteString,"public.file-url"); return item;})));
 ${end}; ok+" "+board.changeCount`);
const read=()=>js(`ObjC.import("AppKit"); const board=$.NSPasteboard.generalPasteboard,items=ObjC.unwrap(board.pasteboardItems)||[]; JSON.stringify({change:board.changeCount,urls:items.map(i=>{const s=i.stringForType("public.file-url"); const u=ObjC.unwrap(s); return u?u.split("/").pop():null;}),types:items.map(i=>ObjC.deepUnwrap(i.types))})`);
execFileSync("sw_vers",{stdio:"inherit"});
for (const [name,end,ref] of [["exit at once, reference","0",true],["exit at once, path","0",false],["stays 0.5 s, reference","$.NSThread.sleepForTimeInterval(0.5)",true],["reads back first, reference","board.pasteboardItems.js.map(i=>i.stringForType('public.file-url').js)",true]]) {
 let bad=0; for(let i=0;i<25;i++){ const said=copy(end,ref); await delay(300); const first=read(); const whole=JSON.parse(first).urls.filter(Boolean).length===3; if(!whole){bad++; await delay(1000); if(bad<=3) console.log(name,i,said,first,"| 1 s later",read());} }
 console.log("RESULT",name,"incomplete",bad,"of 25");
}
