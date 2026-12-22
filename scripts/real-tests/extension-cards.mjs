// What the cards and the dialog for adding do while something changes behind them, in the real page of a real server.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/extension-cards.mjs
import { strict as assert } from "node:assert";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";

const {sandbox,staysOpen} = createRequire(import.meta.url)("./web-support.cjs");

await sandbox(async t => {
    const one = t.folder("one"), probe = t.folder("probe"), good = `export function activate(c) {
        for (const key of ["a","b"]) c.register("settings",{key,title:"Secret " + key,type:"secret"}); }`;
    const publish = (version, {description = "예제", code = good, permissions = []} = {}) => {
        writeFileSync(join(probe,"main.mjs"),code);
        writeFileSync(join(probe,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.probe",name:"탐침",description,version,sdk:"1.0",main:"main.mjs",
            capabilities:["settings"],permissions}));
    };
    // Accepts a connection and says nothing, until the check cuts it.
    const sockets = new Set(), silent = createServer(socket => { sockets.add(socket.on("error",() => undefined)); }).listen(0,"127.0.0.1");
    await once(silent,"listening");
    const cut = async () => {
        await t.until(() => sockets.size,"the server asks the Git repository");
        for (const socket of sockets) socket.destroy();
        sockets.clear();
    };
    const failures = [];
    const part = async (name, work) => {
        try {
            await work();
            console.log("PASS " + name);
        } catch (error) {
            console.log("FAIL " + name + "\n" + error.message);
            failures.push(name);
        }
    };
    try {
        publish("1.0.0");
        const server = await t.serve(one), {browser} = await t.browser(), extension = "test.probe";
        const current = async () => (await server.api("extensionList")).extensions[0];
        const approve = async () => {
            const {waiting:{revision,permissions}} = await current();
            await server.api("extensionApprove",{extension,revision,permissions});
        };
        const active = async version => {
            const e = await current();
            return e.versions.find(v => v.revision === e.active)?.version === version;
        };
        await server.api("extensionConnect",{path:probe});
        await approve();
        for (const version of ["1.1.0","1.2.0"]) {
            publish(version);
            await t.until(() => active(version),version);
        }
        await server.api("extensionSettings",{extension,values:{},secrets:{a:"first",b:"second"}});
        const page = await t.page(await browser.newContext({viewport:{width:1280,height:1000}}),server.url + "#v/extensions");
        // Changes are read in their order, and starting an extension may take many seconds on a busy computer.
        page.setDefaultTimeout(30000);
        const card = page.locator(".ext article").filter({hasText:"탐침"}), button = name => card.getByRole("button",{name,exact:true});
        const dialog = page.locator("dialog");
        /** The label of the button with the focus, and the row it stands in. */
        const focused = () => page.evaluate(() => {
            const row = document.activeElement.closest(".ext-secret,.ui-row,.ext-card");
            return [document.activeElement.textContent,row?.querySelector("input")?.name ?? row?.textContent.slice(0,5)];
        });

        await part("focus stays on the button that acts on the same secret",async () => {
            const forget = card.locator(".ext-secret",{has:page.locator('[name="test.probe/b"]')}).getByRole("button",{name:"지우기"});
            await forget.focus();
            publish("1.2.0",{description:"다른 설명"});
            await card.getByText("다른 설명").waitFor();
            assert.deepEqual(await focused(),["지우기","test.probe/b"]);
            await page.keyboard.press("Enter");
            await t.until(async () => (await current()).settings.some(s => !s.saved),"one secret is gone");
            assert.deepEqual((await current()).settings.map(s => s.saved),[true,false]);
            await card.locator(".ext-secret").nth(1).waitFor({state:"detached"});
            assert.notEqual((await focused())[0],"지우기","no other secret gets the focus of the deleted one");
        });
        await part("focus stays on the button of the same version",async () => {
            await card.getByText(/^버전 \d+개$/).click();
            // Two copies are called 1.2.0. The row of 1.1.0 is neither the first nor the last with this button.
            await card.locator(".ui-row",{hasText:"1.1.0"}).getByRole("button",{name:"되돌리기"}).focus();
            const before = await focused();
            assert.deepEqual(before,["되돌리기","1.1.0"]);
            publish("1.3.0",{code:"broken("});
            await card.getByText("새 버전을 불러오지 못해 이전 버전을 계속 사용합니다").waitFor();
            assert.deepEqual(await focused(),before);
            const pack = card.locator(".ui-row",{hasText:"1.1.0"}).getByRole("button",{name:"파일로 저장"});
            await pack.focus();
            publish("1.4.0",{code:"broken again("});
            await t.until(async () => (await current()).versions[0].version === "1.4.0","the next failure");
            await card.locator(".ui-row",{hasText:"1.4.0"}).waitFor();
            assert.deepEqual(await focused(),["파일로 저장","1.1.0"]);
        });
        await part("focus does not move on to the approval of a version that just arrived",async () => {
            publish("2.0.0",{permissions:["project.read"]});
            await button("업데이트 적용").focus();
            publish("2.1.0",{permissions:["project.read","session.read"]});
            await card.getByText(/→ 2\.1\.0/).waitFor();
            assert.notEqual((await focused())[0],"업데이트 적용");
            await button("지금 버전 계속 사용").click();
            await card.locator(".ext-review").waitFor({state:"detached"});
        });

        await part("the review of an extension that is off says what is true",async () => {
            publish("1.2.0",{description:"다른 설명"});
            await t.until(async () => !(await current()).waiting && await active("1.2.0"),"the folder is back at 1.2.0");
            await server.api("extensionEnable",{extension,enabled:false});
            await server.api("extensionConnect",{path:probe});
            const review = card.locator(".ext-review");
            await review.getByText("전에 확인하고 실행한 버전입니다.").waitFor();
            const again = await review.textContent();
            for (const wrong of ["처음 실행합니다","계속 사용"]) assert(!again.includes(wrong),wrong);
            assert.equal(await card.getByText("(사용 중)").count(),0,"no version is in use");

            publish("9.0.0");
            await server.api("extensionConnect",{path:probe});
            await review.getByText("버전 1.2.0 → 9.0.0").waitFor();
            await review.getByText("지금 실행 중이 아닌 확장을 이 버전으로 켭니다.").waitFor();
            assert(!(await review.textContent()).includes("계속 사용"));
            await button("업데이트하지 않기").click();
            await review.waitFor({state:"detached"});
            assert.equal((await current()).state,"disabled");
            await server.api("extensionConnect",{path:probe});
            await button("업데이트 적용").click();
            await card.getByText("사용 중",{exact:true}).waitFor();
            assert(await active("9.0.0"));
        });

        const add = page.getByRole("button",{name:"확장 추가"}), url = "http://127.0.0.1:" + silent.address().port + "/x.git";
        const ask = async () => {
            await add.click();
            await dialog.getByRole("tab",{name:"Git 저장소"}).click();
            await dialog.locator("[name=url]").fill(url);
            await dialog.getByRole("button",{name:"추가",exact:true}).click();
        };
        const tab = name => dialog.getByRole("tab",{name}), chosen = () => dialog.getByRole("tab",{selected:true}).textContent();
        const reason = dialog.getByText("Git이 작업을 끝내지 못했습니다");
        await part("a failure stays at the place that was asked",async () => {
            await ask();
            await cut();
            await reason.waitFor();
            await tab("폴더").click();
            assert.equal(await dialog.locator(".ui-notice").count(),0,"the folder form does not show it");
            await tab("Git 저장소").click();
            await reason.waitFor();
            assert.equal(await dialog.locator("[name=url]").inputValue(),url);
            await dialog.getByRole("button",{name:"추가",exact:true}).click();
            await reason.waitFor({state:"detached"});
            await cut();
            await reason.waitFor();
        });
        if (await dialog.count()) await dialog.getByRole("button",{name:"취소"}).click();
        await part("a late failure leaves the field alone in which the user types",async () => {
            await ask();
            await tab("폴더").click();
            const path = dialog.locator("[name=path]");
            await path.pressSequentially("/Users/a");
            await cut();
            await dialog.getByText("'Git 저장소' 추가에 실패했습니다.").waitFor();
            await page.keyboard.type("bcd");
            assert.equal(await path.inputValue(),"/Users/abcd");
            assert.equal(await chosen(),"폴더");
            assert.equal(await reason.count(),0);
            await tab("Git 저장소").click();
            await reason.waitFor();
            await tab("폴더").click();
            assert.equal(await dialog.locator(".ui-notice").count(),0);
        });
        if (await dialog.count()) await dialog.getByRole("button",{name:"취소"}).click();
        await part("the dialog cannot be closed before a failure is known, and shows it",async () => {
            await ask();
            await staysOpen(page);
            await cut();
            await dialog.locator(".ui-notice").getByText(/Git이 작업을 끝내지 못했습니다/).waitFor();
            assert.equal(await dialog.locator("[name=url]").inputValue(),url);
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
        });
        await part("the dialog cannot be closed before an extension is added, and then closes by itself",async () => {
            const late = t.folder("late");
            writeFileSync(join(late,"main.mjs"),"export function activate() {}");
            writeFileSync(join(late,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.late",name:"늦은 확장",version:"1.0.0",sdk:"1.0",main:"main.mjs",
                capabilities:[],permissions:[]}));
            let release;
            const held = new Promise(done => { release = done; });
            await page.route("**/api",async route => {
                if (route.request().postDataJSON()?.action === "extensionConnect") await held;
                await route.continue();
            });
            await add.click();
            await dialog.locator("[name=path]").fill(late);
            await dialog.getByRole("button",{name:"추가",exact:true}).click();
            await staysOpen(page);
            assert(!(await server.api("extensionList")).extensions.some(e => e.id === "test.late"),"nothing is added yet");
            release();
            await dialog.waitFor({state:"detached"});
            await page.locator(".ext article",{hasText:"늦은 확장"}).waitFor();
        });
        assert.deepEqual(failures,[]);
    } finally {
        for (const socket of sockets) socket.destroy();
        silent.close();
    }
});
