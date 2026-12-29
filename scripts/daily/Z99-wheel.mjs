// Diagnosis only.
import { delay, task } from "./kit.mjs";
await task("Z99","wheel",async t => {
    const {context} = await t.browser({engine:process.env.DAILY_WEB || "webkit"}), page = await context.newPage();
    for (const variant of [0,1,2,3,4,5]) {
        await page.setContent('<style>*{box-sizing:border-box}body{margin:0;height:100vh;display:flex;flex-direction:column}#log{flex:1;overflow:auto;padding:20px}#log div{height:40px}</style><div id="log"></div>');
        await page.evaluate(v => {
            const log = document.querySelector("#log"), trace = window.trace = []; let stuck = true, top = 0, n = 0; window.log = log;
            const say = what => { trace.push([Math.round(performance.now()),what,Math.round(log.scrollTop),stuck ? 1 : 0]); if (trace.length > 4000) trace.shift(); };
            for (let i = 0; i < 60; i++) log.append(Object.assign(document.createElement("div"),{textContent:"row " + i}));
            const left = () => log.scrollHeight - log.scrollTop - log.clientHeight;
            const last = () => { if (stuck && (v < 3 || left() > 0)) log.scrollTop = log.scrollHeight; top = log.scrollTop; };
            const look = () => { if (log.scrollTop < top && left() > 1) stuck = false; else if ((v < 2 || log.scrollTop !== top) && left() < 60) stuck = true; top = log.scrollTop; };
            if (v) new ResizeObserver(last).observe(log);
            log.addEventListener("scroll",() => { if (v) look(); say("scroll"); });
            log.addEventListener("scrollend",() => { if (v && v < 5 && left() < 60) stuck = true; say("end"); });
            log.addEventListener("wheel",() => { if (v === 4 && event.deltaY < 0 && log.scrollTop > 0) stuck = false; say("wheel" + event.deltaY); },{passive:true});
            log.scrollTop = log.scrollHeight; top = log.scrollTop;
            if (v) setInterval(() => { if (v > 1 && log.scrollTop < top && left() > 1) say("seen before the event"); if (v > 1) look(); const old = log.lastElementChild, now = Object.assign(document.createElement("div"),{textContent:"draw " + n++}); old.remove(); log.append(now); last(); say("draw"); },60);
            window.back = () => { stuck = true; log.scrollTop = log.scrollHeight; top = log.scrollTop; };
        },variant);
        await page.mouse.move(400,300); let good = 0; const lost = [];
        for (let i = 0; i < 14; i++) {
            await page.evaluate(() => window.back()); await delay(330 + i * 7); const from = await page.evaluate(() => performance.now());
            await page.mouse.wheel(0,-900); await delay(700); const [d,trace] = await page.evaluate(from => [log.scrollHeight - log.scrollTop - log.clientHeight,window.trace.filter(e => e[0] >= from - 100).slice(0,40)],from);
            if (d > 400) good++; else lost.push(trace); if (!i) console.log("DIAG first",variant,d,JSON.stringify(trace));
        }
        console.log("DIAG variant",variant,"scrolled",good,"of 14"); for (const l of lost.slice(0,2)) console.log("DIAG lost",variant,JSON.stringify(l));
    }
});
