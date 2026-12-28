import { randomUUID } from "node:crypto";
import type { Planned, Step } from "../../domain/index.js";
import { Elsewhere, Unfit, type May, type Plan, type Running, type View } from "../../ports/index.js";
import { testPlace } from "../../domain/index.js";
import { quoted, type Link } from "./link.js";
import { cut, keys, launch } from "./phone.js";
import { pictureOf, readCapture } from "./picture.js";
import { readScreen, type Place } from "./screen.js";
import { type } from "./typing.js";
import { lookOf, readWindows } from "./windows.js";

/** An app that CCC put on the phone. `first`: when. If somebody else installs an app of this name later, the time is another one. */
export interface Own { app: string; first: string }
export interface Owns { all(): Own[]; add(own: Own): void }

const dumpMs = 15_000, settleMs = 10_000, installMs = 180_000, pauseMs = 300;
/** What an agent may press. The others leave the app or change the phone. */
const allowed = new Set(["enter","escape","back","tab","delete","backspace","up","down","left","right","space"]);
const nameOf = (text: string) => text.toLowerCase().replace(/[^a-z]/g,"");
const pause = (ms: number) => new Promise<void>(done => { setTimeout(done,ms); });

type Look = ReturnType<typeof lookOf> & {id: string; places: Map<string,Place>; text: string | undefined};
/** A field has another name once something is in it. */
const sort = (p: Place) => JSON.stringify([p.kind,p.id,p.kind.endsWith("EditText") ? "" : p.name]);
const isIn = (x: number, y: number, box: {left: number; top: number; right: number; bottom: number}) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;
const middle = (p: Place): [number,number] => [Math.round((p.left + p.right) / 2),Math.round((p.top + p.bottom) / 2)];

