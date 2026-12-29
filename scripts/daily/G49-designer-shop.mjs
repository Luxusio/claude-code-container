// G49: a designer who never saw CCC, knows no Git and no servers, makes a page of the pictures in a folder: sees it, says with a picture what is wrong, keeps two versions
// and finds the files that a friend is to get. Only the mouse, and the keyboard for words. Docker is off.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

// A picture of one dot is enough: the page has to show it, not to be beautiful.
const dot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==","base64");
const photos = ["가게 앞.png","컵 파랑.png"], colors = {파란:"rgb(70, 105, 156)",초록:"rgb(47, 107, 79)",빨간:"rgb(168, 56, 47)"};
const pageOf = color => `<!doctype html><meta charset="utf-8"><title>민지네 그릇 가게</title><header style="background:${color}"><h1>민지네 그릇 가게</h1></header>${photos.map(p => `<img src="${p}" width="200">`).join("")}\n`;
let folder, server;
/** What a Claude does with these words. */
function answers({text,results,use}) {
    const port = /열림 (\d+)/.exec(results.join())?.[1];
    if (results.length) return port ? "http://127.0.0.1:" + port + " 에서 볼 수 있습니다." : "다 됐습니다. 파일 이름은 index.html 입니다.";
    if (text.includes("보여 줘")) return [use("Bash",{command:`node "${server}" & sleep 2; cat "${server}.txt"`,description:"가게 페이지 열기"})];
    const color = Object.keys(colors).find(c => text.includes(c + "색으로")) ?? (text.includes("홈페이지") ? "파란" : undefined);
    return color && [use("Write",{file_path:join(folder,"index.html"),content:pageOf(colors[color])})];
}

