import { task, until, delay } from "./kit.mjs";
import { cleanUp, containers, engine, newImage } from "./containers.mjs";
await task("A90","probe",async t => {
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("app",{git:true,files:{"mise.toml":"[tools]\n"}}), one = () => containers(t.home)[0], w = t.terminal(project);
    const got = async (what, i) => { const at = Date.now(), mark = "got" + what + i + "z"; w.enter("echo " + mark.slice(0,3) + "'" + mark.slice(3) + "'");
        const ok = await until(() => w.screen().includes(mark),"x",4000).then(() => true,() => false);
        console.log(what,i,ok ? "arrived" : "LOST",Date.now() - at,JSON.stringify(w.screen().split("\n").filter(Boolean).slice(-4))); if (!ok) await w.run("true",8000); };
    for (let i = 0; i < 12; i++) { w.enter("clear; sleep 0.4"); await delay([100,300,380,390,400,405,410,415,420,430,440,460][i]); await got("sleep",i); }
    for (let i = 0; i < 12; i++) { w.enter("clear; ssty=$(stty -g); stty raw -echo; sleep 0.3; stty $ssty"); await delay([100,250,280,290,300,305,310,315,320,330,340,360][i]); await got("raw",i); }
    const prompt = () => until(() => /^.*\/project\/.*[$#] ?$/.test(w.screen().split("\n").at(-1)),"a prompt",60000);
    try { for (let i = 0; i < 12; i++) {
        w.enter("clear; ccc shell"); await prompt(); w.enter("exit");
        await until(() => one().state !== "running","stops",20000); await got("ccc",i);
    } } finally { cleanUp(t.home); }
});
