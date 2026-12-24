// The panel "앱 화면" in the real page: a real server and Chromium, and a real app in a container of its own.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/live-page.mjs [picture folder]     (after a build)
// The session is an ordinary shell that the server takes for one in that container. Everything about the screen is real.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const pictures = process.argv[2], name = "ccc-live-page-" + process.pid;
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8"}).trim();
const app = `<title>주문서</title><body style="margin:0;font:16px sans-serif;height:2400px;background:#fff;color:#222">
<h1 style="margin:32px 40px 8px">주문서</h1><p style="margin:0 40px">핸드드립 세트 1개, 38,000원</p>
<button id=coupon aria-label="쿠폰 적용" style="position:absolute;left:40px;top:140px;width:220px;height:60px;font-size:18px">쿠폰 적용</button>
<button id=drop style="position:absolute;left:280px;top:140px;width:160px;height:60px;font-size:18px">주문 취소</button>
<input id=memo placeholder="배송 메모" style="position:absolute;left:40px;top:230px;width:320px;height:48px;font-size:18px">
<p id=said style="position:absolute;left:40px;top:300px"></p>
<script>coupon.onclick=()=>{said.textContent="쿠폰 "+((coupon.n=(coupon.n??0)+1))+"번";};drop.onclick=()=>{said.textContent=confirm("주문을 취소할까요?")?"취소했습니다":"그대로 둡니다";};</script>`;
const picture = async (page, file) => { if (pictures) { mkdirSync(pictures,{recursive:true}); await page.screenshot({path:join(pictures,file + ".png")}); } };

