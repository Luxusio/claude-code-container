// A CLI that asks something before it takes its first prompt, seen in the list of the page. The CLIs are stand-ins: they read keys, are silent
// until somebody answers, and run the real hook of CCC then. PW and BIN as in web-support.cjs.
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {join} = require("node:path");
const {sandbox} = require("./web-support.cjs");

const cli = asks => `
const {execFile}=require("node:child_process"),args=process.argv.slice(2);
const hooks=JSON.parse(args[args.indexOf("--settings")+1]).hooks;
const begin=()=>{for(const {hooks:list} of hooks.UserPromptSubmit)for(const {command} of list)execFile("/bin/sh",["-c",command],()=>{})
 .stdin.end(JSON.stringify({session_id:"${randomUUID()}",hook_event_name:"UserPromptSubmit",prompt:args.at(-1)}))};
process.stdin.setRawMode(true);process.stdout.write("\\x1b[?2004h");
setInterval(()=>{},1000);
${asks ? `process.stdout.write("Trust this folder?");process.stdin.once("data",()=>{process.stdout.write(" yes");begin()});` : "begin();"}`;

sandbox(async t => {
    t.program("claude",cli(true));
    const server = await t.serve(t.folder("shop")), project = (await server.api("projectList")).projects[0].id;
    // Here is no Docker, and asking an agent about that is a start with a first prompt.
    const given = async () => (await server.api("environmentRepair",{project,requestId:randomUUID()})).session;
    const plain = async () => (await server.api("sessionStart",{project,environment:"local",runtime:"claude",client:randomUUID(),requestId:randomUUID(),cols:100,rows:30})).id;
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1440,height:900}}), page = await t.page(context,server.url,{search:"shop"});
    const look = async id => (await page.locator(`.tree [data-key="s:${id}"] .dot`).getAttribute("class")).replace("dot ","");
    const until = (id, wanted) => t.until(async () => await look(id) === wanted,wanted,25000);
    const asked = await given(), empty = await plain();
    await page.locator(`.tree [data-key="s:${asked}"]`).waitFor();
    assert.equal(await look(asked),"running","nothing is claimed while it could still begin");
    await until(asked,"waiting");
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"first-question.png")});
    assert.equal(await look(empty),"running","without a prompt nothing is expected of it");
    console.log("PASS a CLI that asks before its first prompt waits for an answer");
    const client = randomUUID();
    await server.api("sessionClaim",{project,id:asked,client});
    await server.api("sessionInput",{project,id:asked,client,data:"\r"});
    await until(asked,"working");
    console.log("PASS after the answer it works");
    t.program("claude",cli(false));
    const begins = await given();
    await until(begins,"working");
    console.log("PASS one that begins at once never waits");
},{without:["docker","podman"]});