/** Leads a phone of the user. This is the only place that decides what of it leaves: only windows of apps that `may` allows, and of apps that CCC installed here. */
export async function leadPhone(link: Link, may: May, owns: Owns): Promise<Running> {
    const shell = (command: string, limit?: number) => link.shell(command,limit,true);
    const mine = new Set<string>();
    let places = new Map<string,Place>(), front = "", since = (await shell("date '+%m-%d %H:%M:%S.000'")).trim();
    const firstOf = async (app: string) => /firstInstallTime=(.+)/.exec(await shell("dumpsys package " + quoted(app)))?.[1].trim();
    for (const {app,first} of owns.all()) if (await firstOf(app) === first) mine.add(app);
    const isMine = (app: string) => mine.has(app) && may(testPlace), mayApp: May = app => isMine(app) || may(app);
    // An agent thinks longer than a phone stays on.
    const awake = await link.keep("while input keyevent 0; do sleep 10; done");

    const windows = async () => {
        for (let tries = 0; tries < 5; tries++) {
            const found = readWindows(await shell("dumpsys window windows",dumpMs));
            if (found) return found;
            await pause(pauseMs);
        }
        throw new Unfit("CCC cannot tell which app the phone shows.");
    };
    const lookAt = (found: Awaited<ReturnType<typeof windows>>) => { front = found.front?.app ?? ""; return lookOf(found,mayApp); };
    const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
    /** `take` happens between two looks at the windows that must be the same, so that nothing of another app gets in. */
    async function steady<T>(take: () => Promise<T | undefined>): Promise<{at: ReturnType<typeof lookOf>; id: string; got: T}> {
        for (const until = Date.now() + settleMs; Date.now() < until;) {
            const before = await windows(), at = lookAt(before), got = await take();
            if (got !== undefined && same(before,await windows())) return {at,id:before.front!.id,got};
            await pause(pauseMs);
        }
        throw new Unfit("The screen does not keep still. Try again in a moment.");
    }
    async function read(): Promise<Look> {
        const {at,id,got} = await steady(async () => {
            const said = await shell("uiautomator dump /dev/tty",dumpMs).catch(() => ""), xml = /<hierarchy[^]*<\/hierarchy>/.exec(said)?.[0];
            // While something moves Android cannot name what is there. The picture shows it all the same.
            if (!xml) return {places:new Map<string,Place>(),text:undefined};
            return [...xml.matchAll(/\bpackage="([^"]*)"/g)].every(([,app]) => mayApp(app)) ? readScreen(xml) : undefined;
        });
        return {...at,id,places:got.places,text:got.text};
    }
    const capture = async () => {
        const {at,got} = await steady(() => link.bytes("screencap",dumpMs)), raw = readCapture(got);
        return {width:raw.width,height:raw.height,picture:await pictureOf(raw,at.seen,at.over)};
    };
    const nothingYet: View = {address:testPlace,title:"",text:"No app of yours is on the phone yet. Install one with borrowed_install."};
    const placeOf = (ref: string, all: Map<string,Place>): Place => {
        const point = /^(\d{1,5}),(\d{1,5})$/.exec(ref), named = all.get(ref);
        if (named) return named;
        if (!point) throw new Unfit("There is no place " + ref + " on the screen. Look again with borrowed_see.");
        const [x,y] = [Number(point[1]),Number(point[2])], size = (p: Place) => (p.right - p.left) * (p.bottom - p.top);
        const hit = [...all.values()].filter(p => isIn(x,y,p)).sort((a,b) => size(a) - size(b))[0];
        return {...(hit ?? {kind:"",name:"",id:"",app:front,row:"",isFocused:false}),ref,left:x - 1,top:y - 1,right:x + 1,bottom:y + 1};
    };
    /** Where that place is now. In an app with the account of the user also what stands beside it must be the same. */
    const again = (was: Place, now: Look, isFree: boolean): Place | undefined => {
        if (/,/.test(was.ref)) {
            const is = placeOf(was.ref,now.places);
            return isFree || sort(is) === sort(was) && is.row === was.row ? is : undefined;
        }
        const alike = [...now.places.values()].filter(p => sort(p) === sort(was) && (isFree || p.row === was.row));
        return alike.length === 1 ? alike[0] : alike.find(p => p.left === was.left && p.top === was.top && (isFree || p.right === was.right && p.bottom === was.bottom));
    };
    const focused = (all: Map<string,Place>) => [...all.values()].find(p => p.isFocused);

    /** Only while the same window is in front, asked in the same breath. */
    async function into(id: string, command: string) {
        if (!(await shell("dumpsys window | grep -q 'mCurrentFocus=Window{" + id + " ' && " + command + " && echo ccc-did")).includes("ccc-did")) throw new Unfit("Another window came in front.");
    }
    async function carryOut({do:action,text = ""}: Step, was: Place | undefined, app: string, isFree: boolean) {
        let now = await read();
        if (isFree ? !isMine(now.app) : now.app !== app) throw new Unfit("Another app is in front now.");
        const find = () => { const found = was && again(was,now,isFree); if (was && !found) throw new Unfit("The screen is not as it was before."); return found; };
        let place = find();
        // The keyboard lies over the lower half.
        if (place && now.over.some(o => o.kind === "INPUT_METHOD" && isIn(...middle(place!),o))) {
            await into(now.id,"input keyevent 111");
            await pause(pauseMs);
            now = await read(); place = find();
        }
        if (place && now.over.some(o => isIn(...middle(place!),o))) throw new Unfit("Something lies over that place.");
        const at = place && middle(place).join(" ");
        switch (action) {
            case "tap": await into(now.id,"input tap " + at); return;
            case "back": await into(now.id,"input keyevent 4"); return;
            case "key": await into(now.id,"input keyevent " + keys[nameOf(text)]); return;
            case "scroll": {
                const area = place ?? now.seen.find(w => w.id === now.id)!, x = (area.left + area.right) / 2, tall = area.bottom - area.top, [from,to] = text === "up" ? [.3,.7] : [.7,.3];
                await into(now.id,"input swipe " + [x,area.top + tall * from,x,area.top + tall * to,400].map(Math.round).join(" ")); return;
            }
            case "type": {
                await into(now.id,"input tap " + at);
                const field = async () => { const all = await read(), own = focused(all.places); return all.app === now.app && own && sort(own) === sort(place!) ? own : undefined; };
                for (const until = Date.now() + settleMs / 2; !await field();) if (Date.now() > until) throw new Unfit("That place takes no text.");
                await type(link,text,true);
                // The app takes the text a moment later, and the next step must find it there. Some fields write it in another way, so this does not wait for ever.
                for (const until = Date.now() + settleMs / 2; Date.now() < until;) if ((await field())?.holds === text) break;
                return;
            }
            default: throw new Unfit("A phone knows tap, type, key, scroll and back.");
        }
    }
    async function plan(steps: Step[]): Promise<Plan> {
        for (const {do:action,text = ""} of steps) {
            if (action === "choose" || action === "answer") throw new Unfit("A phone knows tap, type, key, scroll and back.");
            if (action === "key" && !allowed.has(nameOf(text))) throw new Unfit("Keys are: " + [...allowed].join(", ") + ".");
        }
        const now = await read(), isFree = isMine(now.app), app = now.app;
        const targets = steps.map(({ref}) => {
            if (ref === undefined) return undefined;
            const was = placeOf(ref,places), is = again(was,now,isFree);
            if (!is) throw new Unfit("The screen changed. Look again with borrowed_see.");
            return {...is,ref};
        });
        // The user has to see what a tap means.
        const {width,height,picture} = isFree ? {width:1,height:1,picture:undefined} : await capture();
        const planned = steps.map(({do:action,text},i): Planned => {
            const place = targets[i], name = place?.name || place?.id || (action === "key" ? focused(now.places)?.name : undefined);
            return {do:action,...(text === undefined ? {} : {text}),...(name ? {name} : {}),
                ...(place && picture ? {at:{picture:0,x:place.left / width * 100,y:place.top / height * 100,width:(place.right - place.left) / width * 100,height:(place.bottom - place.top) / height * 100}} : {})};
        });
        const keyed = focused(now.places);
        return {steps:planned,isFree,pictures:picture ? [picture] : [],size:{width,height},address:app,async run() {
            for (const [done,step] of steps.entries()) {
                try {
                    // The user saw where a key goes. Later ones go where the step before left the focus.
                    if (step.do === "key" && !isFree && done === 0) { const own = focused((await read()).places); if ((own && sort(own)) !== (keyed && sort(keyed))) throw new Unfit("The focus is elsewhere now."); }
                    await carryOut(step,targets[done],app,isFree);
                } catch (error) {
                    if (!(error instanceof Unfit)) throw error;
                    return {done,stopped:"Step " + (done + 1) + " was not done: " + (error instanceof Elsewhere ? "Another app is in front now." : error.message)};
                }
                await pause(pauseMs);
            }
            return {done:steps.length};
        }};
    }
    return {
        async open(address) {
            const app = address === testPlace ? [...owns.all()].reverse().find(o => mine.has(o.app))?.app : address;
            if (app === undefined) return;
            if (!(await shell("pm path " + quoted(app))).includes("package:")) throw new Unfit("There is no app " + app + " on the phone.");
            if (!await launch(link,app)) throw new Unfit("This app has nothing to open.");
            for (const until = Date.now() + settleMs; Date.now() < until && (await windows()).front?.app !== app;) await pause(pauseMs);
        },
        shows:app => app === front || app === testPlace && mine.size > 0,
        async see() {
            if (may(testPlace) && !mine.size && !mayApp((await windows()).front?.app ?? "")) return nothingYet;
            const now = await read(), {picture} = await capture();
            places = now.places;
            return {address:now.app,title:"",text:now.text ?? "The phone cannot name what is on the screen while it moves. Tap by the place in the picture, such as ref \"360,800\".",picture,pictureType:"image/png"};
        },
        plan,
        async install(path) {
            if (!may(testPlace)) throw new Unfit("To install an app of yours, call device_borrow with address \"" + testPlace + "\" first.");
            const there = "/data/local/tmp/ccc-" + randomUUID() + ".apk", put = (how: string) => shell("pm install " + how + " -t " + there + " 2>&1",installMs);
            const list = async () => new Map((await shell("pm list packages -3 -f")).split("\n").map(l => /^package:(.+)=([\w.]+)$/.exec(l.trim())).filter(m => m !== null).map(([,path,name]) => [name,path]));
            await link.put(path,there,installMs);
            try {
                const before = await list();
                let answer = await put("-R");
                const taken = /INSTALL_FAILED_ALREADY_EXISTS[^\n]*?([A-Za-z]\w*(?:\.\w+)+) without/.exec(answer)?.[1];
                if (taken) {
                    if (!mine.has(taken)) throw new Unfit("The app " + taken + " is on the phone already, and CCC did not install it. Give your app another name for tests, such as " + taken + ".test, or ask the user to remove it.");
                    answer = await put("-r");
                }
                if (!/^Success/m.test(answer)) throw new Unfit("The phone did not install it: " + cut(answer.trim()) + (answer.includes("USER_RESTRICTED") ? "\nAsk the user to allow installing over USB in the developer options of the phone." : ""));
                const app = taken ?? [...await list()].find(([name]) => !before.has(name))?.[0], first = app && await firstOf(app);
                if (!app || !first) throw new Unfit("The phone said that it installed the app, but there is no new one.");
                mine.add(app);
                owns.add({app,first});
                return {app,started:await launch(link,app)};
            } finally { await shell("rm -f " + there); }
        },
        async log() {
            const said = await Promise.all([...mine].filter(isMine).map(async app => {
                const uid = /(?:userId|appId)=(\d+)/.exec(await shell("dumpsys package " + quoted(app)))?.[1];
                return uid ? shell("logcat -d -b main,crash -v time --uid=" + uid + " -T " + quoted(since),dumpMs) : "";
            }));
            return cut(said.join("\n")).split("\n").filter(Boolean);
        },
        async close() { since = ""; awake.end(); await link.close(); },
    };
}
