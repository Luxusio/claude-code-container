// G50: the first hour of somebody who comes from another AI editor and was only told to type `ccc`. A Java service with 400 files, a half finished change and a failing test: find out why,
// see every change before it stays, use an own terminal beside it, stop the AI, take back one of its changes and commit under the own name. First in the terminal, then on the page.
// Java and Gradle are stand-ins: `gradlew` fails as long as the mistake is in the file.
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settled } from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";
import { delay, task, until, windows } from "./kit.mjs";

const at = "src/main/java/shop/order/", mistake = "percent / 10;", right = "percent / 100;";
const files = {"build.gradle":"plugins { id 'java' }\ndependencies { testImplementation 'org.junit.jupiter:junit-jupiter:5.10.2' }\n",".gitignore":"build/\n.gradle/\n",
    [at + "Discount.java"]:"package shop.order;\n\npublic class Discount {\n    public static int apply(int price, int percent) {\n        return price - price * percent / 100;\n    }\n}\n",
    [at + "OrderService.java"]:"package shop.order;\n\npublic class OrderService {\n    public int total(int price, int count) {\n        return price * count;\n    }\n}\n",
    gradlew:`#!/bin/sh\nif grep -q "${mistake}" ${at}Discount.java; then echo "DiscountTest > tenPercent() FAILED"; echo "    expected: <900> but was: <0>"; echo "BUILD FAILED in 1s"; exit 1; fi\necho "BUILD SUCCESSFUL in 1s"\n`};
for (let i = 0; i < 400; i++) files[`src/main/java/shop/m${i % 20}/Item${i}.java`] = `package shop.m${i % 20};\n\npublic class Item${i} {\n    public int value() { return ${i}; }\n}\n`;

let folder;
/** The AI fixes the mistake, and changes two more files that nobody asked for. */
function answer({request,use}) {
    if (!request.tools?.length) return undefined;
    const words = m => typeof m.content === "string" ? m.content : m.content.filter(b => b.type === "text").map(b => b.text).join("\n"), known = /테스트가 왜 실패|전체를 정리|커밋해 줘/;
    const from = request.messages.findLastIndex(m => m.role === "user" && known.test(words(m)));
    if (from < 0) return undefined;
    const text = t => ({type:"text",text:t}), edit = (file, old_string, new_string) => [use("Edit",{file_path:folder + "/" + file,old_string,new_string})];
    const turns = request.messages.slice(from).filter(m => m.role === "assistant" && Array.isArray(m.content) && m.content.some(b => b.type === "tool_use")).length;
    const plan = {
        "테스트가 왜 실패":[[text("먼저 테스트를 돌려 보겠습니다."),use("Bash",{command:"./gradlew test",description:"테스트 실행"})],
            [at + "Discount.java",at + "OrderService.java","build.gradle"].map((file,i) => use("Read",{file_path:folder + "/" + file},i)),
            edit(at + "Discount.java",mistake,right),edit(at + "OrderService.java","return price * count;","return Math.multiplyExact(price, count);"),edit("build.gradle","5.10.2","5.11.0"),[text("10으로 나누고 있었습니다. 고쳤습니다.")]],
        "전체를 정리":[[text("모든 파일을 정리하겠습니다."),use("Bash",{command:"sleep 60 && touch 정리함",description:"모든 파일 정리"})],[text("정리했습니다.")]],
        "커밋해 줘":[[use("Bash",{command:"git add src && git commit -m '할인 계산 고침'",description:"커밋"})],[text("커밋했습니다.")]],
    }[known.exec(words(request.messages[from]))[0]];
    return plan[Math.min(turns,plan.length - 1)];
}

