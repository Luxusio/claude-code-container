import type { Step } from "../../domain/index.js";
import { Unfit, type Device, type Screen } from "../../ports/index.js";
import { randomUUID } from "node:crypto";
import { quoted, type Link } from "./link.js";
import { fieldIn, isField, readScreen, whichOf, type Place } from "./screen.js";
import { follow, type } from "./typing.js";

const lookMs = 15_000, installMs = 180_000, shellMs = 60_000, mostSaid = 30_000, focusMs = 8000;
export const keys: Record<string,number> = {enter:66,escape:111,back:4,home:3,tab:61,delete:112,backspace:67,search:84,recents:187,up:19,down:20,left:21,right:22,space:62,volumeup:24,volumedown:25};
export const cut = (text: string) => text.length > mostSaid ? "(the beginning is cut)\n" + text.slice(-mostSaid) : text;

/** What Android names on the screen, as it writes it down. Undefined while something moves. */
export async function nodesOf(link: Link): Promise<string | undefined> {
    // It writes only into files. A connection of ours has no terminal that could stand for one.
    const file = "/data/local/tmp/ccc-" + randomUUID() + ".xml";
    const said = await link.shell("uiautomator dump " + file + " >/dev/null 2>&1; cat " + file + "; rm -f " + file,lookMs,true).catch(() => "");
    return /<hierarchy[^]*<\/hierarchy>/.exec(said)?.[0];
}
/** Opens an app as its icon does. False if it has none. */
export async function launch(link: Link, app: string) {
    const start = (await link.shell("cmd package resolve-activity --brief -c android.intent.category.LAUNCHER " + quoted(app),undefined,true)).trim().split("\n").at(-1)!;
    if (!start.includes("/")) return false;
    const began = await link.shell("am start -W -n " + quoted(start),lookMs,true);
    if (/^Error/m.test(began)) throw new Unfit("The app did not start: " + cut(began.trim()));
    return true;
}
/** Tells of each crash of an app once. A tap that ends the app looks like any other, so nobody would look into the log for it. */
export function watchCrashes(link: Link) {
    const told = new Set<string>();
    /** `isPeek`: it will be told by the next one. */
    return async (apps: string[], since: string, isPeek = false): Promise<string | undefined> => {
        if (!apps.length) return undefined;
        const said = await link.shell("logcat -d -b crash -v raw -T " + quoted(since),lookMs,true).catch(() => "");
        const found = [...said.matchAll(/^Process: ([\w.]+)\S*, PID: (\d+)\r?\n(.*)|^pid: (\d+), tid: .*>>> ([\w.]+)\S* <<</gm)].map(m => ({app:m[1] ?? m[5],pid:m[2] ?? m[4],why:m[3] ?? "in its native code"}));
        const all = found.filter(c => apps.includes(c.app) && !told.has(c.app + c.pid)), last = all.at(-1);
        if (!last) return undefined;
        if (!isPeek) for (const {app,pid} of all) told.add(app + pid);
        return "The app " + last.app + " crashed: " + last.why.trim().slice(0,500) + "\nborrowed_log says more.";
    };
}
/** Leads one Android. */
export function leadAndroid(link: Link, close: () => Promise<void>): Device {
    let places = new Map<string,Place>(), app: string | undefined, since = "", front: string | undefined;
    const crashes = watchCrashes(link);
    const now = async () => (await shell("date '+%m-%d %H:%M:%S.000'")).trim();
    /** What Android says counts, because many of its commands end the same way whether they worked or not. */
    const shell = (command: string, limit?: number) => link.shell(command,limit,true);
    /** While something moves Android cannot say what is on the screen. The picture shows it all the same. */
    async function read() {
        for (let tries = 0; tries < 2; tries++) {
            const xml = await nodesOf(link);
            if (xml) return readScreen(xml);
        }
        return undefined;
    }
    /** The window that gets the keys. Between two there is none for a moment. */
    async function inFront() {
        for (let tries = 0; tries < 10; tries++) {
            const id = /mCurrentFocus=Window\{(\w+)/.exec(await shell("dumpsys window displays | grep mCurrentFocus="))?.[1];
            if (id) return id;
            await new Promise(end => { setTimeout(end,200); });
        }
        return undefined;
    }
    /** A place belongs to the window it was seen in. In another one something else lies there. */
    async function sure(ref: string) {
        if (!places.has(ref) || !front) return;
        const now = await inFront();
        if (now && now !== front) throw new Unfit("Another window is in front now, so nothing was done here. Look again with borrowed_see.");
    }
    async function see(): Promise<Screen> {
        const picture = await link.bytes("screencap -p",lookMs), found = await read();
        front = await inFront();
        places = found?.places ?? new Map<string,Place>();
        const crash = await crashes(app ? [app] : [],since);
        return {app:found?.app ?? "",text:(crash ? crash + "\n\n" : "") + (found?.text ?? "Android cannot name what is on the screen while it moves. Tap by the place in the picture, such as ref \"360,800\"."),picture};
    }
    /** `ref`: a place of the last look, or "x,y" in the picture. */
    function middle(ref: string): [number,number] {
        const point = /^(\d{1,5}),(\d{1,5})$/.exec(ref), place = places.get(ref);
        if (point) return [Number(point[1]),Number(point[2])];
        if (!place) throw new Unfit("There is no place " + ref + " on the screen. Look again with borrowed_see.");
        return [Math.round((place.left + place.right) / 2),Math.round((place.top + place.bottom) / 2)];
    }
    async function carryOut({do:action,ref,text = ""}: Step) {
        switch (action) {
            case "tap": { const [x,y] = middle(ref!); await sure(ref!); await shell("input tap " + x + " " + y); return; }
            case "type": {
                const [x,y] = middle(ref!);
                await sure(ref!);
                // At a point of the picture: the field that lies there.
                const own = places.get(ref!) ?? [...places.values()].find(p => isField(p.kind) && x >= p.left && x < p.right && y >= p.top && y < p.bottom), wanted = own && whichOf(places,own);
                await shell("input tap " + x + " " + y);
                // Written before the field has the focus, it would be lost. A busy Android takes a while.
                for (const until = Date.now() + focusMs;;) {
                    const now = await read();
                    const has = now && fieldIn(now.places);
                    // Any other field may hold something that nobody wants to lose.
                    if (has && has.which === wanted) break;
                    if (Date.now() > until) throw new Unfit(!now ? "The tap was done, but nothing was written, because Android cannot say what has the focus while the screen moves. borrowed_run with `input text` writes plain letters all the same." : has ? "The tap was done, but another field has the focus, so nothing was written. Look again with borrowed_see." : "The tap was done, but that place takes no text. Look again with borrowed_see.");
                }
                await type(link,text,follow(async () => { const now = await read(); return now ? fieldIn(now.places) : false; })); return;
            }
            case "key": {
                const code = keys[text.toLowerCase().replace(/[^a-z]/g,"")];
                if (!code) throw new Unfit("Keys are: " + Object.keys(keys).join(", ") + ".");
                await shell("input keyevent " + code); return;
            }
            case "back": await shell("input keyevent 4"); return;
            case "scroll": {
                const [,width,height] = /(\d+)x(\d+)\s*$/.exec((await shell("wm size")).trim())!.map(Number), area = ref ? places.get(ref) : undefined;
                const x = area ? (area.left + area.right) / 2 : width / 2, top = area ? area.top : 0, tall = area ? area.bottom - area.top : height;
                const from = top + tall * (text === "up" ? .3 : .7), to = top + tall * (text === "up" ? .7 : .3);
                await shell(["input swipe",x,from,x,to,"400"].map((w,i) => i ? Math.round(Number(w)) : w).join(" ")); return;
            }
            default: throw new Unfit("Android knows tap, type, key, scroll and back.");
        }
    }
    const installed = async () => new Map((await shell("pm list packages -3 -f")).split("\n").map(l => /^package:(.+)=([\w.]+)$/.exec(l.trim())).filter(m => m !== null).map(([,path,name]) => [name,path]));
    return {
        see,
        async act(steps) {
            for (const [done,step] of steps.entries()) {
                try { await carryOut(step); }
                catch (error) { return {done,stopped:"Step " + (done + 1) + " did not work: " + (error as Error).message}; }
                await new Promise(end => { setTimeout(end,300); });
                // What comes after it would touch another app.
                if (done < steps.length - 1 && await crashes(app ? [app] : [],since,true)) return {done:done + 1,stopped:"The app crashed."};
            }
            return {done:steps.length};
        },
        async install(path) {
            since ||= await now();
            const before = await installed(), there = "/data/local/tmp/ccc-" + randomUUID() + ".apk";
            await link.put(path,there,installMs);
            const answer = await shell("pm install -r -g -t " + there + " 2>&1; rm -f " + there,installMs);
            if (!/^Success/m.test(answer)) throw new Unfit("Android did not install it: " + cut(answer.trim()));
            // Every install gets a new folder, also that of an app that was there.
            app = [...await installed()].find(([name,path]) => before.get(name) !== path)?.[0];
            if (!app) throw new Unfit("Android said that it installed the app, but there is no new one.");
            return {app,started:await launch(link,app)};
        },
        async log() {
            const from = since ? "-T " + quoted(since) : "-t 500", uid = app && /(?:userId|appId)=(\d+)/.exec(await shell("dumpsys package " + quoted(app)))?.[1];
            const [crashes,all] = await Promise.all([shell("logcat -d -b crash " + from,lookMs),shell("logcat -d -v time " + (uid ? "--uid=" + uid : "'*:W'") + " " + from,lookMs)]);
            // The crashes come last, because the beginning is cut.
            return cut(all + (crashes.includes("FATAL") ? "\nCrashes:\n" + crashes : "")).split("\n").filter(Boolean);
        },
        async run(command) {
            return cut(await shell("{ " + command + "\n} 2>&1; echo \"[ended with $?]\"",shellMs));
        },
        close,
    };
}
