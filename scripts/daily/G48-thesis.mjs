// G48: somebody who has never heard of CCC, Git or a terminal writes a thesis. A friend installed the program. Claude helps with chapter three and
// makes a picture of the survey. One day later the text of the day before has to come back, by the ways that the page offers to such a person.
import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanUp, engine } from "./containers.mjs";
import { delay, task, until } from "./kit.mjs";

const packed = text => Buffer.concat([Buffer.from([0x50,0x4b,3,4,0,0,0xff,0xfe,0,0]),Buffer.from(text)]);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
const third = "3장 연구 방법.docx", picture = "설문 도표.png", texts = ["3장을 읽기 쉽게 고친 글","3장을 아주 다르게 다시 쓴 글"];
let rewritten = 0;
// Real documents are no text, so Claude writes them with a command.
const put = (use, name, bytes) => [use("Bash",{command:`echo ${bytes.toString("base64")} | base64 -d > "${name}"`,description:name + " 저장하기"})];
const answers = ({text, results, use}) => results.length ? "다 했습니다. 폴더에 저장했습니다. " + (results.some(r => /error/i.test(r)) ? results.join() : "") : /도표/.test(text) ? put(use,picture,png) : /3장/.test(text) ? put(use,third,packed(texts[rewritten++])) : undefined;