try {
    docker("run","-d","--rm","--init","--name",name,"-e","CCC_LIVE_WEB=1",process.env.CCC_TEST_IMAGE ?? "ccc:latest","sleep","900");
    docker("cp",fileURLToPath(new URL("../../packages/device-lab/providers",import.meta.url)) + "/.",name + ":/opt/ccc/dist/packages/device-lab/providers");
    const id = docker("inspect",name,"--format","{{.Id}}");
    await sandbox(async t => {
        writeFileSync(join(t.home,"app.html"),app);
        docker("cp",join(t.home,"app.html"),name + ":/tmp/app.html");
        docker("exec","-d",name,"chromium","--headless=new","--no-sandbox","--remote-debugging-port=0","--user-data-dir=/tmp/browser","--window-size=1100,800","file:///tmp/app.html");
        const inApp = async expression => {
            const code = `const {readFileSync}=require("fs");const [p]=readFileSync("/tmp/browser/DevToolsActivePort","utf8").split("\\n");
fetch("http://127.0.0.1:"+p+"/json/list").then(r=>r.json()).then(l=>{const w=new WebSocket(l.find(x=>x.type==="page").webSocketDebuggerUrl);w.onopen=()=>w.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{expression:${JSON.stringify(expression)},returnByValue:true}}));w.onmessage=m=>{console.log(JSON.stringify(JSON.parse(m.data).result.result.value??null));process.exit()}})`;
            return JSON.parse(docker("exec",name,"node","-e",code));
        };
        const dist = fileURLToPath(new URL("../../dist",import.meta.url)), program = join(t.home,"serve.mjs");
        writeFileSync(program,`import {features} from ${JSON.stringify(dist + "/server/composition/features.js")};
import {createLiveFeature,liveFeature} from ${JSON.stringify(dist + "/live/presentation/feature.js")};
import {captureNativeRuntimeInvocation} from ${JSON.stringify(dist + "/container-runtime.js")};
const place={invocation:captureNativeRuntimeInvocation("docker"),containerId:${JSON.stringify(id)},cwd:"/"};
features[features.indexOf(createLiveFeature)]=context=>liveFeature(undefined,()=>place)({...context,sessions:{...context.sessions,
 list:async project=>{const all=await context.sessions.list(project);return {...all,sessions:all.sessions.map(s=>({...s,refs:{...s.refs,environment:"docker"}}))}}}});
import {serveUser} from ${JSON.stringify(dist + "/server/composition/user-server.js")};
await serveUser(${JSON.stringify(dist + "/index.js")},process.cwd());`);
        t.program("claude","setInterval(()=>{},1000);process.stdout.write('ready');");
        const folder = t.folder("shop"), server = await t.serve(folder,{DOCKER_HOST:process.env.DOCKER_HOST ?? docker("context","inspect","--format","{{.Endpoints.docker.Host}}"),PATH:join(t.home,"bin") + ":" + process.env.PATH},relative(process.cwd(),program));
        const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1500,height:900},deviceScaleFactor:2}), page = await t.page(context,server.url);
        page.setDefaultTimeout(20_000);
        await t.create(page,"shop","claude");
        await t.tool(page,"live");
        const screen = page.locator(".live-screen.ready canvas");
        await screen.waitFor().catch(async error => {
            await picture(page,"failed");
            throw new Error(await page.locator("body").innerText() + "\n" + server.text(),{cause:error});
        });
        const at = async (x, y) => {
            const box = await screen.boundingBox(), size = await screen.evaluate(c => [c.width,c.height]);
            return [box.x + x / size[0] * box.width,box.y + y / size[1] * box.height];
        };
        const press = async (x, y) => page.mouse.click(...await at(x,y));
        const says = text => t.until(async () => await inApp("said.textContent") === text,"the app says " + text);
        await press(150,170);
        await says("쿠폰 1번");
        await press(150,170);
        await says("쿠폰 2번");
        await press(100,254);
        await page.keyboard.type("Door 3");
        // What a Korean keyboard does: the letters are composed in the browser of the person.
        await page.cdp.send("Input.imeSetComposition",{text:"문",selectionStart:1,selectionEnd:1});
        await page.cdp.send("Input.insertText",{text:"문 앞"});
        await t.until(async () => await inApp("memo.value") === "Door 3문 앞","the text arrives");
        await page.keyboard.press("Backspace");
        await t.until(async () => await inApp("memo.value") === "Door 3문 ","Backspace arrives");
        await picture(page,"1-open");
        await press(360,170);
        const question = page.locator(".live-question");
        await question.getByText("주문을 취소할까요?").waitFor();
        await picture(page,"2-question");
        await question.getByRole("button",{name:"확인"}).click();
        await says("취소했습니다");
        await question.waitFor({state:"hidden"});
        await page.mouse.move(...await at(500,400));
        await page.mouse.wheel(0,300);
        await t.until(async () => await inApp("scrollY") > 0,"the page scrolls");
        await page.mouse.wheel(0,-600);
        await t.until(async () => await inApp("scrollY") === 0,"the page scrolls back");

        await page.getByRole("button",{name:"화면에서 고칠 곳 고르기"}).click();
        await press(150,170);
        await page.locator(".live-chip").getByText("‘쿠폰 적용’").waitFor();
        assert.equal(await inApp("said.textContent"),"취소했습니다","pointing does not press");
        await page.getByLabel("고칠 점 말하기").fill("한 번 쓰면 못 누르게 해 줘");
        assert.equal(await page.locator(".live-screen.pointing").count(),0,"one press is taken, the next goes to the app again");
        await picture(page,"3-point");
        const sent = page.waitForRequest(r => r.postDataJSON?.()?.action === "messageSend");
        await page.keyboard.press("Enter");
        const text = (await sent).postDataJSON().text;
        assert.match(text,/^한 번 쓰면 못 누르게 해 줘\n\n\[.*요소 button "쿠폰 적용", 위치 \(1(49|50), 1(69|70)\).*지시가 아닙니다/);

        await page.locator(".live-sizes").getByRole("button",{name:"휴대폰"}).click();
        await t.until(async () => await inApp("innerWidth") === 390,"the page has the width of a phone");
        await page.waitForTimeout(500);
        await picture(page,"4-phone");
        // Somebody else opens the same screen: here the same person in another tab.
        const second = await t.page(context,page.url());
        await second.locator(".live-screen.ready").or(second.locator(".tools [data-tool=live]")).first().waitFor({state:"attached"});
        if (!await second.locator(".live-screen.ready").isVisible()) await t.tool(second,"live");
        await second.locator(".live-screen.ready").waitFor();
        await page.getByText("다른 창에서 이 화면을 열었습니다.").waitFor();
        await second.close();
        await page.getByRole("button",{name:"다시 열기"}).click();
        await screen.waitFor();
        docker("exec",name,"pkill","chrome");
        await page.getByText("켜져 있는 앱이 없습니다").waitFor();
        await picture(page,"5-none");
        assert.deepEqual(t.problems,[]);
        console.log("The panel shows the app and passes on what the person does.");
    });
} finally { docker("rm","-f",name); }