await task("G49","디자이너가 사진으로 가게 페이지 만들기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    folder = t.folder("가게 사진"); server = join(t.home,"serve.cjs").replaceAll("\\","/");
    for (const name of photos) writeFileSync(join(folder,name),dot);
    writeFileSync(server,`const fs=require("fs"),path=require("path");const s=require("http").createServer((q,r)=>{const f=path.join(${JSON.stringify(folder)},decodeURI(q.url)==="/"?"index.html":decodeURI(q.url));fs.readFile(f,(e,d)=>{r.writeHead(e?404:200,{"content-type":f.endsWith("html")?"text/html":"image/png","cache-control":"no-store"});r.end(d)})}).listen(0,"127.0.0.1",()=>fs.writeFileSync(__filename+".txt","열림 "+s.address().port))`);
    t.settleClaude(folder);
    // Her Claude changes files without asking. The questions about that have tasks of their own.
    writeFileSync(join(t.home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"acceptEdits",allow:["Bash"]}}));
    const ccc = await t.serve(), {context,open} = await t.browser(), page = await open(ccc.url);
    const talk = page.getByRole("log",{name:"대화"}).first(), field = page.getByPlaceholder("가게 사진에 말하기");
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.getByRole("button",{name:"보내기",exact:true}).filter({visible:true}).first().click(); };
    const made = color => until(() => existsSync(join(folder,"index.html")) && readFileSync(join(folder,"index.html"),"utf8").includes(colors[color]),color + " page");
    const tool = name => page.locator("nav.tools").getByRole("button",{name,exact:false}).first().click();

    await t.step("the first screen: the folder with the pictures is chosen",async () => {
        await page.getByRole("button",{name:"가게 사진",exact:true}).click();
        await page.getByRole("button",{name:"가게 사진에서 시작"}).click();
        await field.waitFor(); await t.picture(page,"1-project");
    });
    await t.step("she asks for a page, and it is made",async () => {
        await say("이 폴더에 있는 사진으로 우리 가게 홈페이지를 만들어 줘");
        await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click({timeout:10000});
        await made("파란"); await talk.getByText("파일 이름은 index.html 입니다.").waitFor(); await t.picture(page,"2-made");
    });
    await t.step("'앱 화면' says where the page can be seen, not to choose a session that is nowhere",async () => {
        await tool(/^더보기/); await page.getByRole("button",{name:"앱 화면",exact:true}).filter({visible:true}).first().click();
        await page.getByText("컨테이너에서 실행하는 세션의 앱만 볼 수 있습니다.").waitFor({timeout:10000});
        assert.equal(await page.getByText("세션을 선택하세요.").filter({visible:true}).count(),0); await t.picture(page,"3-app");
    });
    const shop = await t.step("she asks to see it, and the link in the answer opens the page with her pictures",async () => {
        await say("만든 페이지를 보여 줘");
        const [opened] = await Promise.all([context.waitForEvent("page"),talk.getByRole("link",{name:/127\.0\.0\.1/}).click()]);
        await opened.waitForLoadState(); assert.equal(await opened.title(),"민지네 그릇 가게");
        assert.equal(await opened.evaluate(() => [...document.images].every(i => i.naturalWidth > 0)),true);
        await page.bringToFront(); return opened;
    });
    /** She looks at the other tab, and comes back. */
    const color = async () => { await shop.bringToFront(); await shop.reload(); const now = await shop.locator("header").evaluate(e => getComputedStyle(e).backgroundColor); await page.bringToFront(); return now; };
    await t.step("she shows with a picture what she does not like, and it is changed",async () => {
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"),page.getByRole("button",{name:/첨부/}).filter({visible:true}).first().click()]);
        await chooser.setFiles({name:"위쪽.png",mimeType:"image/png",buffer:await shop.screenshot()});
        await page.getByText("위쪽.png").first().waitFor(); await say("그림의 위쪽이 마음에 안 들어. 초록색으로 바꿔 줘");
        await made("초록"); assert.equal(await color(),colors.초록); await t.picture(page,"4-changed");
    });
    const keep = async name => {
        await page.getByText(/^작업 중인 변경 \d+개/).click(); await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").click();
        await page.keyboard.insertText(name); await page.getByRole("button",{name:"변경 저장"}).click(); await page.getByText("작업 중인 변경 없음").waitFor({timeout:10000});
    };
    await t.step("she keeps this version, without a word of Git",async () => {
        await tool(/^변경/); await page.getByRole("button",{name:"변경 기록 시작"}).click(); await keep("초록 버전"); await t.picture(page,"5-kept");
    });
    await t.step("a second version is made and kept",async () => { await say("이번에는 빨간색으로도 만들어 줘"); await made("빨간"); await keep("빨간 버전"); assert.equal(await color(),colors.빨간); });
    await t.step("both versions lie side by side in two folders",async () => {
        await page.getByRole("button",{name:"Git 전체 보기"}).click(); await page.getByText("초록 버전").first().click({button:"right"});
        await page.getByText("새 작업 사본에서 열기").click(); await page.locator("dialog[open] button[type=submit]").click();
        await page.getByText("작업 사본을 만들고 프로젝트에 연결했습니다.").waitFor(); await t.picture(page,"6-two");
        const id = t.git(folder,"rev-parse","--short=8","HEAD~1");
        assert.ok(readFileSync(join(folder + "--" + id,"index.html"),"utf8").includes(colors.초록)); assert.ok(existsSync(join(folder + "--" + id,photos[0])));
        await page.getByRole("button",{name:"간단히"}).click();
    });
    await t.step("a picture in the list of files: the page says which program opens it, and leads to the folder",async () => {
        await tool(/^파일/); await page.getByText(photos[1],{exact:true}).filter({visible:true}).last().click();
        await page.getByText("사진은 그 파일을 만든 프로그램에서 여세요.").waitFor({timeout:10000});
        await page.getByRole("button",{name:"폴더 열기"}).filter({visible:true}).first().waitFor(); await t.picture(page,"7-files");
    });
    await t.step("the server ends with Ctrl+C",() => ccc.stop());
},{claude:answers});
