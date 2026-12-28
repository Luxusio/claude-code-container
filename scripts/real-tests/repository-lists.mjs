// Every list of CCC gives an entry up although the thing behind it outside is gone, damaged or does not answer.
// Real server, terminal owner, shell, Git and plugin process from a built checkout, in a temporary HOME. No Docker and no provider CLI.
//   PW=<playwright-core> node scripts/real-tests/repository-lists.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { trialHome } from "./trial-home.cjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
await sandbox(async t => {
    const work = t.folder("work"), second = t.folder("second"), client = randomUUID();
    const {api} = await t.serve(work);
    const project = async () => (await api("projectList",{archived:true})).projects[0];
    const {id} = await project();
    const sessions = async () => (await api("sessionList",{project:id})).sessions;
    const ended = async session => (await sessions()).find(s => s.id === session)?.state === "exited";

    // A checkout whose repository is damaged, with a session that ended in it. Then its folder is gone.
    execFileSync("/usr/bin/git",["init","-q",second],{env:{...trialHome(t.home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"}});
    rmSync(join(second,".git/HEAD"));
    const {checkouts} = await api("checkoutConnect",{project:id,path:second}).then(project), {id:checkout} = checkouts.find(c => c.path === second);
    const place = {environment:"local",runtime:"shell",client,cols:80,rows:24};
    const session = await api("sessionStart",{project:id,checkout,...place,requestId:randomUUID()});
    await api("sessionStop",{project:id,id:session.id,client});
    await t.until(() => ended(session.id),"end of the session");
    rmSync(second,{recursive:true});
    await api("sessionForget",{project:id,id:session.id});
    assert.deepEqual(await sessions(),[]);
    console.log("ok  a session leaves the list although its folder is gone");
    await api("checkoutDisconnect",{project:id,checkout});
    assert.equal((await project()).checkouts.length,1);
    console.log("ok  a checkout leaves the list although its folder is gone and nothing answers for its container");

    // A plugin whose source is gone, and one whose code no longer loads.
    for (const damage of ["gone","broken"]) {
        const source = join(t.home,"plugin-" + damage);
        cpSync("packages/plugin-sdk/example",source,{recursive:true});
        const plugin = "notes", {waiting} = (await api("pluginConnect",{path:source})).plugins.find(p => p.id === plugin);
        await api("pluginApprove",{plugin,revision:waiting.revision,permissions:waiting.permissions});
        if (damage === "gone") rmSync(source,{recursive:true});
        else writeFileSync(join(source,"main.mjs"),"this is no code");
        await api("pluginRemove",{plugin});
        assert.deepEqual((await api("pluginList")).plugins,[]);
        assert.equal(existsSync(source),damage === "broken");
        console.log("ok  a plugin leaves the list although its source is " + damage);
    }

    // A connection whose service does not answer, with a token, and a rule that uses it in a project whose folder is gone.
    const baseUrl = "http://127.0.0.1:1", connection = (await api("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl})).id;
    await api("integrationTokenSet",{id:connection,token:"stand-in",baseUrl});
    const settings = {connection:"Jira",query:"x",everySeconds:86400};
    const draft = {trigger:{type:"issue.assigned",settings},limit:1,steps:[{id:"note",type:"transform",input:{key:"{{issue.key}}"}}]};
    const rule = await api("automationCreate",{requestId:randomUUID(),name:"Rule",project:id,draft});
    await api("automationActivate",{rule:rule.id,revision:rule.revision});
    rmSync(work,{recursive:true});
    await api("integrationConnectionRemove",{id:connection});
    assert.deepEqual((await api("integrationState")).connections,[]);
    console.log("ok  a connection leaves the list although its service does not answer");
    await api("automationDelete",{rule:rule.id});
    assert.deepEqual((await api("automationList")).rules,[]);
    console.log("ok  an automation leaves the list although its connection and the folder of its project are gone");
    await api("projectArchive",{project:id,archived:true});
    assert.deepEqual((await api("projectList")).projects,[]);
    console.log("ok  a project leaves the list although its folder is gone");
    if (!process.exitCode) console.log("PASS repository-lists");
});
