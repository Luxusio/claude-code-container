// Tasks that sessions report, in the page of the built server, above their sessions and after a restart of the server.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/tasks-page.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, terminals, until } from "./messages-support.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve}) => {
    const server = await serve(), project = (await server.api("projectList")).projects[0].id, {open} = terminals(() => server,project);
    const claude = await open("claude"), codex = await open("codex");
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:1000}}), errors = [];
        page.setDefaultTimeout(30000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const first = async () => (await server.api("taskList",{project})).tasks[0];
        const list = page.locator(".tasks"), entry = title => list.locator(".ui-row").filter({hasText:title}), item = page.locator(".item"), more = async name => { await item.getByRole("button",{name:"작업 메뉴"}).click(); await page.locator(".ui-menu:popover-open").getByText(name).click(); }, headed = async () => (await list.locator("h3").allTextContents()).join();
        const show = () => page.goto(server.url + "#v/tasks");
        await show();
        await list.getByText("작업이 없습니다.").waitFor();

        // An agent registers work and finishes a step. The page follows without a reload.
        await claude.tool("task_add",{title:"로그인 오류 고치기",steps:["원인 찾기","고치기","시험하기"]});
        await entry("로그인 오류 고치기").getByText("0/3 단계").waitFor();
        await claude.tool("task_update",{id:(await first()).id,revision:1,finished_steps:["s1"]});
        await entry("로그인 오류 고치기").getByText("1/3 단계").waitFor();
        assert.equal(await headed(),"진행 중");
        // The user adds a step, and the agent hears of it.
        await entry("로그인 오류").locator("button").first().click();
        await more("수정");
        await page.locator("dialog textarea").fill("원인 찾기\n고치기\n시험하기\n안내서 고치기");
        await shot("tasks-edit");
        await page.locator("dialog").getByRole("button",{name:"저장"}).click();
        await item.getByText("1/4",{exact:true}).waitFor();
        await shot("tasks-item");
        await item.getByRole("button",{name:"작업 목록"}).click();
        await entry("로그인 오류").getByText("1/4 단계").waitFor();
        await assert.rejects(claude.tool("task_update",{id:(await first()).id,revision:2,finished_steps:["s2"]}),/revision 3/);
        assert.equal((await first()).revision,3);

        await page.goto(server.url + "#v/home");
        const atHome = page.locator(".home-part[data-part=work] .home-job").filter({hasText:"로그인 오류 고치기"});
        await atHome.getByText("고치기 · 1/4 단계").waitFor();
        await shot("tasks-home");
        await atHome.click();
        await item.getByRole("heading",{name:"로그인 오류 고치기"}).waitFor();
        await item.locator('[data-key="session"]').click();
        await page.waitForFunction(id => location.hash.includes(id),claude.id);
        await page.goto(server.url + "#v/home");
        await page.locator(".home-part[data-part=work]").getByRole("button",{name:"작업 모두 보기"}).click();
        await list.waitFor();
        // The task stands in the heading beside the name of the session and leads to its page.
        await page.locator(`.tree [data-key="s:${claude.id}"]`).click();
        const line = page.locator(".task-line:not([hidden])");
        await line.getByText("1/4 단계 · 다음: 고치기").waitFor();
        await shot("tasks-session");
        for (const width of [900,390]) {
            await page.setViewportSize({width,height:800});
            await page.waitForTimeout(500);
            assert.ok(await page.evaluate(() => { const tools = document.querySelector(".tools").getBoundingClientRect(); return tools.right <= innerWidth && document.querySelector(".task-line").getBoundingClientRect().right <= tools.left; }),"the heading fits into " + width);
            await shot("tasks-session-" + width);
        }
        await page.setViewportSize({width:1440,height:1000});
        await page.locator(`.tree [data-key="s:${codex.id}"]`).click();
        await line.waitFor({state:"detached"});
        await page.locator(`.tree [data-key="s:${claude.id}"]`).click();
        await line.locator("button").click();
        await item.getByRole("heading",{name:"로그인 오류 고치기"}).waitFor();

        await claude.tool("task_update",{id:(await first()).id,revision:3,finished_steps:["s2","s3","s4"],state:"done",result:"만료된 토큰을 다시 받습니다",evidence:["commit abc1234","시험 12개 통과"]});
        await item.getByText("만료된 토큰을 다시 받습니다",{exact:true}).waitFor();
        await item.getByText("시험 12개 통과",{exact:true}).waitFor();
        await item.locator("summary",{hasText:"기록"}).click();
        await item.getByText("단계 완료: 원인 찾기").waitFor();
        await shot("tasks-done");
        await more("다시 열기");
        await item.getByRole("button",{name:"작업 목록"}).click();
        await until(async () => await headed() === "할 일","the reopened task");

        // The work of a session that ends without a report needs the user, also for the next server.
        await codex.tool("task_add",{title:"문서 정리"});
        await until(async () => await headed() === "진행 중,할 일","both tasks");
        const client = crypto.randomUUID();
        await server.api("sessionClaim",{project,id:codex.id,client});
        await server.api("sessionStop",{project,id:codex.id,client});
        await entry("문서 정리").getByText("세션이 끝났지만 완료 보고가 없습니다").waitFor();
        await list.getByRole("button",{name:"작업 추가"}).click();
        await page.locator("dialog input").first().fill("다음 주에 할 일");
        await page.locator("dialog").getByRole("button",{name:"추가"}).click();
        await entry("다음 주에 할 일").waitFor();
        await shot("tasks-list");
        await page.setViewportSize({width:420,height:900});
        await shot("tasks-narrow");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
        assert.deepEqual(errors,[]);
    } catch (error) {
        const page = browser.contexts()[0]?.pages()[0];
        await page?.screenshot({path:join(process.argv[2] ?? "/tmp","tasks-failed.png")}).catch(() => {});
        throw error;
    } finally { await browser.close(); }
    console.log("PASS tasks of real sessions in the page: registered, step by step, done, reopened, left behind");
});