await task("G50","처음 온 백엔드 개발자의 한 시간",async t => {
    if (windows) return t.skip("the first hour","gradlew is a script of a Unix shell here");
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("order-service",{git:true,files}), read = file => readFileSync(join(project,file),"utf8"), git = (...args) => t.git(project,...args), changed = () => git("status","--short","-uall").split("\n").filter(Boolean).map(l => l.trim().split(/\s+/)[1]).sort();
    /** Everything as it was before the AI came: the own change is half finished, and its test fails. */
    const begin = () => {
        git("checkout","-q","-f","-B","feature/discount","main"); git("clean","-fdq"); chmodSync(join(project,"gradlew"),0o755);
        writeFileSync(join(project,at,"Discount.java"),read(at + "Discount.java").replace(right,mistake).replace("    public static","    // 쿠폰 할인: 진행 중\n    public static")); writeFileSync(join(project,at,"Coupon.java"),"package shop.order;\n\n// 할 일: 쿠폰\n");
    };
    chmodSync(join(project,"gradlew"),0o755); git("commit","-qam","gradlew 실행 권한"); git("config","--global","user.name","김자바"); git("config","--global","user.email","java@example.com"); begin();
    const own = t.terminal(project,{cols:120}), test = async () => (await own.run("./gradlew test")).code;
    try {
        if (engine === "none") t.skip("ccc in the terminal","DAILY_ENGINE is none");
        else {
            const w = t.terminal(project,{cols:120,rows:50}), tail = () => w.screen().split("\n").slice(-45).join("\n"), shows = (what, ms = 20000) => until(() => what.test(tail()),"terminal shows " + what,ms), yes = async () => { await delay(400); w.enter(); };
            await t.step("ccc asks about the tools of the project, and says what it wrote",async () => {
                assert.equal(await test(),1); w.enter("ccc"); await w.sees("[Y/n]",20000); w.enter(); await w.sees("Created: ",10000); assert.ok(existsSync(join(project,"mise.toml")));
                // The CLI asks for a sign-in and for the theme here. Nobody can sign in to a stand-in, so it ends, or the user ends it.
                await until(() => containers(t.home)[0]?.state === "running","the container",180000); await delay(1000); w.interrupt(); await until(async () => /\$ *$/.test(w.screen()) || (w.interrupt(), await delay(700), false),"the shell is back",60000);
            });
            const name = containers(t.home)[0].name, profile = join(t.home,".ccc/profiles/default/claude.json"); folder = "/project/" + name.replace(/^ccc-/,"");
            writeFileSync(profile,JSON.stringify({...existsSync(profile) && readFileSync(profile,"utf8").trim() ? JSON.parse(readFileSync(profile,"utf8")) : {},...settled(folder)}));
            await t.step("whoever refuses the mode without questions is back in the shell",async () => {
                w.enter("clear; ccc"); await shows(/Yes, I accept/,120000); await yes(); await shows(/\$ *$/); assert.equal((await w.run("echo $?")).code,0);
            });
            await t.step("with the mode that asks, every change is shown before it stays",async () => {
                w.enter("clear; ccc claude --permission-mode default"); await shows(/Make auto mode|for shortcuts/,120000);
                if (/Make auto mode/.test(tail())) { await delay(800); w.type("\x1b[B"); await yes(); await shows(/for shortcuts/); }
                await delay(1500); w.type("테스트가 왜 실패하는지 찾아서 고쳐 줘"); await yes(); await shows(/Do you want to proceed/); await yes();
                await shows(/edit to Discount\.java/); assert.ok(read(at + "Discount.java").includes(mistake)); await shows(/percent \/ 100/,3000); await yes();
                await shows(/edit to OrderService\.java/); await yes(); await shows(/edit to build\.gradle/); assert.ok(!read("build.gradle").includes("5.11.0")); await yes(); await shows(/고쳤습니다/);
                assert.ok(read(at + "Discount.java").includes("쿠폰 할인: 진행 중"),"the own change is still there");
            });
            await t.step("the own terminal beside it sees the changes, and takes one back",async () => {
                assert.equal(await test(),0); await own.run("git checkout build.gradle"); assert.deepEqual(changed(),["mise.toml",at + "Coupon.java",at + "Discount.java",at + "OrderService.java"].sort());
            });
            await t.step("Esc stops what goes the wrong way",async () => {
                w.type("전체를 정리해 줘"); await yes(); await shows(/Do you want to proceed/); await yes(); await shows(/esc to interrupt/); await delay(1500); w.type("\x1b"); await shows(/Interrupted/,5000);
            });
            await t.step("a commit has the name of the user",async () => {
                w.type("커밋해 줘"); await yes(); await shows(/Do you want to proceed|커밋했습니다/); if (!/커밋했습니다/.test(tail())) await yes(); await shows(/커밋했습니다/);
                assert.equal(git("log","-1","--format=%an <%ae> %s"),"김자바 <java@example.com> 할인 계산 고침"); assert.ok(!existsSync(join(project,"정리함")));
                await delay(500); w.enter("/exit"); await until(() => containers(t.home).every(c => c.state === "exited"),"the container stops",30000); w.close();
            });
        }
        begin(); t.settleClaude(project);
        const server = await t.step("ccc agent serve shows an address",() => t.serve(project)), {open} = await t.browser(), page = await open(server.url), button = name => page.getByRole("button",{name}).filter({visible:true}).first();
        await page.getByPlaceholder("order-service에 말하기").waitFor(); await t.picture(page,"1-page");
        if (engine !== "none") {
            await t.also("of all that was typed the page lists the one conversation, and no empty ones",async () => {
                await page.getByText("테스트가 왜 실패하는지 찾아서 고쳐 줘").first().waitFor(); await delay(2000);
                assert.equal(await page.getByText(/^Claude \d+$/).filter({visible:true}).count(),0); assert.equal(await page.getByText("마지막 답: 커밋했습니다.").count(),1);
            });
            await t.also("the first words wait for the container, and a start that takes long leads to its terminal",async () => {
                await page.getByPlaceholder("order-service에 말하기").click(); await page.keyboard.insertText("테스트가 왜 실패하는지 알려 줘"); await page.keyboard.press("Enter");
                const waits = button("터미널에서 답하기"); let before = "", since = Date.now(), slow = false;
                for (const end = Date.now() + 120000; !await waits.isVisible(); await delay(200)) {
                    const now = await page.evaluate(() => document.querySelector("main").innerText);
                    if (now !== before) { before = now; since = Date.now(); }
                    if (now.includes("아직 시작하는 중입니다") && !slow) { slow = true; assert.ok(await button("터미널 열기").isVisible()); await t.picture(page,"2-slow"); }
                    assert.ok(slow || Date.now() - since < 12000,"12 s without a change: " + now); assert.ok(Date.now() < end,"it never asks");
                }
                if (!slow) t.note("the container started within 10 s, so nothing had to be said about it");
            });
            await t.also("whoever refuses there as well keeps the words, and can see why",async () => {
                await button("터미널에서 답하기").click(); await t.sees(page,"No, exit"); await page.locator(".xterm:visible").click(); await page.keyboard.press("Enter"); await page.getByText("오류로 종료됨").first().waitFor();
                await page.locator(".tree .project",{hasText:"order-service"}).click(); await page.getByText("답하기 전에 프로그램이 끝났습니다").waitFor(); for (const name of ["까닭 보기","다시 보내기"]) await button(name).waitFor();
                await t.picture(page,"3-refused"); await button("지우기").click();
            });
        }
        folder = project;
        await t.step("a thread on this computer asks before every change, and one is refused",async () => {
            await t.session(page,"order-service","claude"); await delay(5000);
            if (await button("터미널에서 답하기").isVisible()) { await button("터미널에서 답하기").click(); await t.sees(page,"Make auto mode"); await page.locator(".xterm:visible").click(); await delay(500); await page.keyboard.press("ArrowDown"); await delay(400); await page.keyboard.press("Enter"); await t.sees(page,"manual mode on"); await button("대화로 보기").click(); }
            await page.locator(".term:visible").getByLabel("세션에 할 말").click(); await page.keyboard.insertText("테스트가 왜 실패하는지 찾아서 고쳐 줘"); await page.keyboard.press("Enter");
            const main = page.locator("main"), allow = async what => { await main.getByText(what).filter({visible:true}).last().waitFor(); await button("허락").click(); };
            await allow("./gradlew test"); await main.getByText(right).first().waitFor(); await t.picture(page,"4-change"); assert.ok(read(at + "Discount.java").includes(mistake)); await allow(right); await allow(/multiplyExact/);
            await main.getByText("5.11.0").first().waitFor(); await button("거절").click(); await main.getByText("고쳤습니다",{exact:false}).last().waitFor(); assert.ok(!read("build.gradle").includes("5.11.0")); assert.equal(await test(),0);
        });
        await t.step("멈추기 stops it",async () => {
            await page.locator(".term:visible").getByLabel("세션에 할 말").click(); await page.keyboard.insertText("전체를 정리해 줘"); await page.keyboard.press("Enter"); await button("허락").click(); await delay(1500); await button("멈추기").click(); await page.getByText("멈췄습니다").waitFor({timeout:8000});
        });
        await t.step("one change is taken back, the wrong one comes back, and the rest is committed under the own name",async () => {
            await page.getByRole("button",{name:/^변경/}).filter({visible:true}).first().click(); await page.getByText(/작업 중인 변경 \d개/).first().click();
            const undo = "이 파일의 변경 되돌리기", back = async file => { const name = page.getByText(file,{exact:true}).filter({visible:true}).first(); await name.hover(); await name.locator(`xpath=ancestor::*[.//button[@aria-label="${undo}"]][1]`).getByRole("button",{name:undo}).click(); await page.getByText(new RegExp(file.replace(".","\\.") + " 파일을 바뀌기 전으로 되돌렸습니다")).waitFor(); };
            await back("Discount.java"); assert.ok(!read(at + "Discount.java").includes("진행 중")); await button("되돌린 변경 다시 가져오기").click(); await until(() => read(at + "Discount.java").includes("진행 중"),"the own change is back",8000); assert.ok(read(at + "Discount.java").includes(right));
            await delay(800); await back("OrderService.java"); assert.deepEqual(changed(),[at + "Coupon.java",at + "Discount.java"]);
            await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").fill("할인 계산 고침"); await button("변경 저장").click(); await page.getByText("변경을 이 컴퓨터에 저장했습니다.").waitFor(); await t.picture(page,"5-committed");
            assert.equal(git("log","-1","--format=%an <%ae> %s"),"김자바 <java@example.com> 할인 계산 고침"); assert.deepEqual(changed(),[]);
        });
        await server.stop();
    } finally { if (engine !== "none") t.after(() => cleanUp(t.home)); }
},{claude:answer});
