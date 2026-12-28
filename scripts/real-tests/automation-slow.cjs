// The automation panel inside the real page of a built server, in a temporary HOME: answers that fail or come late, and documents
// and code that are wrong. Every part runs, also after another one failed.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const { pickFrom } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const step = (id, type, input = {}, more = {}) => ({id,type,input,...more});
const manual = {type:"manual",settings:{}};
sandbox(async t => {
    const server = await t.serve(t.folder("app"));
    const project = (await server.api("projectList")).projects[0].id;
    const make = (name, steps) => server.api("automationCreate",{requestId:crypto.randomUUID(),name,project,draft:{trigger:manual,steps,limit:3}});
    const read = ({id}) => server.api("automationRead",{rule:id});
    async function run(rule) {
        let {revision,unread} = await read(rule);
        if (unread.length) ({revision} = await server.api("automationReview",{rule:rule.id,hashes:unread.map(u => u.hash)}));
        await server.api("automationActivate",{rule:rule.id,revision});
        await server.api("automationStart",{rule:rule.id,requestId:crypto.randomUUID()});
        await t.until(async () => (await server.api("automationRuns",{rule:rule.id})).runs.some(r => r.endedAt || r.status === "failed"),"run of " + rule.id);
    }
    const first = await make("첫째",[step("note","transform",{text:"안녕"})]), second = await make("둘째",[step("note","transform",{text:"안녕"})]);
    const throwing = await make("던지기",[step("code","code",{},{code:"export default async function () { throw new Error('boom 42'); }",grants:[]})]);
    await run(first);
    await run(throwing);
    const korean = await make("한글 오류",[step("code","code",{},{code:"export default async function () { throw new Error('잔액이 부족합니다'); }",grants:[]})]);
    await run(korean);
    // Has a field for JSON in the form.
    const schema = await make("형식",[step("code","code",{},{code:"export default async function () { return {}; }",grants:[]})]);

    await make("검토",[step("code","code",{},{code:"export default async function () { return {n:1}; }",grants:[]})]);

    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:860}});
    const page = await t.page(context,server.url);
    page.setDefaultTimeout(12000);
    const main = page.locator(".auto-main"), body = page.locator(".auto-body"), runs = page.locator(".auto-runs button");
    const limit = page.getByLabel("동시 실행 수"), dialog = page.locator("dialog");
    const press = name => page.getByRole("button",{name,exact:true}).click();
    const tab = name => page.getByRole("tab",{name,exact:true}).click();
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"slow-" + name + ".png")}) : undefined;
    const defects = async () => assert.equal(await page.locator(".ui-notice.defect").count(),0,"no error of CCC");
    /** The form, the code and the preview stand behind one button. */
    async function advanced() {
        // Every rule opens in blocks, also one that was open in the form.
        await page.locator(".auto-flow").waitFor();
        const more = page.getByRole("button",{name:"고급",exact:true});
        await more.click();
    }
    async function rule(name) {
        // Beside a rule in blocks there is no list.
        const back = page.getByRole("button",{name:"← 자동화 목록"}), found = page.locator(".auto-rule",{hasText:name});
        await found.or(back).filter({visible:true}).first().waitFor();
        if (!await found.isVisible()) await back.click();
        await found.click();
        await page.locator(".auto-flow").waitFor();
        await t.until(async () => await page.getByLabel("자동화 이름").inputValue().catch(() => "") === name,"rule " + name);
        await advanced();
        await limit.waitFor();
    }
    /** Answers the next request of this kind late or not at all. */
    async function next(action, handle) {
        let used = false;
        await page.route("**/api",route => {
            if (used || route.request().postDataJSON()?.action !== action) return route.fallback();
            used = true;
            return handle(route);
        });
    }
    const late = time => async route => { await t.delay(time); await route.fallback(); };
    const name = page.getByLabel("자동화 이름"), source = page.locator(".auto-code.whole .cm-content");
    const chosen = () => page.locator('.auto-main [role="tab"][aria-selected="true"]').textContent();
    /** Goes on typing at the end of the whole document. */
    async function append(text) {
        await source.click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(text);
    }
    const keeps = async text => assert.ok((await source.textContent()).includes(text),"the editor still shows " + text);
    const cut = route => route.abort("connectionreset");
    /** The server does it at once. Its answer comes late, or never. */
    const lateAnswer = time => async route => {
        const response = await route.fetch();
        await t.delay(time);
        await route.fulfill({response});
    };
    const lostAnswer = async route => {
        await route.fetch();
        await route.abort("connectionreset");
    };
    const waiting = main.getByText("이 자동화의 앞선 요청이 끝난 뒤 다시 누르세요.",{exact:false});
    const byName = async name => {
        const found = (await server.api("automationList")).rules.find(r => r.name === name);
        return found && read(found);
    };
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    /** Types into the example while answers arrive, and checks that every key got there. */
    async function typeExample() {
        const sample = page.getByLabel("예시 이벤트 내용");
        await sample.fill("");
        await sample.pressSequentially(alphabet,{delay:60});
        assert.deepEqual([await chosen(),await sample.inputValue()],["미리보기",alphabet]);
    }
    const parts = {
        "a run that could not be loaded says so and leads back": async () => {
            await rule("첫째");
            await tab("실행 기록");
            await next("automationRun",cut);
            await runs.first().click();
            await body.locator(".ui-notice").waitFor();
            await shot("failed-run");
            await tab("실행 기록");
            await runs.first().waitFor();
            await next("automationRun",cut);
            await runs.first().click();
            await body.locator(".ui-notice").waitFor();
            await press("← 목록");
            await runs.first().waitFor();
        },
        "the list comes back although a run is still being read": async () => {
            await rule("첫째");
            await tab("실행 기록");
            await runs.first().waitFor();
            await next("automationRun",late(1000));
            await runs.first().click();
            await t.delay(200);
            await tab("실행 기록");
            await runs.first().waitFor();
            await t.delay(1200);
            assert.equal(await runs.count(),1,"the late run does not replace the list");
        },
        "the tab of the runs leads from a run to the list": async () => {
            await rule("첫째");
            await tab("실행 기록");
            await runs.first().click();
            await main.getByText("이벤트 내용과 실행 ID").waitFor();
            await tab("실행 기록");
            await runs.first().waitFor();
        },
        "an import works while a rule is still opening": async () => {
            await next("automationChoices",late(1000));
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await t.delay(400);
            await press("← 자동화 목록"); await press("가져오기");
            await t.delay(1200);
            await page.getByLabel("가져올 내용").click();
            await main.getByRole("heading",{name:"자동화 가져오기"}).waitFor();
        },
        "an import without the days of its schedule can be corrected in the form": async () => {
            const days = {type:"schedule",settings:{time:"09:00",zone:"Asia/Seoul",missed:"once"}};
            await press("가져오기");
            const open = async value => { await page.getByLabel("가져올 내용").fill(JSON.stringify(value)); await press("열기"); };
            await open({trigger:manual,when:{},steps:[],limit:3});
            await main.getByText("자동화 문서가 아닙니다.",{exact:false}).waitFor();
            await open({trigger:days,steps:[],limit:3});
            await page.locator("[data-block=when] .auto-face").click();
            await page.getByLabel("월",{exact:true}).check();
            await defects();
            await shot("days");
        },
        "a program that throws is not called a mistake in the form": async () => {
            await rule("던지기");
            await tab("실행 기록");
            await runs.first().click();
            await main.getByText("TypeScript 코드가 오류로 끝났습니다.",{exact:false}).waitFor();
            await main.locator("pre").getByText("boom 42",{exact:true}).first().waitFor();
            await shot("thrown");
        },
        "a program that throws in Korean is not called a mistake in the form either": async () => {
            await rule("한글 오류");
            await tab("실행 기록");
            await runs.first().click();
            await main.getByText("TypeScript 코드가 오류로 끝났습니다.",{exact:false}).waitFor();
            await main.locator("pre").getByText("잔액이 부족합니다",{exact:true}).first().waitFor();
            assert.equal(await main.getByText("입력을 확인하세요").count(),0);
            assert.ok(!(await main.locator(".ui-notice").first().textContent()).includes("잔액이"),"the words of the program stand apart");
            await shot("thrown-korean");
        },
        "an incomplete document survives the answer of a save": async () => {
            await rule("첫째");
            await tab("전체 코드");
            await append(" ");
            await source.press("ControlOrMeta+a");
            await page.keyboard.insertText(JSON.stringify({trigger:manual,steps:[step("note","transform",{text:"안녕"})],limit:9}));
            await next("automationSave",late(1000));
            await press("저장");
            await t.delay(200);
            await append(" UNFINISHED");
            await t.until(async () => (await read(first)).definition.limit === 9,"the save");
            await t.delay(600);
            await keeps("UNFINISHED");
        },
        "an incomplete document is neither saved, applied nor left without a question": async () => {
            await rule("첫째");
            const {revision} = await read(first);
            await tab("전체 코드");
            await append(" UNFINISHED");
            for (const action of ["저장","적용하고 켜기"]) {
                await press(action);
                await page.locator(".auto-top .ui-notice.input").getByText("JSON",{exact:false}).waitFor();
                await t.delay(500);
                await keeps("UNFINISHED");
            }
            assert.equal((await read(first)).revision,revision);
            await shot("unfinished");
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await dialog.getByText("저장하지 않은 변경을 버릴까요?").waitFor();
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            await tab("실행 기록");
            await runs.first().waitFor();
            await tab("전체 코드");
            await keeps("UNFINISHED");
            await main.getByText("자동화 문서의 JSON을 확인하세요.",{exact:false}).waitFor();
            await tab("화면 편집");
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            assert.equal(await chosen(),"전체 코드");
            await keeps("UNFINISHED");
            await tab("화면 편집");
            await dialog.getByRole("button",{name:"버리기"}).click();
            await limit.waitFor();
            await press("저장");
            await t.until(async () => (await read(first)).revision > revision,"a save after the text was given up");
        },
        "an incomplete output format in the form is not lost": async () => {
            await rule("형식");
            await main.locator("summary",{hasText:"출력 형식"}).click();
            const output = page.getByLabel("출력 형식",{exact:true});
            await output.fill('{"type":');
            await press("저장");
            await page.locator(".auto-top .ui-notice.input").getByText("출력 형식",{exact:false}).waitFor();
            await t.delay(500);
            assert.equal(await output.inputValue(),'{"type":');
            await tab("미리보기");
            await tab("화면 편집");
            assert.equal(await output.inputValue(),'{"type":');
            assert.ok(await output.isVisible(),"the field with the mistake is open");
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            await output.fill('{"type":"object"}');
            await press("저장");
            await t.until(async () => (await read(schema)).definition.steps[0].output?.type === "object","the save of the format");
        },
        "the switch works after the name was typed during a save": async () => {
            await rule("첫째");
            await limit.fill("5");
            await next("automationSave",late(1000));
            await press("저장");
            await t.delay(200);
            await name.fill("");
            await name.pressSequentially("첫째 규칙",{delay:20});
            await page.keyboard.press("ArrowLeft");
            await t.until(async () => (await read(first)).definition.limit === 5,"the save");
            await main.getByText("적용 전 변경 있음",{exact:false}).waitFor();
            assert.deepEqual(await name.evaluate(e => [e.value,e === document.activeElement,e.selectionStart]),["첫째 규칙",true,4]);
            const on = main.getByLabel("켜짐",{exact:true});
            await on.click();
            await t.until(async () => !(await read(first)).enabled,"the switch");
            await t.delay(300);
            await press("저장");
            await t.until(async () => (await read(first)).name === "첫째 규칙","the save after the switch");
            await name.fill("첫째");
            await t.delay(300);
            await press("저장");
            await t.until(async () => (await read(first)).name === "첫째","the old name");
        },
        "a new rule that is named during its first save gets its menu": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await name.waitFor();
            await next("automationCreate",late(1000));
            await press("저장");
            await t.delay(200);
            await name.fill("새 이름");
            await page.getByLabel("자동화 메뉴").waitFor();
            await main.getByText("아직 적용하지 않았습니다.").waitFor();
            assert.equal(await name.inputValue(),"새 이름");
        },
        "what is typed during a save is not lost": async () => {
            await rule("첫째");
            await limit.fill("4");
            await next("automationSave",late(1000));
            await press("저장");
            await t.delay(200);
            await limit.fill("7");
            await t.until(async () => (await read(first)).definition.limit === 4,"the first save");
            await t.delay(500);
            assert.deepEqual([(await read(first)).definition.limit,await limit.inputValue()],[4,"7"]);
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await dialog.getByText("저장하지 않은 변경을 버릴까요?").waitFor();
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            await press("저장");
            await t.until(async () => (await read(first)).definition.limit === 7,"the second save");
        },
        "what is typed while a rule is applied is not lost": async () => {
            await rule("둘째");
            await limit.fill("4");
            await next("automationActivate",late(1000));
            await press("적용하고 켜기");
            await t.until(async () => (await read(second)).definition.limit === 4,"the save");
            await t.delay(300);
            await limit.fill("7");
            await main.getByText("적용한 버전 1").waitFor();
            assert.deepEqual([(await read(second)).definition.limit,await limit.inputValue()],[4,"7"]);
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 7,"the save after it was applied");
        },
        "a rule that is applied does not take the place of another one": async () => {
            await rule("둘째");
            const {active = 0} = await read(second);
            await limit.fill("5");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 5,"the save");
            await t.delay(300);
            await next("automationActivate",late(1000));
            await press("적용하고 켜기");
            await t.delay(200);
            await rule("첫째");
            await t.until(async () => (await read(second)).active === active + 1,"the second version");
            await t.delay(500);
            assert.equal(await page.getByLabel("자동화 이름").inputValue(),"첫째");
        },
        "a rule that is applied does not hold back one that is still being read": async () => {
            await rule("둘째");
            const {active = 0} = await read(second);
            await limit.fill("6");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 6,"the save");
            await t.delay(300);
            await next("automationActivate",late(800));
            await press("적용하고 켜기");
            await t.delay(300);
            await next("automationRead",late(1500));
            await page.locator(".auto-rule",{hasText:"던지기"}).click();
            await t.until(async () => (await read(second)).active === active + 1,"the new version");
            await advanced();
            await t.until(async () => await name.inputValue() === "던지기","the chosen rule");
            await t.delay(500);
            assert.equal(await name.inputValue(),"던지기");
        },
        "an update of the runs does not hold back a rule that is still being read": async () => {
            await rule("첫째");
            if (!(await read(first)).enabled) await run(first);
            await tab("실행 기록");
            await runs.first().waitFor();
            await next("automationRead",late(1500));
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await server.api("automationStart",{rule:first.id,requestId:crypto.randomUUID()});
            await t.until(async () => await name.inputValue() === "둘째","the chosen rule");
            await advanced(); await limit.waitFor();
        },
        "a rule that cannot be read leaves the one on screen usable": async () => {
            await rule("첫째");
            await next("automationRead",cut);
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await page.locator(".auto-main:not([inert])").waitFor();
            await t.delay(500);
            assert.equal(await name.inputValue(),"첫째");
            await limit.fill("8");
            await tab("미리보기");
        },
        "a rule that is applied leaves the chosen tab open": async () => {
            await rule("둘째");
            const {active = 0} = await read(second);
            await limit.fill("9");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 9,"the save");
            await t.delay(300);
            await next("automationActivate",late(1000));
            await press("적용하고 켜기");
            await t.delay(200);
            await tab("실행 기록");
            await t.until(async () => (await read(second)).active === active + 1,"the new version");
            await main.getByText("적용한 버전 " + (active + 1),{exact:true}).waitFor();
            await t.delay(500);
            assert.equal(await chosen(),"실행 기록");
        },
        "a click on the rule that is being applied shows it as it is afterwards": async () => {
            await rule("둘째");
            const {active = 0} = await read(second);
            await limit.fill("10");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 10,"the save");
            await main.getByText("적용 전 변경 있음",{exact:false}).waitFor();
            await next("automationActivate",late(1500));
            await press("적용하고 켜기");
            await t.delay(400);
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await t.until(async () => (await read(second)).active === active + 1,"the new version");
            await advanced();
            await main.getByText("적용한 버전 " + (active + 1),{exact:true}).waitFor();
            await page.locator(".auto-main:not([inert])").waitFor();
            assert.equal(await main.getByLabel("켜짐",{exact:true}).isChecked(),true);
            await limit.fill("11");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 11,"a save afterwards");
        },
        "a click on the rule that is being saved shows what was saved": async () => {
            await rule("둘째");
            await limit.fill("12");
            await next("automationSave",late(1200));
            await press("저장");
            await t.delay(300);
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await dialog.getByRole("button",{name:"버리기"}).click();
            await t.until(async () => (await read(second)).definition.limit === 12,"the save");
            await page.locator(".auto-main:not([inert])").waitFor();
            await advanced(); await t.until(async () => await limit.inputValue() === "12","the saved number");
            await limit.fill("13");
            await press("저장");
            await t.until(async () => (await read(second)).definition.limit === 13,"a save afterwards");
        },
        "an incomplete output format does not disappear in the whole document": async () => {
            await rule("형식");
            await main.locator("summary",{hasText:"출력 형식"}).click();
            const output = page.getByLabel("출력 형식",{exact:true}), text = '{"type":"object","properties":{';
            await output.fill(text);
            await tab("전체 코드");
            await dialog.getByText("출력 형식",{exact:false}).waitFor();
            await dialog.getByRole("button",{name:"취소"}).click();
            await dialog.waitFor({state:"detached"});
            assert.deepEqual([await chosen(),await output.inputValue()],["화면 편집",text]);
            await tab("실행 기록");
            await tab("전체 코드");
            await dialog.getByRole("button",{name:"버리기"}).click();
            await append(" ");
            await tab("화면 편집");
            await limit.waitFor();
            assert.notEqual(await output.inputValue(),text);
        },
        "the answer of a save leaves the example alone that is being typed": async () => {
            await rule("첫째");
            await limit.fill("14");
            await next("automationSave",late(1000));
            await press("저장");
            await tab("미리보기");
            const sample = page.getByLabel("예시 이벤트 내용"), text = "abcdefghijklmnopqrstuvwxyz0123456789";
            await sample.fill("");
            await sample.pressSequentially(text,{delay:60});
            await t.until(async () => (await read(first)).definition.limit === 14,"the save");
            assert.equal(await sample.inputValue(),text);
        },
        "the answer of a save leaves the field alone where the user is": async () => {
            await rule("첫째");
            await limit.fill("15");
            await next("automationSave",late(600));
            await press("저장");
            await name.click();
            await limit.click();
            const {revision} = await read(first);
            await t.until(async () => (await read(first)).revision > revision,"the save");
            await t.delay(500);
            await page.keyboard.press("End");
            await page.keyboard.type("0");
            assert.equal(await limit.inputValue(),"150");
        },
        "a new webhook gets its address without a new form": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await pickFrom(page.getByLabel("시작 조건"),"webhook");
            await name.fill("주소");
            await limit.click();
            await press("저장");
            await main.getByRole("button",{name:"비밀 값 만들기"}).click();
            const secret = main.locator(".ui-code code",{hasText:"Bearer"});
            await secret.waitFor();
            await limit.fill("4");
            await press("저장");
            await t.until(async () => (await server.api("automationList")).rules.length > 5,"the new rule");
            await t.delay(500);
            assert.equal(await secret.isVisible(),true,"the secret is shown only once, so a save does not take it away");
        },
        "a question about a rule never opens over another one": async () => {
            await rule("형식");
            const {active = 0} = await read(schema);
            await next("automationRead",late(1500));
            await press("적용하고 켜기");
            await t.delay(300);
            await page.locator(".auto-rule",{hasText:"첫째"}).click();
            await t.until(async () => await name.inputValue() === "첫째","the other rule");
            await page.getByText("‘형식’",{exact:false}).first().waitFor();
            assert.equal(await dialog.count(),0);
            assert.equal((await read(schema)).active ?? 0,active);
            await rule("형식");
            await press("적용하고 켜기");
            await dialog.getByText("‘형식’",{exact:false}).waitFor();
            await dialog.getByRole("button",{name:"검토함"}).click();
            await t.until(async () => (await read(schema)).active === active + 1,"the reviewed rule");
        },
        "a question about a rule never opens over another page": async () => {
            await rule("검토");
            await next("automationRead",late(1200));
            await press("적용하고 켜기");
            await t.delay(300);
            await page.evaluate(() => { location.hash = "#v/dashboard"; });
            await page.getByText("‘검토’",{exact:false}).first().waitFor();
            assert.equal(await dialog.count(),0);
        },
        "a click on a new rule that is still being applied shows it as it is afterwards": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await name.fill("처음 적용");
            await pickFrom(page.getByLabel("단계 추가"),"transform");
            await next("automationCreate",lateAnswer(2500));
            await next("automationActivate",late(800));
            await press("적용하고 켜기");
            // The list has it before the page knows which one it made.
            await page.locator(".auto-rule",{hasText:"처음 적용"}).click();
            await dialog.getByRole("button",{name:"버리기"}).click();
            await advanced(); await main.getByText("적용한 버전 1",{exact:true}).waitFor();
            await page.locator(".auto-main:not([inert])").waitFor();
            assert.equal(await main.getByLabel("켜짐",{exact:true}).isChecked(),true);
            await limit.fill("8");
            await press("저장");
            await t.until(async () => (await byName("처음 적용")).definition.limit === 8,"a save afterwards");
        },
        "another rule opens at once while a new one is being created": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await name.fill("느린 새 규칙");
            await next("automationCreate",lateAnswer(3000));
            await press("저장");
            await page.locator(".auto-rule",{hasText:"둘째"}).click();
            await dialog.getByRole("button",{name:"버리기"}).click();
            await t.until(async () => await name.inputValue() === "둘째","the other rule",2000);
            await t.delay(3000);
            assert.equal(await name.inputValue(),"둘째");
        },
        "a new rule whose first answer was lost is saved as it is now": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await name.fill("잃은 답");
            await next("automationCreate",lostAnswer);
            await press("저장");
            await page.getByText("처리됐는지 확인하지 못했습니다").first().waitFor();
            await limit.fill("9");
            // One click, as soon as the page has found the server again.
            await page.locator("footer .line[hidden]").waitFor({state:"attached"});
            await press("저장");
            await t.until(async () => (await byName("잃은 답")).definition.limit === 9,"the present text",3000);
            await main.getByText("아직 적용하지 않았습니다.").waitFor();
            assert.equal((await server.api("automationList")).rules.filter(r => r.name === "잃은 답").length,1);
        },
        "a new rule whose first answer was lost can be opened from the list during the second attempt": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await name.fill("두 번째 시도");
            await pickFrom(page.getByLabel("단계 추가"),"transform");
            await next("automationCreate",lostAnswer);
            await press("저장");
            await page.getByText("처리됐는지 확인하지 못했습니다").first().waitFor();
            await page.locator(".auto-rule",{hasText:"두 번째 시도"}).waitFor();
            await page.locator("footer .line[hidden]").waitFor({state:"attached"});
            await next("automationCreate",late(2500));
            await next("automationActivate",late(800));
            await press("적용하고 켜기");
            await t.delay(300);
            await page.locator(".auto-rule",{hasText:"두 번째 시도"}).click();
            await dialog.getByRole("button",{name:"버리기"}).click();
            await advanced(); await main.getByText("적용한 버전 1",{exact:true}).waitFor();
            assert.equal(await main.getByLabel("켜짐",{exact:true}).isChecked(),true);
            await page.locator(".auto-main:not([inert])").waitFor();
            await limit.fill("7");
            await press("저장");
            await t.until(async () => (await byName("두 번째 시도")).definition.limit === 7,"a later save is not refused");
            assert.equal((await server.api("automationList")).rules.filter(r => r.name === "두 번째 시도").length,1);
        },
        "a deleted rule says nothing about its new secret": async () => {
            await server.api("automationCreate",{requestId:crypto.randomUUID(),name:"지울 비밀",project,
                draft:{trigger:{type:"webhook",settings:{}},steps:[],limit:3}});
            await rule("지울 비밀");
            await next("automationWebhook",lateAnswer(300));
            await press("비밀 값 만들기");
            await tab("미리보기");
            await t.delay(1000);
            await page.getByLabel("자동화 메뉴").click();
            await page.getByRole("menuitem",{name:"삭제"}).click();
            await dialog.getByRole("button",{name:"삭제"}).click();
            await page.locator(".auto-rule",{hasText:"지울 비밀"}).waitFor({state:"detached"});
            await t.delay(300);
            assert.equal(await page.locator(".ui-toast").count(),0);
        },
        "a change goes on and is told after the page was left": async () => {
            await rule("둘째");
            await limit.fill("14");
            await next("automationSave",late(1200));
            await press("저장");
            await page.evaluate(() => { location.hash = "#v/inbox"; });
            await page.locator("#status").getByText("‘둘째’ 자동화: 저장했습니다.").waitFor();
            assert.equal((await read(second)).definition.limit,14);
            await page.evaluate(() => { location.hash = "#v/automation"; });
            await rule("둘째");
            await limit.fill("15");
            await next("automationSave",async route => {
                await t.delay(1200);
                await lostAnswer(route);
            });
            await press("저장");
            await page.evaluate(() => { location.hash = "#v/inbox"; });
            await page.locator(".ui-toast",{hasText:"‘둘째’ 자동화:"}).waitFor();
        },
        "a save does not hold up another rule": async () => {
            await rule("둘째");
            await limit.fill("16");
            await next("automationSave",late(2500));
            await press("저장");
            await page.locator(".auto-rule",{hasText:"첫째"}).click();
            await dialog.getByRole("button",{name:"버리기"}).click();
            await t.until(async () => await name.inputValue() === "첫째","the other rule"); await advanced();
            await limit.fill("12");
            await press("저장");
            await t.until(async () => (await read(first)).definition.limit === 12,"the save of the other rule",1500);
            assert.notEqual((await read(second)).definition.limit,16,"the first save still runs");
            await t.until(async () => (await read(second)).definition.limit === 16,"the first save");
        },
        "a second button of the same rule says that it has to wait": async () => {
            await rule("첫째");
            await limit.fill("13");
            await next("automationSave",late(1200));
            await press("저장");
            await main.getByRole("button",{name:"적용하고 켜기"}).click();
            await waiting.waitFor();
            await shot("waiting");
            await t.until(async () => (await read(first)).definition.limit === 13,"the save");
            await waiting.waitFor({state:"detached"});
        },
        "problems that arrive while the user types elsewhere do not change the view": async () => {
            const wrong = await make("문제",[step("note","gone/step")]);
            await rule("문제");
            await limit.fill("4");
            await next("automationSave",late(1200));
            await press("적용하고 켜기");
            await tab("미리보기");
            await typeExample();
            assert.equal((await read(wrong)).definition.limit,4);
            await main.getByText("먼저 고칠 문제가 있습니다.").waitFor();
            await shot("problems-elsewhere");
            await press("블록에서 보기");
            await page.locator(".auto-flow").waitFor();
            await body.locator(".ui-notice.input").first().waitFor();
            // Whoever does nothing meanwhile is led there.
            await advanced(); await tab("미리보기");
            await press("적용하고 켜기");
            await main.getByText("표시된 문제를 먼저 고치세요.").waitFor();
            assert.equal(await page.locator(".auto-flow").count(),1);
        },
        "a start by hand does not take the view away from somebody who types": async () => {
            await rule("첫째");
            if (!(await read(first)).enabled) await run(first);
            await rule("둘째");
            await rule("첫째");
            await tab("미리보기");
            await next("automationStart",late(1000));
            await press("직접 시작");
            await dialog.getByRole("button",{name:"실행",exact:true}).click();
            await dialog.waitFor({state:"detached"});
            await typeExample();
            await press("실행 보기");
            await main.getByText("이벤트 내용과 실행 ID").waitFor();
        },
        "the question names every output format that gets lost": async () => {
            const code = "export default async function () { return {}; }";
            await make("두 형식",[step("one","code",{},{code,grants:[]}),step("two","code",{},{code,grants:[]})]);
            await rule("두 형식");
            for (const summary of await main.locator("summary",{hasText:"출력 형식"}).all()) await summary.click();
            const outputs = page.getByLabel("출력 형식",{exact:true});
            await outputs.nth(0).fill('{"type":"one');
            await outputs.nth(1).fill('{"type":"two');
            await tab("전체 코드");
            await dialog.getByText("단계 one, two의 출력 형식",{exact:false}).waitFor();
            await dialog.getByRole("button",{name:"취소"}).click();
        },
        "a secret that arrives after a change of the tab is shown there, and one of a rule that was left is not lost silently": async () => {
            const hook = await server.api("automationCreate",{requestId:crypto.randomUUID(),name:"늦은 비밀",project,
                draft:{trigger:{type:"webhook",settings:{}},steps:[],limit:3}});
            const secret = main.locator(".ui-code code",{hasText:"Bearer"}), untold = page.locator(".ui-toast",{hasText:"비밀 값을 표시하지 못했습니다"});
            await rule("늦은 비밀");
            await next("automationWebhook",lateAnswer(800));
            await press("비밀 값 만들기");
            await tab("미리보기");
            await t.delay(1300);
            await tab("화면 편집");
            await secret.waitFor();
            await shot("late-secret");
            // The same rule once more.
            await page.locator(".auto-rule",{hasText:"늦은 비밀"}).click();
            await page.locator(".auto-main:not([inert])").waitFor();
            await t.delay(300);
            assert.equal(await secret.count(),1);
            await rule("첫째");
            assert.equal(await untold.count(),0,"it was shown");
            await rule("늦은 비밀");
            assert.equal(await secret.count(),0,"it left with the rule");
            await next("automationWebhook",lateAnswer(1500));
            await press("비밀 값 다시 만들기");
            await dialog.getByRole("button",{name:"다시 만들기"}).click();
            await rule("첫째");
            await untold.getByText("늦은 비밀",{exact:false}).waitFor();
            await shot("untold-secret");
            assert.equal((await read(hook)).webhook.ready,true);
        },
        "a slow request about one run does not hold up another one, and its failure names its run": async () => {
            const asking = await make("질문",[step("ask","ask",{question:"계속할까요?"})]);
            const {revision} = await read(asking);
            await server.api("automationActivate",{rule:asking.id,revision});
            for (let i = 0; i < 2; i++) await server.api("automationStart",{rule:asking.id,requestId:crypto.randomUUID()});
            await rule("질문");
            await tab("실행 기록");
            await runs.nth(1).waitFor();
            await next("automationPause",async route => { await t.delay(2500); await route.abort("connectionreset"); });
            await runs.nth(0).click();
            await press("일시정지");
            await press("← 목록");
            await runs.nth(1).click();
            await press("일시정지");
            await main.getByRole("button",{name:"계속",exact:true}).waitFor({timeout:1500});
            await page.locator(".ui-toast",{hasText:"‘질문’ 실행:"}).waitFor();
            await main.getByRole("button",{name:"계속",exact:true}).waitFor();
        },
        "the number of permissions follows the boxes": async () => {
            await press("새 자동화"); await press("빈 자동화로 직접 만들기"); await advanced();
            await pickFrom(page.getByLabel("단계 추가"),"code");
            const allowed = page.locator("summary",{hasText:"허용한 작업"});
            await allowed.click();
            const box = page.locator(".auto-grants input").first();
            await box.check();
            assert.equal(await allowed.textContent(),"허용한 작업 1개");
            await box.uncheck();
            assert.equal(await allowed.textContent(),"허용한 작업 0개");
        },
    };
    const failed = [];
    // Env ONLY: a part of the names, to repeat some of them. SHARE: `2/3` is the second third, to run them side by side.
    const [mine,all] = (process.env.SHARE ?? "1/1").split("/").map(Number);
    for (const [name,part] of Object.entries(parts).filter(([name],i) => name.includes(process.env.ONLY ?? "") && i % all === mine - 1)) {
        // A new page, so that what one part left behind does not decide about the next one.
        await page.unrouteAll({behavior:"ignoreErrors"});
        await page.goto("about:blank");
        await page.goto(server.url);
        await page.evaluate(() => { location.hash = "#v/automation"; });
        await page.locator(".auto-rule").first().waitFor();
        try { await part(); console.log("ok   " + name); }
        catch (error) {
            failed.push(name);
            await shot("failed");
            console.log("FAIL " + name + ": " + error.message.split("\n").slice(0,4).join(" "));
        }
    }
    assert.deepEqual(failed,[]);
    console.log("PASS automation with late answers and wrong documents");
});
