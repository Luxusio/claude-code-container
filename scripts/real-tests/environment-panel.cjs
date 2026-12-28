// Real Chromium with the bundled environments panel. The server answers are stand-ins;
// environment-container.mjs covers the real ones. Needs PW (playwright-core) and BIN (Chromium).
//   PW=... BIN=... node scripts/real-tests/environment-panel.cjs [picture folder]
const { pickFrom, valueOf } = require("./pick.cjs");
const {chromium}=require(process.env.PW || "playwright-core"),assert=require("node:assert/strict"),{join}=require("node:path");
const {build}=require("esbuild-wasm");
const pictures=process.argv[2];
const page1={id:"11111111-1111-4111-8111-111111111111",name:"앱",checkouts:[{id:"21111111-1111-4111-8111-111111111111",path:"/work/app",state:"ready"},{id:"22111111-1111-4111-8111-111111111111",path:"/work/api",state:"ready"}]};
const page2={id:"31111111-1111-4111-8111-111111111111",name:"<img src=x onerror=window.bad=1>",checkouts:[{id:"41111111-1111-4111-8111-111111111111",path:"/work/two",state:"ready"}]};
(async()=>{
 const {pageStyles}=await import("../lib/page-styles.mjs");
 const {outputFiles}=await build({stdin:{contents:`import "./web/ui/tokens/tokens.css";import {mount} from "./web/environments/panel";import {RequestError} from "./web/app/contract";window.panel=mount;window.RequestError=RequestError;`,resolveDir:process.cwd(),loader:"ts"},bundle:true,write:false,format:"iife",target:"es2022",plugins:[pageStyles]});
 const browser=await chromium.launch({executablePath:process.env.BIN,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:900,height:900}}),errors=[];
  page.on("pageerror",e=>errors.push(String(e)));page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
  // A loopback address, as for the real page. Other origins have no crypto.randomUUID.
  await page.route("http://127.0.0.1/",route=>route.fulfill({contentType:"text/html",body:'<!doctype html><html lang="ko"><style>[hidden]{display:none!important}*{box-sizing:border-box}</style><body style="margin:0;background:var(--bg);color:var(--text);font:var(--size)/1.5 var(--font)"><div id="root"></div></body></html>'}));
  await page.goto("http://127.0.0.1/");
  await page.addScriptTag({content:outputFiles[0].text});
  await page.evaluate(({projects})=>{
   const w=window,handlers=new Set();w.log=[];w.emit=(events,gap)=>{for(const {types,handle} of [...handlers]){const own=events.filter(e=>types.includes(e.type));if(gap||own.length)handle(own,gap);}};w.listeners=()=>handlers.size;w.said=[];w.failures=[];
   const id="a".repeat(64);
   w.server={container:{state:"none"},sessions:[],operation:null,mise:"mise.toml",newSocket:false,left:[],files:{total:3,moved:false,groups:[{path:"/home/ccc/<b>x</b>",count:2},{path:"/tmp",count:1}]}};
   // As in the server: a profile that the user did not pick stays open, and one that was picked stays.
   let own=null,standard={environment:"docker"};
   const saved=(choice,before)=>{if(!choice)return null;const {profile,...rest}={...before,...choice};return profile==null?rest:{...rest,profile};};
   const usual=own=>{const {environment}=own??standard;return{environment,profile:own?.profile??standard.profile??"default"};};
   w.app={async change({run}) { return {value:await run((...sent) => this.request(...sent)),told:false}; },
    onEvents(types,handle){const entry={types,handle};handlers.add(entry);return()=>handlers.delete(entry);},say(t){w.said.push(t);},failed(e,next){w.failures.push([e.code,Object.keys(next??{})]);w.offered=next;},open(...where){w.opened=where;w.view.setVisible(true);},select(){},async confirm(){return true;},
    async request(action,params={}){
     // Carried out, but the answer does not arrive, and for a moment nothing else does either.
     if(w.lost===action){
      await w.app.carry(action,params);
      w.lost=undefined;
      w.away=true;
      throw new w.RequestError("unconfirmed","",undefined,{kind:"unsure",action});
     }
     return w.app.carry(action,params);
    },
    async carry(action,params){
     w.log.push([action,params]);
     if(w.slow===action)await new Promise(done=>{w.release=()=>{w.slow=w.release=undefined;done();};});
     const s=w.server;
     if(w.away&&!w.lost)throw new w.RequestError("offline","",undefined,{kind:"outside",action});
     if(w.fail?.[0]===action){const [,code,kind]=w.fail;w.fail=undefined;throw new w.RequestError(code,"",undefined,{kind,action});}
     if(action==="projectList")return{projects:projects.filter(p=>p.id!==w.archived)};
     if(action==="environmentList")return{environments:[{id:"docker",title:"Docker",prepares:true},{id:"local",title:"Local",prepares:false}],profiles:["default","work"],standard,project:own,effective:w.usual?.[params.project]??usual(own)};
     if(action==="environmentChoose"){if(params.project)own=saved(params.choice,own);else standard=saved(params.choice,standard);return{};}
     if(action==="environmentState")return structuredClone(s);
     if(action==="environmentOperation")return{operation:structuredClone(s.operation)};
     if(action==="environmentLeft")return{containers:structuredClone(s.left)};
     if(action==="environmentStopLeft"){s.left[0].operation={id:params.requestId,action:"stop",state:"running",phase:"stopping",at:Date.now()};return{operation:params.requestId};}
     if(action==="environmentReview")return structuredClone({container:s.container,sessions:s.sessions,...(params.purpose==="replace"?{files:s.files}:{})});
     const kind=action.slice(11).toLowerCase();
     s.operation={id:params.requestId,action:kind,state:"running",phase:"image",at:Date.now()};
     w.complete=()=>{s.operation={...s.operation,state:"done"};s.sessions=[];s.container=kind==="stop"?{...s.container,state:"stopped",kept:false}:{state:"running",id,kept:true,socket:false,outdated:false};};
     return{operation:params.requestId};
    }};
   w.view=w.panel(document.getElementById("root"),w.app,{project:projects[0].id});
  },{projects:[page1,page2]});
  const root=page.locator("#root"),dialog=page.locator("dialog"),button=name=>root.getByRole("button",{name,exact:true}),press=name=>dialog.getByRole("button",{name,exact:true}).click(),count=a=>page.evaluate(a=>window.log.filter(l=>l[0]===a).length,a);
  const picture=async name=>{if(pictures)await page.screenshot({path:join(pictures,name+".png"),fullPage:true});};
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>window.log.length),0,"a hidden panel asks nothing");
  await page.evaluate(()=>window.view.setVisible(true));
  await root.getByText("컨테이너 없음").waitFor();
  assert.match(await root.innerText(),/프로젝트마다 컨테이너를 따로 만들고/);
  assert.equal((await root.innerText()).includes("신뢰하거나"),false,"what few users need is folded");
  await root.getByText("자세히",{exact:true}).click();
  assert.match(await root.innerText(),/이 파일을 신뢰하거나 실행하지 않습니다/);
  assert.equal(await page.evaluate(()=>window.bad),undefined);
  console.log("PASS empty state, Local limits, mise note, project names as text");

  await pickFrom(root.getByLabel("이 프로젝트의 새 세션"),"local");
  await page.waitForFunction(()=>window.log.some(l=>l[0]==="environmentChoose"));
  assert.deepEqual(await page.evaluate(()=>window.log.find(l=>l[0]==="environmentChoose")[1].choice),{environment:"local"},"no profile that nobody picked");
  await root.locator('[data-key="own-profile"]').waitFor({state:"hidden"});
  assert.match(await root.innerText(),/내 계정 권한으로 그대로 실행/);
  await button("준비").waitFor({state:"hidden"});
  await page.evaluate(()=>{window.fail=["environmentChoose","busy","state"];});
  await pickFrom(root.getByLabel("이 프로젝트의 새 세션"),"docker");
  await page.waitForFunction(()=>window.failures.length===1);
  assert.equal(await valueOf(root.getByLabel("이 프로젝트의 새 세션")),"local","a choice that was not saved is not shown as saved");
  await pickFrom(root.getByLabel("이 프로젝트의 새 세션"),"docker");
  console.log("PASS project choice overrides the global default");

  await button("준비").click();
  await root.getByText(/이미지 준비 중/).waitFor();
  await root.getByText(/이미지 준비 중/).waitFor();
  const states=await count("environmentState");
  await page.waitForTimeout(2300);
  assert((await count("environmentOperation"))>=2);
  assert.equal(await count("environmentState"),states,"progress does not ask Docker");
  await page.evaluate(()=>window.view.setVisible(false));
  const quiet=await page.evaluate(()=>window.log.length);await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(()=>window.log.length),quiet,"a hidden panel does not poll");
  await page.evaluate(()=>{window.complete();window.view.setVisible(true);});
  await root.getByText("실행 중",{exact:true}).waitFor();
  assert.match(await root.innerText(),/세션이 모두 끝나도 계속 실행됩니다/);
  console.log("PASS preparation with progress; hidden panel stays silent");

  await page.evaluate(()=>{window.server.sessions=[{key:"s1",title:"Shell",tool:"shell",from:"page",conversation:"lost"},{key:"s2",tool:"claude",from:"terminal",conversation:"kept"}];window.emit([],true);});
  await root.getByText("실행 중인 세션 2개").waitFor();
  await button("교체").click();
  await dialog.getByText("컨테이너를 교체할까요?").waitFor();
  const text=await dialog.innerText();
  for(const part of ["끝나는 세션 2개","Shell · 웹 · 다시 이어서 열 수 없습니다","Claude · 터미널 · 진행 중인 작업은 끊기고 대화 기록은 남습니다","사라지는 파일 3개","/home/ccc/<b>x</b> · 2개",":/컨테이너/안의/경로 ."])assert(text.includes(part),part);
  await picture("replace");
  assert.equal(await count("environmentReplace"),0);
  await press("취소");
  assert.equal(await count("environmentReplace"),0);
  await button("중지").click();
  await page.evaluate(()=>{window.fail=["environmentStop","changed","state"];window.server.sessions.push({key:"s3",tool:"codex",from:"terminal",conversation:"kept"});});
  await press("세션을 끝내고 중지");
  await dialog.getByText("끝나는 세션 3개").waitFor();
  await dialog.getByText(/확인하는 사이에/).waitFor();
  await press("세션을 끝내고 중지");
  const sent=await page.evaluate(()=>window.log.filter(l=>l[0]==="environmentStop").map(l=>l[1]));
  assert.deepEqual(sent.map(s=>s.accepted),[["s1","s2"],["s1","s2","s3"]]);
  assert.notEqual(sent[0].requestId,sent[1].requestId);
  await page.evaluate(()=>window.complete());
  await root.getByText("중지됨",{exact:true}).waitFor();
  console.log("PASS stop and replace show the effect first and ask again after a change");

  // Keyboard use. Real key presses, and background events that must not take the focus away.
  const focused=()=>page.evaluate(()=>{const e=document.activeElement;return e===document.body?"BODY":e.dataset.key??e.tagName;});
  await page.evaluate(()=>{window.mark=document.querySelector(".container-status [role=status]");window.view.setVisible(false);window.view.setVisible(true);});
  await button("시작").focus();await page.keyboard.press("Enter");
  await root.getByText(/준비 중 · /).waitFor();
  assert.equal(await focused(),"prepare","a button that is blocked meanwhile keeps the focus");
  assert.match(await button("시작").getAttribute("aria-description"),/작업이 끝난 뒤/);
  await page.evaluate(()=>{window.complete();window.server.sessions=[{key:"k1",title:"Shell",tool:"shell",from:"page",conversation:"lost"}];});
  await root.getByText("실행 중인 세션 1개").waitFor();
  assert.equal(await focused(),"status","the button is gone");
  assert.equal(await page.evaluate(()=>window.mark===document.querySelector(".container-status [role=status]")&&document.querySelectorAll(".container-status [role=status]").length===1),true,"one lasting status element");
  for(const purpose of [["중지","stop"],["교체","replace"]]){
   await button(purpose[0]).focus();await page.keyboard.press("Enter");
   await dialog.getByText(/할까요\?/).waitFor();
   assert.equal(await page.evaluate(()=>document.activeElement.textContent),"취소","the safe answer comes first");
   await page.keyboard.press("Enter");await dialog.waitFor({state:"detached"});
   assert.equal(await focused(),purpose[1],"cancelling returns to the button");
  }
  await root.getByLabel("프로젝트",{exact:true}).focus();
  await page.evaluate(()=>{window.select=document.activeElement;window.server.sessions=[];window.emit([{type:"session.ended",project:"11111111-1111-4111-8111-111111111111"}],false);});
  await root.getByText("실행 중인 세션 0개").waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement===window.select),true,"a selector survives a session event");
  await button("중지").focus();
  await page.evaluate(()=>{window.server.sessions=[{key:"k2",tool:"claude",from:"terminal",conversation:"kept"}];window.emit([{type:"session.started"}],false);});
  await root.getByText("실행 중인 세션 1개").waitFor();
  assert.equal(await focused(),"stop");
  console.log("PASS the keyboard focus stays through questions, cancelling, work and background events");

  await page.evaluate(()=>{window.server.left=[{name:"ccc-old",path:"/work/<b>old</b>",profile:"work",container:{state:"running",id:"c".repeat(64),kept:true},sessions:[{key:"o1",tool:"codex",from:"terminal",conversation:"kept"}],operation:null}];window.emit([{type:"environment.changed",project:"other"}],false);});
  await root.getByText("목록에 없는 폴더의 컨테이너").waitFor();
  assert.match(await root.innerText(),/\/work\/<b>old<\/b> · work/);
  await button("중지").nth(1).click();
  await dialog.getByText("끝나는 세션 1개").waitFor();
  await dialog.getByText("/work/<b>old</b> · 프로필 work",{exact:true}).waitFor();
  await picture("left");
  await press("세션을 끝내고 중지");
  await root.getByText("중지하는 중",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>{const {requestId,...rest}=window.log.find(l=>l[0]==="environmentStopLeft")[1];return rest;}),{name:"ccc-old",container:"c".repeat(64),accepted:["o1"]});
  await page.evaluate(()=>{window.server.left=[];window.emit([{type:"environment.changed",project:"other"}],false);});
  await root.getByText("목록에 없는 폴더의 컨테이너").waitFor({state:"detached"});
  assert.equal(await dialog.count(),0);
  // Nobody can look at one of them. It says so, offers another look and does not hide the other one.
  const running={name:"ccc-b",path:"/work/b",profile:"default",container:{state:"running",id:"d".repeat(64),kept:true},sessions:[],operation:null};
  await page.evaluate(running=>{
   window.server.left=[{name:"ccc-a",path:"/work/a",profile:"default",container:{state:"unverified"},sessions:[],operation:null},running];
   window.emit([{type:"environment.changed",project:"other"}],false);
  },running);
  await root.getByText("확인 불가 · 아직 실행 중일 수 있습니다").waitFor();
  assert.equal(await root.locator('[data-key="left-ccc-b"]').innerText(),"중지");
  await picture("left-unknown");
  await page.evaluate(running=>{window.server.left=[running];},running);
  await button("다시 확인").and(root.locator('[data-key="left-ccc-a"]')).click();
  await root.getByText("/work/a",{exact:true}).waitFor({state:"detached"});
  await page.evaluate(()=>{window.server.left=[];window.emit([{type:"environment.changed",project:"other"}],false);});
  await root.getByText("목록에 없는 폴더의 컨테이너").waitFor({state:"detached"});
  // The answer is lost. Nothing is sent again, and the user can look at the present state.
  await page.evaluate(()=>{window.failures.length=0;});
  await button("중지").click();await dialog.waitFor();
  await page.evaluate(()=>{window.fail=["environmentStop","unconfirmed","unsure"];});
  const stops=await count("environmentStop");
  await dialog.getByRole("button",{name:/중지$/}).click();await dialog.waitFor({state:"detached"});
  assert.deepEqual(await page.evaluate(()=>window.failures),[["unconfirmed",["check"]]]);
  assert.equal(await count("environmentStop"),stops+1);

  // The review takes a moment. Meanwhile the user looks at another container or leaves the panel.
  const released=async()=>{await page.evaluate(()=>window.release());await page.waitForTimeout(200);};
  const slowly=async(name,action="environmentReview")=>{await page.evaluate(a=>{window.slow=a;},action);await name.click();await page.waitForFunction(()=>window.release);};
  await slowly(button("중지"));
  await pickFrom(root.getByLabel("프로젝트",{exact:true}),page2.id);
  await released();
  assert.equal(await dialog.count(),0,"no question about a container that is not shown");
  await pickFrom(root.getByLabel("프로젝트",{exact:true}),page1.id);
  await slowly(button("교체"));
  await page.evaluate(()=>{window.failures.length=0;window.fail=["environmentReview","busy","state"];window.view.setVisible(false);});
  await released();
  assert.deepEqual(await page.evaluate(()=>window.failures),[],"nothing is said about it on another page");
  await page.evaluate(()=>window.view.setVisible(true));
  await slowly(button("교체"));
  await page.evaluate(()=>window.view.setVisible(false));
  await released();
  assert.equal(await dialog.count(),0,"no question over another page");
  await page.evaluate(()=>window.view.setVisible(true));
  // An update of the panel itself does not suppress it.
  await slowly(button("중지"));
  await page.evaluate(()=>window.emit([],true));
  await released();
  await dialog.getByText("앱 · /work/app · 프로필 default",{exact:true}).waitFor();
  // The refusal comes after the user tried to cancel.
  const accept=dialog.getByRole("button",{name:/중지$/});
  await slowly(accept,"environmentStop");
  await page.evaluate(()=>{window.fail=["environmentStop","busy","state"];});
  await page.keyboard.press("Escape");await page.keyboard.press("Escape");
  await dialog.getByRole("button",{name:"취소"}).click({force:true});
  await released();
  await dialog.locator(".ui-notice").waitFor();
  await press("취소");
  await dialog.waitFor({state:"detached"});
  // Only the browser tab is hidden. The user comes back to the question, or to the reason why there is none.
  const tab=hidden=>page.evaluate(hidden=>{
   Object.defineProperty(document,"hidden",{configurable:true,get:()=>hidden});
   window.view.setVisible(!hidden);
   document.dispatchEvent(new Event("visibilitychange"));
  },hidden);
  await slowly(button("중지"));
  await tab(true);await released();await tab(false);
  await dialog.getByText("컨테이너를 중지할까요?").waitFor();
  await press("취소");await dialog.waitFor({state:"detached"});
  await slowly(button("중지"));
  await page.evaluate(()=>{window.failures.length=0;window.fail=["environmentReview","engine-unavailable","outside"];});
  await tab(true);await released();await tab(false);
  assert.deepEqual(await page.evaluate(()=>window.failures),[["engine-unavailable",["again","check"]]]);
  // The user turned to another project and page. Trying again leads back to the container it was about.
  await pickFrom(root.getByLabel("프로젝트",{exact:true}),page2.id);
  await page.evaluate(()=>{window.view.setVisible(false);void window.offered.again();});
  await dialog.getByText("앱 · /work/app · 프로필 default",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.opened),["environments",{project:page1.id,profile:"default"}]);
  assert.equal(await valueOf(root.getByLabel("프로젝트",{exact:true})),page1.id);
  // Another page came to the front while the tab was hidden, as after a click on a notice of the browser.
  await tab(true);
  assert.equal(await dialog.count(),1);
  await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>false});document.dispatchEvent(new Event("visibilitychange"));});
  await dialog.waitFor({state:"detached"});
  await page.evaluate(()=>window.view.setVisible(true));
  // Only the last press counts.
  await page.evaluate(()=>{
   window.held=[];
   const {request}=window.app;
   window.app.request=async(action,params)=>{
    if(action==="environmentReview")await new Promise(done=>window.held.push(done));
    return request(action,params);
   };
  });
  await button("중지").click();await button("교체").click();
  await page.waitForFunction(()=>window.held.length===2);
  await page.evaluate(()=>window.held.splice(0).forEach(done=>done()));
  await dialog.getByText("컨테이너를 교체할까요?").waitFor();
  await page.waitForTimeout(200);
  assert.equal(await dialog.count(),1,"one question at a time");
  // The user leaves. A question goes with them, but not a change that is being sent: its failure has to be seen.
  await page.evaluate(()=>window.view.setVisible(false));
  await dialog.waitFor({state:"detached"});
  await page.evaluate(()=>window.view.setVisible(true));
  await button("중지").click();
  await page.waitForFunction(()=>window.held.length===1);
  await page.evaluate(()=>window.held.pop()());
  await dialog.waitFor();
  await slowly(accept,"environmentStop");
  await page.evaluate(()=>{window.fail=["environmentStop","busy","state"];window.view.setVisible(false);});
  await released();
  await dialog.locator(".ui-notice").waitFor();
  await press("취소");await dialog.waitFor({state:"detached"});
  await page.evaluate(()=>window.view.setVisible(true));
  console.log("PASS a hidden tab keeps the question, trying again leads back, one question at a time, and it goes when the user leaves");
  console.log("PASS a late question does not open elsewhere, names its container and shows a late refusal");
  console.log("PASS a container of a disconnected folder is shown and stopped");

  await page.evaluate(()=>{Object.assign(window.server,{container:{state:"stopped",id:"b".repeat(64),outdated:true,socket:true},newSocket:false,operation:{id:"x",action:"prepare",state:"failed",phase:"starting",at:1,code:"replace-needed",message:"<i>raw</i>"}});window.emit([],true);});
  await root.getByText(/끄려면 교체하세요/).waitFor();
  assert.equal(await button("시작").count(),0);
  assert.match(await root.innerText(),/Docker 전체를 제어할 수 있습니다/);
  assert.equal(await root.locator("i:not([class])").count(),0);
  await picture("outdated");
  await page.evaluate(()=>{Object.assign(window.server,{newSocket:true,operation:null});window.emit([],true);});
  await root.getByText(/지금 컨테이너도 그대로 쓸 수 있습니다/).waitFor();
  await button("시작").waitFor();
  await page.evaluate(()=>{Object.assign(window.server,{container:{state:"unavailable",reason:"engine"},operation:null});window.emit([],true);});
  await root.getByText(/Docker가 꺼져 있거나 응답하지 않습니다/).waitFor();
  await button("Docker 문제를 AI에게 맡기기").waitFor();
  assert.equal(await button("중지").count()+await button("준비").count()+await button("교체").count(),0);
  await page.setViewportSize({width:360,height:800});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=360),"fits a narrow page");
  await picture("narrow");

  // A profile that nobody chose follows what new sessions use, also in another project and after a change of the usual place.
  await page.setViewportSize({width:900,height:900});
  const profile=()=>valueOf(root.locator('[data-key="profile"]')),last=a=>page.evaluate(a=>{const {requestId,...rest}=window.log.filter(l=>l[0]===a).at(-1)[1];return rest;},a);
  const mounted=async(scope,usual)=>{
   await page.evaluate(({scope,usual})=>{
    window.view.dispose();
    Object.assign(window.server,{container:{state:"none"},sessions:[],operation:null,newSocket:false});
    Object.assign(window,{usual,archived:undefined});
    window.view=window.panel(document.getElementById("root"),window.app,scope);
    window.view.setVisible(true);
   },{scope,usual});
   await button("준비").waitFor();
  };
  const prepared=async()=>{
   await button("준비").click();
   await root.getByText(/이미지 준비 중/).waitFor();
   return [await last("environmentState"),await last("environmentPrepare")];
  };
  const archive=async()=>{
   await page.evaluate(id=>{window.archived=id;window.emit([{type:"project.changed",project:id}],false);},page1.id);
   await page.waitForFunction(id=>document.querySelector('[data-key="project"]').value===id,page2.id);
   await button("준비").waitFor();
  };
  for(const scope of [{},{project:page1.id},{project:page1.id,profile:"work"}]){
   await mounted(scope,{[page1.id]:{environment:"docker",profile:"work"},[page2.id]:{environment:"docker",profile:"default"}});
   assert.equal(await profile(),"work");
   await archive();
   assert.equal(await profile(),"default","the profile of the former project does not stay");
   assert.deepEqual(await prepared(),Array(2).fill({project:page2.id,profile:"default"}));
  }
  const standardWork=()=>pickFrom(root.locator('[data-key="standard-profile"]'),"work");
  await page.evaluate(()=>window.app.request("environmentChoose",{project:"any",choice:null}));
  await mounted({project:page1.id});
  assert.equal(await profile(),"default");
  await pickFrom(root.locator('[data-key="standard-environment"]'),"docker");
  // The question that is still on its way is about the container that was shown before.
  await page.evaluate(()=>{window.server.container={state:"running",id:"a".repeat(64),kept:true};window.emit([],true);});
  const reviews=await page.evaluate(()=>window.held.length);
  await button("중지").click();
  await page.waitForFunction(n=>window.held.length===n+1,reviews);
  await standardWork();
  await page.waitForFunction(()=>document.querySelector('[data-key="profile"]').value==="work");
  await page.evaluate(()=>{window.held.splice(0).forEach(done=>done());window.server.container={state:"none"};window.emit([],true);});
  await button("준비").waitFor();
  assert.equal(await dialog.count(),0,"no question about a container that is not shown");
  assert.deepEqual(await prepared(),Array(2).fill({project:page1.id,profile:"work"}));
  // What the user chose stays.
  await page.evaluate(()=>window.app.request("environmentChoose",{choice:{environment:"docker",profile:"default"}}));
  await mounted({project:page1.id});
  await pickFrom(root.locator('[data-key="profile"]'),"work");
  await pickFrom(root.locator('[data-key="profile"]'),"default");
  await standardWork();
  await page.waitForFunction(()=>document.querySelector('[data-key="standard-profile"]').value==="work");
  await page.waitForTimeout(400);
  assert.equal(await profile(),"default");
  assert.deepEqual(await prepared(),Array(2).fill({project:page1.id,profile:"default"}));
  console.log("PASS the profile follows new sessions until the user chooses one");

  // The answer of a change is lost. What the notice offers must not turn the profile of that moment into a choice of the user.
  const checkedLater=async()=>{
   await page.waitForFunction(()=>window.away);
   await page.waitForFunction(()=>window.failures.length===1);
   await page.evaluate(()=>{window.away=false;window.emit([],true);});
  };
  const usualDefault=()=>page.evaluate(()=>window.app.request("environmentChoose",{choice:{environment:"docker",profile:"default"}}));
  const follows=async()=>{
   await page.waitForFunction(()=>document.querySelector('[data-key="profile"]').value==="work");
   await page.evaluate(()=>window.offered.check());
   await page.waitForTimeout(300);
   assert.equal(await profile(),"work","the check shows what new sessions use");
   assert.deepEqual(await prepared(),Array(2).fill({project:page1.id,profile:"work"}));
  };
  await usualDefault();
  await mounted({project:page1.id});
  await page.evaluate(()=>{window.failures.length=0;window.lost="environmentChoose";});
  await standardWork();
  await checkedLater();
  await follows();
  // The same for a container that has no project any more.
  await usualDefault();
  await mounted({project:page1.id});
  await page.evaluate(()=>{
   window.server.left=[{name:"ccc-old",path:"/work/old",profile:"default",container:{state:"running",id:"c".repeat(64),kept:true},sessions:[],operation:null}];
   window.emit([],true);
  });
  await root.locator('[data-key="left-ccc-old"]').click();
  await page.evaluate(()=>{window.failures.length=0;window.lost="environmentStopLeft";});
  await dialog.getByRole("button",{name:/중지$/}).click();
  await dialog.waitFor({state:"detached"});
  await page.evaluate(()=>{window.server.left=[];});
  await checkedLater();
  await standardWork();
  await follows();
  // A notice about one container leads to that one. The choice for one project leads to that project, and to nothing more.
  await usualDefault();
  await mounted({project:page1.id});
  await page.evaluate(()=>{window.failures.length=0;window.lost="environmentPrepare";});
  await button("준비").click();
  await checkedLater();
  await standardWork();
  await page.waitForFunction(()=>document.querySelector('[data-key="profile"]').value==="work");
  await page.evaluate(()=>window.offered.check());
  await page.waitForFunction(()=>document.querySelector('[data-key="profile"]').value==="default");
  await mounted({project:page1.id});
  await page.evaluate(()=>{window.failures.length=0;window.lost="environmentChoose";});
  await pickFrom(root.locator('[data-key="own-environment"]'),"local");
  await checkedLater();
  await pickFrom(root.getByLabel("프로젝트",{exact:true}),page2.id);
  await root.locator('[data-key="own-environment"]').waitFor();
  await page.evaluate(()=>window.offered.check());
  await page.waitForFunction(id=>document.querySelector('[data-key="project"]').value===id,page1.id);
  console.log("PASS a check after a lost answer keeps apart what the user chose and what was shown");
  await page.evaluate(()=>window.view.dispose());
  assert.equal(await root.innerHTML(),"");
  assert.equal(await page.evaluate(()=>window.listeners()),0);
  assert.deepEqual(errors,[]);
  console.log("PASS outdated, socket, unavailable, narrow width and disposal");
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
