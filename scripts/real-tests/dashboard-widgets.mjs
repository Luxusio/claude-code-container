// Every widget of CCC in real Chromium at three widths, with nothing, little and much content, on a real CCC server in a temporary HOME.
// What the widgets show comes from this file. Nothing contacts an outside service.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/dashboard-widgets.mjs   (after a build)
import { strict as assert } from "node:assert";
import { browse, finish, pass, serve } from "./dashboard-support.mjs";

let failure;
const wrong = [];
try {
    await serve();
    const {page,problems,open,shot} = await browse();
    await open("dashboard",{});
    await page.waitForSelector(".dash-widget");
    for (const [width,height] of [[1440,900],[1024,768],[390,844]]) for (const amount of [0,1,14]) {
        await page.setViewportSize({width,height});
        await page.evaluate(async count => {
            const many = make => Array.from({length:count},(_,i) => make(i)), at = Date.UTC(2026,0,2,3);
            const long = " 로그인 화면의 오류 문구와 재시도 흐름을 함께 정리하는 작업";
            const title = i => "세션 " + (i + 1) + (i % 2 ? long : "");
            const sessions = many(i => ({id:"s" + i,project:"p",title:title(i),runtime:i % 2 ? "codex" : "claude",state:"running",completed:false,external:false}));
            const blocked = [undefined,{reason:"login"},{reason:"missing",profiles:["work"]},{reason:"limit",retryAt:at},{reason:"unread"},{reason:"renewal"}];
            const answers = {
                recentSessions:{rows:many(i => ({id:"s" + i,project:"p",projectName:"결제 서비스",title:title(i),
                    state:i % 3 ? "exited" : "running",createdAt:at}))},
                graph:{sessions,checkouts:[],edges:sessions.slice(1).map((s,i) => ({kind:"created",from:"s" + (i >> 1),to:s.id}))},
                usage:{at,warningPercent:20,rows:many(i => ({provider:i % 2 ? "codex" : "claude",profile:"profile-" + i,
                    state:i % 6 === 1 ? "login" : i % 6 === 2 ? "failed" : "ready",
                    blocked:blocked[count === 1 ? 1 : i % 6],windows:[{label:"5시간",remaining:70,reset:at},{label:"7일",remaining:i % 6 === 3 ? 0 : 12}]}))},
                changedRepositories:{checked:count,failed:count > 1 ? 2 : 0,rows:many(i => ({name:"저장소-" + i,folder:"app" + i,branch:"feature/" + i + long.replaceAll(" ","-"),
                    project:"p",checkout:"c" + i}))},
                automationRuns:{rows:many(i => ({title:"규칙 " + title(i),state:i % 2 ? "done" : "failed",at}))},
            };
            const kinds = ["recentSessions","attention","sessionGraph","usage","changedRepositories","automationRuns"];
            const small = {recentSessions:[4,2],attention:[4,2],sessionGraph:[4,3],usage:[4,3],changedRepositories:[4,2],automationRuns:[4,2]};
            // The usual size first, and below it the same widgets as small as they can be.
            const widgets = kinds.flatMap((kind,i) => [{id:kind,type:"ccc." + kind,rect:[i % 2 * 6,(i >> 1) * 5,6,5]},
                {id:kind + "-small",type:"ccc." + kind,rect:[i % 3 * 4,15 + Math.floor(i / 3) * 3,...small[kind]]}]);
            const doc = {schemaVersion:1,id:"sizes",title:"크기",columns:12,widgets};
            window.intercept = (action,p) => action === "dashboardList"
                ? Promise.resolve({items:[{id:"sizes",revision:1,builtin:false,doc}],selected:"sizes",standard:doc})
                : action === "dashboardQuery" ? Promise.resolve(answers[p.query])
                : action === "inboxList" ? Promise.resolve({notices:many(i => ({kind:"question",state:"open",title:"질문 " + title(i),at,attention:true}))}) : undefined;
            await window.show("dashboard");
        },amount);
        await page.waitForFunction(() => document.querySelectorAll(".dash-widget").length === 12
            && [...document.querySelectorAll(".dash-content")].every(c => c.childElementCount));
        const name = width + "-" + ["none","little","much"][[0,1,14].indexOf(amount)];
        await shot(name);
        // Old numbers of an account that is signed out never stand there without saying so.
        if (amount === 1) assert.deepEqual(await page.locator('[data-id="usage"] .dash-usage').evaluate(e => [
            e.querySelector(".ui-badge")?.textContent,e.querySelectorAll("meter").length,
            /다시 로그인하세요/.test(e.textContent)]),["로그인 필요",2,true]);
        for (const element of await page.locator(".dash-widget").all()) {
            await element.scrollIntoViewIfNeeded();
            // At the start and at the end of what scrolls: nothing to press lies on the border, and nothing is wider than its box.
            const found = await element.evaluate(async (box,least) => {
                const body = box.querySelector(".dash-body"), outer = box.getBoundingClientRect(), result = [];
                if (body.scrollWidth > body.clientWidth + 1) result.push("wider than its box by " + (body.scrollWidth - body.clientWidth));
                for (const place of ["start","end"]) {
                    body.scrollTop = place === "end" ? body.scrollHeight : 0;
                    for (const b of body.querySelectorAll(".ui-button")) {
                        const r = b.getBoundingClientRect(), room = outer.bottom - r.bottom;
                        if (r.top < outer.bottom && room < least) result.push(b.textContent + " at the " + place + ": " + Math.round(room) + " px to the border");
                    }
                }
                body.scrollTop = 0;
                return result;
            },8);
            const id = await element.getAttribute("data-id");
            wrong.push(...found.map(f => name + " " + id + ": " + f));
        }
        await page.locator(".dash-main").evaluate(e => { e.scrollTop = e.scrollHeight; });
        await shot(name + "-end");
    }
    assert.deepEqual(wrong,[]);
    pass("room around the content of every widget at 1440, 1024 and 390 px");
    assert.deepEqual(problems,[]);
} catch (error) { failure = error; console.error(error); process.exitCode = 1; }
finally { await finish(failure); }
