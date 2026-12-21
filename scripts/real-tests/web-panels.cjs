// Requires Playwright Core (PW) and a Chromium executable (BIN). File selection
// uses a real browser-private directory. No chooser or access to user files.
const {chromium}=require(process.env.PW || "playwright-core"),assert=require("node:assert/strict");
const {mkdtempSync,rmSync}=require("node:fs");
const {join}=require("node:path");
const {tmpdir}=require("node:os");
const L=process.env.CCC_WEB_TEST_ARTIFACTS;
(async()=>{
 const home=mkdtempSync(join(tmpdir(),"ccc-workbench-"));
 process.env.HOME=home;
 process.on("exit",()=>rmSync(home,{recursive:true,force:true}));
 const {startInbox}=await import(process.cwd()+'/dist/agent/presentation/inbox.js');
 let quotaLoads=0;
 const root=require("node:fs").realpathSync(home);
 const tree=[
  {key:"here",project:root,sessions:[{id:"c1",provider:"claude",phase:"running"},{id:"c2",provider:"codex",phase:"running"}]},
  {key:"elsewhere",project:join(root,"elsewhere"),sessions:[{id:"g1",provider:"antigravity",phase:"running"}]}
 ];
 const {server,url}=await startInbox({list:async()=>({projects:2,tree,rows:[],unavailable:0})},async()=>{
  quotaLoads++;
  return [{provider:"codex",profile:"demo-account",state:"ready",windows:[{label:"weekly",remaining:73}]},
          {provider:"claude",profile:"other-account",state:"ready",windows:[{label:"weekly",remaining:12}]}];
 },home);
 const browser=await chromium.launch({executablePath:process.env.BIN,headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:780}});
 const cdp=await page.context().newCDPSession(page);const errors=[];
 const event=x=>{errors.push(x);console.log(String(x).slice(0,160).replace(/127\.0\.0\.1:\d+\/\w+/g,"[url]"))}
 page.on('pageerror',event);
 page.on('console',m=>{if(m.type()==='error')event(m.text())});
 page.setDefaultTimeout(3000);
 const l=s=>page.locator(s);
 const tools=["#files","#editTab","#openGit","#openTerminal","#layout"];
 const sessionTab=l(".dv-tab").filter({hasText:"세션"});
 async function checkGlobal(){
  for(const id of [...tools,"#usage","#quota","#docks"])assert(!await l(id).isVisible(),id+" outside session");
 }
 async function measure(label){
  await page.waitForTimeout(180);await cdp.send('HeapProfiler.collectGarbage');
  const heap=await cdp.send('Runtime.getHeapUsage');
  const sizes=await page.evaluate(()=>performance.getEntriesByType("navigation").concat(performance.getEntriesByType("resource")).filter(e=>e.entryType==="navigation"||/\.(css|js)$/.test(e.name)).map(e=>[e.entryType==="navigation"?"html":e.name.split('/').pop(),e.encodedBodySize]));
  console.log(label,"JS heap MiB",Math.round(heap.usedSize/104857.6)/10,sizes);
  return sizes;
 }
 try{
 await page.goto(url);await l("#localSession").waitFor();
 await checkGlobal();
 async function checkSettingsPosition(){
  const settings=await l("aside #settings").boundingBox();
  const side=await l("aside").boundingBox();
  assert(Math.abs(side.y+side.height-settings.y-settings.height-8)<2);
  assert(await l("#tree").evaluate(tree=>{
   const extra=document.createElement("div");extra.style.height="2000px";tree.append(extra);
   const button=document.getElementById("settings"),top=button.getBoundingClientRect().top;
   tree.scrollTop=500;
   const fixed=tree.scrollTop>0&&button.getBoundingClientRect().top===top;
   extra.remove();tree.scrollTop=0;return fixed;
  }));
 }
 await checkSettingsPosition();
 assert.equal((await measure("initial")).length,1);
 assert.equal(quotaLoads,0);
 await l("#localSession").click();
 await sessionTab.waitFor();
 for(const id of tools)await l("header "+id).waitFor();
 await l("footer #usage").click();
 await l("#quota").getByText("demo-account").waitFor();
 assert.equal(quotaLoads,1);
 await l("#usage").click();
 await l("#quota").waitFor({state:"hidden"});
 // Finish a previous session's request after navigating to a different runtime.
 let release;
 const blocked=new Promise(ok=>{release=ok});
 const isClaude=req=>req.method()==="POST"&&req.postDataJSON().provider==="claude";
 await page.route(url,async route=>{
  if(isClaude(route.request()))await blocked;
  await route.continue();
 });
 const started=page.waitForRequest(isClaude);
 await l("#tree .session").filter({hasText:"Claude"}).click();await started;
 await l("#tree .session").filter({hasText:"Codex"}).click();
 await l("#usage").filter({hasText:"73%"}).waitFor();
 const finished=page.waitForResponse(res=>isClaude(res.request()));
 release();await (await finished).finished();await page.unroute(url);
 await l("#usage").click();await l("#quota").getByText("demo-account").waitFor();
 assert(!(await l("#quota").innerText()).includes("other-account"));
 await page.keyboard.press("Escape");
 await l("#tree .session").filter({hasText:"Antigravity"}).click();
 await l("#usage").filter({hasText:"계정 없음"}).waitFor();
 assert(!await l("#sessionTools").isVisible()&&!await l("#docks").isVisible());
 await l("#localSession").click();await sessionTab.waitFor();
 assert.equal(quotaLoads,1);
 await page.evaluate(async()=>{
 const root=await navigator.storage.getDirectory();
 const file=await root.getFileHandle("demo.ts",{create:true});
 window.write=async content=>{const out=await file.createWritable();await out.write(content);await out.close()};
 await window.write('const text = "한글";\r\n');
 window.read=async()=>await(await file.getFile()).text();
 window.showDirectoryPicker=async()=>root;window.showOpenFilePicker=async()=>[file];
 });
 await l("#files").click();await page.getByText("폴더 열기",{exact:true}).click();
 await l(".file-list button").first().waitFor();
 const center=await l("#docks .dv-groupview").filter({has:sessionTab}).boundingBox();
 assert((await l("#explorer").boundingBox()).x>=center.x+center.width-1,"files open on the right");
 assert.equal((await measure("panels")).length,3);
 await l(".file-list button").first().click();await l(".cm-content").waitFor();
 assert.equal((await measure("editor")).length,4);
 await l(".cm-content").click();await page.keyboard.press("Control+End");await page.keyboard.insertText("// 변경");
 await l("#editor button").click();await page.getByText("저장 확인 완료",{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.read()),'const text = "한글";\r\n// 변경');
 if(L)await page.screenshot({path:L+"/edit.png"});
 await l(".cm-content").click();await page.keyboard.insertText("extra");await page.evaluate(()=>window.write("external"));
 await l("#editor button").click();await page.getByText(/외부에서 변경/).waitFor();assert.equal(await page.evaluate(()=>window.read()),'external');
 await l("#settings").click();await l("#tool").waitFor();
 await checkGlobal();
 await l("#inbox").click();await l("#content").waitFor();
 await checkGlobal();
 await l("#localSession").click();
 await l("#editTab").click();await l(".cm-content").waitFor();
 for(let batch=1;batch<=3;batch++){
  for(let i=0;i<25;i++){await sessionTab.click();await l("#editTab").click()}
  assert.equal((await measure("switches "+(batch*50))).length,4);
  assert.equal(await l(".cm-editor").count(),1);
 }
 const tab=l('.dv-tab').filter({hasText:'에디터'}).first();
 const t=await tab.boundingBox();const dest=await l('#explorer').boundingBox();
 assert.equal(await l(".dv-groupview").count(),2);
 await page.mouse.move(t.x+15,t.y+15);await page.mouse.down();
 await page.mouse.move(dest.x+100,dest.y+dest.height-24,{steps:25});
 await page.mouse.move(dest.x+101,dest.y+dest.height-23);await page.waitForTimeout(250);await page.mouse.up();
 await page.waitForTimeout(350);

 if(L)await page.screenshot({path:L+"/drag.png"});
 assert.equal(await l(".dv-groupview").count(),3);
 await l("#layout").click();
 assert.equal(await l("#docks .dv-tab").count(),1);
 await l("#editTab").click();assert((await l(".cm-content").innerText()).includes("extra"));
 await page.waitForTimeout(150);await page.reload();await l("#localSession").waitFor();
 await checkGlobal();
 assert.equal((await measure("reload inbox")).length,1);
 await l("#localSession").click();await l("#docks #editor").waitFor();
 assert.equal((await measure("reload")).length,3);
 await page.setViewportSize({width:390,height:780});
 await l("#layout").click();
 await l("#files").click();await l("#docks #explorer").waitFor();
 assert.equal(await l(".dv-groupview").count(),1);
 await sessionTab.click();
 await l("footer #usage").click();await l("#quota").getByText("demo-account").waitFor();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.keyboard.press("Escape");await l("#drawer").click();await checkSettingsPosition();
 await l("#settings").click();await l("#tool").waitFor();await checkGlobal();
 assert.equal(errors.length,0);
 console.log("PANELS PASS");
 }catch(e){console.log(e.message.split('\n').slice(0,4).join(' ').replace(/127\.0\.0\.1:\d+\/\w+/g,'[url]'));console.log(await l("#status").textContent());if(L)await page.screenshot({path:L+"/error.png"});process.exitCode=1}
 finally{await browser.close(); server.close();server.closeAllConnections()}
})()