await task("G48","논문을 쓰는 사람의 첫날과 어제 글",async t => {
    const info = engine === "docker" ? spawnSync(engine,["info","--format","{{.OSType}}"],{encoding:"utf8",windowsHide:true}) : undefined, inContainer = info?.status === 0 && info.stdout.startsWith("linux");
    const folder = t.folder("문서/석사 논문"), at = name => join(folder,name), read = name => readFileSync(at(name));
    for (const name of ["1장 서론.docx","2장 이론.docx",third]) writeFileSync(at(name),packed(name));
    writeFileSync(at("설문 결과.csv"),"\uFEFF문항,그렇다,보통,아니다\r\n수업이 쉽다,21,12,7\r\n"); writeFileSync(at("교실 사진.png"),png);
    // The friend signed in to Claude. Nobody has told it anything about this folder.
    t.settleClaude(join(t.home,"다른 곳"));
    mkdirSync(join(t.home,".ccc/profiles/default"),{recursive:true}); cpSync(join(t.home,".claude.json"),join(t.home,".ccc/profiles/default/claude.json"));
    try {
        const server = await t.serve(), {open} = await t.browser(), page = await open(server.url);
        const seen = (text, more) => page.getByText(text,more).filter({visible:true}).first(), sees = (text, more, timeout = 10000) => seen(text,more).waitFor({timeout});
        const press = name => page.getByRole("button",{name,exact:true}).filter({visible:true}).first().click();
        const home = () => page.locator(".tree .project",{hasText:"석사 논문"}).click();
        const main = page.getByLabel("메인 대화",{exact:true}).first(), field = main.getByRole("textbox").first(), done = main.getByText("다 했습니다."), say = async text => { await field.click(); await page.keyboard.type(text); await page.keyboard.press("Enter"); };
        await t.step("the folder is found with the mouse",async () => {
            for (const name of ["문서","석사 논문"]) await page.getByText(name,{exact:true}).filter({visible:true}).first().click();
            await sees("안에 다른 폴더가 없습니다."); await press("석사 논문에서 시작"); await field.waitFor(); await t.picture(page,"1-project");
        });
        const answer = main.getByRole("button",{name:"터미널에서 답하기"});
        await t.step("the first request comes to a question of Claude, and the way there does not go away again",async () => {
            await say("3장을 다듬어 줘. 읽기 쉽게 고쳐 줘");
            if (!inContainer) await main.getByRole("button",{name:/^이 컴퓨터에서 실행/}).click({timeout:30000});
            // The first container of a computer is made here, and that alone may take a minute.
            await answer.waitFor({timeout:inContainer ? 180000 : 90000}); await t.picture(page,"2-question");
            const away = []; for (const from = Date.now(); Date.now() < from + 7000; await delay(50)) if (!await answer.isVisible()) away.push(Date.now() - from);
            assert.deepEqual(away,[],"the button went away");
        });
        await t.step("Enter alone means no. The page says so, and the same words go once more",async () => {
            await answer.click(); await t.sees(page,"Yes, I trust this folder"); await page.keyboard.press("Enter"); await sees(/오류로 종료됨/); await t.picture(page,"3-no");
            await home(); await sees("답하기 전에 프로그램이 끝났습니다"); await main.getByRole("button",{name:"다시 보내기",exact:true}).click();
            await answer.click({timeout:60000});
        });
        await t.step("the questions are answered, and chapter three is written",async () => {
            for (const question of ["Yes, I trust this folder",...(inContainer ? ["Yes, I accept"] : [])]) { await t.sees(page,question); await t.picture(page,"4-asked"); await page.keyboard.press("ArrowDown"); await t.sees(page,"❯ " + question,undefined,5000); await page.keyboard.press("Enter"); }
            await until(async () => !(await t.screen(page)).includes("enter to confirm"),"the questions are gone",10000); await home();
            if (!inContainer) await main.getByRole("button",{name:"허락",exact:true}).click();
            await done.first().waitFor(); assert.deepEqual(read(third),packed(texts[0])); await t.picture(page,"5-chapter");
        });
        await t.step("the survey becomes a picture, and the page says where to open that",async () => {
            await say("설문 결과로 도표를 만들어 줘"); if (!inContainer) await main.getByRole("button",{name:"허락",exact:true}).click();
            await until(async () => existsSync(at(picture)) && await done.count() === 2,"the picture"); assert.deepEqual(read(picture),png);
            await press("파일"); await page.locator(`.files [data-path="${picture}"]`).click(); await sees("그 파일을 만든 프로그램에서 여세요"); await t.picture(page,"6-picture"); await page.locator('[data-tab="session"]').click();
        });
        const changed = () => page.getByRole("listbox",{name:"변경된 파일"}).filter({visible:true}).getByRole("option").filter({hasText:third}), dialog = page.locator("dialog[open]");
        const back = async () => { await changed().hover(); await changed().getByRole("button",{name:"이 파일의 변경 되돌리기"}).click(); };
        const save = async words => { await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").filter({visible:true}).fill(words); await press("변경 저장"); await until(() => t.git(folder,"log","--all","-1","--format=%s") === words,"it is saved",10000); };
        await t.step("the changes are recorded. Before anything was saved, going back says what to do first",async () => {
            await page.getByRole("button",{name:/^변경(?:: |$)/}).filter({visible:true}).first().click(); await press("변경 기록 시작"); await seen(/작업 중인 변경 6개/).click();
            await back(); await dialog.getByText("먼저 변경을 모두 저장(커밋)하세요").waitFor(); await t.picture(page,"7-too-early");
            await dialog.getByRole("button",{name:"닫기",exact:true}).click(); assert.deepEqual(read(third),packed(texts[0])); await save("오늘까지 쓴 글");
        });
        const rewrite = async () => { rewritten = 1; const before = await done.count(); await say("3장을 더 쉽게 다시 써 줘"); if (!inContainer) await main.getByRole("button",{name:"허락",exact:true}).click(); await until(async () => await done.count() > before,"it is written again"); assert.deepEqual(read(third),packed(texts[1])); };
        await t.step("a text that is worse goes away, and comes back when it is wanted after all",async () => {
            await rewrite(); await seen(/작업 중인 변경 1개/).click(); await back(); await sees("파일을 바뀌기 전으로 되돌렸습니다."); assert.deepEqual(read(third),packed(texts[0])); await t.picture(page,"8-back");
            await press("되돌린 변경 다시 가져오기"); await until(() => read(third).equals(packed(texts[1])),"the new text",10000); await seen(/작업 중인 변경 1개/).click(); await save("3장 다시 씀");
        });
        await t.step("the text of the day before: the tempting entry loses nothing and names the right one, which brings it",async () => {
            await press("Git 전체 보기"); const day = page.getByRole("option").filter({hasText:"오늘까지 쓴 글",visible:true}).first(), entry = name => page.getByRole("menuitem",{name,exact:true}).click();
            await day.click({button:"right"}); await entry("이 커밋 되돌리기 (revert)"); await dialog.getByText("‘만든 뒤 전환’을 켜세요").waitFor(); await t.picture(page,"9-revert"); await dialog.getByRole("button",{name:"닫기",exact:true}).click();
            await day.click({button:"right"}); await entry("여기서 새 브랜치"); await t.picture(page,"10-branch"); await dialog.getByRole("textbox").first().fill("어제-글"); await dialog.getByLabel("만든 뒤 전환").check(); await dialog.getByRole("button",{name:"만들기",exact:true}).click(); await dialog.waitFor({state:"detached"});
            await until(() => read(third).equals(packed(texts[0])),"the text of the day before",10000); await t.picture(page,"11-yesterday");
            for (const name of ["1장 서론.docx","2장 이론.docx"]) assert.deepEqual(read(name),packed(name));
        });
        await server.stop();
    } finally { if (inContainer) cleanUp(t.home); }
},{claude:answers});
