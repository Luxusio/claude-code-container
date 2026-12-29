import { randomUUID } from "node:crypto";
import type { Planned, Step } from "../../domain/index.js";
import { Elsewhere, Unfit, type May, type Plan, type Running, type View } from "../../ports/index.js";
import { isLooking, testPlace } from "../../domain/index.js";
import { quoted, type Link } from "./link.js";
import { cut, keys, launch, nodesOf, watchCrashes } from "./phone.js";
import { looksOf, pictureOf, readCapture } from "./picture.js";
import { fieldIn, isField as isFieldKind, readScreen, sortOf, whichOf, type Place } from "./screen.js";
import { follow, type } from "./typing.js";
import { askWindows, lookOf, meet, onlyAt, readWindows, sumOf, type Box, type Window } from "./windows.js";

/** An app that CCC put on the phone. `first`: when. If somebody else installs an app of this name later, the time is another one. */
export interface Own { app: string; first: string }
export interface Owns { all(): Own[]; add(own: Own): void }

const dumpMs = 15_000, settleMs = 10_000, installMs = 180_000, pauseMs = 300, endMs = 5000;
/** What an agent may press. The others leave the app or change the phone. */
const allowed = new Set(["enter","escape","back","tab","delete","backspace","up","down","left","right","space"]);
const nameOf = (text: string) => text.toLowerCase().replace(/[^a-z]/g,"");
const pause = (ms: number) => new Promise<void>(done => { setTimeout(done,ms); });

type Look = ReturnType<typeof lookOf> & {id: string; sum: string; places: Map<string,Place>; text: string | undefined};
const isKeyboard = (w: Window) => w.kind === "INPUT_METHOD", away = "input keyevent 111";
/** An app of the agent lies over it. */
const isBehind = (o: Window, {all,seen}: ReturnType<typeof lookOf>) => seen.some(w => all.indexOf(w) < all.indexOf(o) && meet(w,o));
const isIn = (x: number, y: number, box: Box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;
const middle = (p: Box): [number,number] => [Math.round((p.left + p.right) / 2),Math.round((p.top + p.bottom) / 2)];
/** Where a step goes. `body`: all of what is there, because `ref` can be one point of it. `looks`: what the user saw there on the card, if no name tells all of what is at that place. */
type Target = Place & {body: Box; looks?: string};
const isField = (p: Place) => isFieldKind(p.kind), isNameless = (p: Place) => !p.name && !isField(p), isPoint = (p: Place) => p.ref.includes(",");
/** Where the finger starts and ends. Undefined if the way is so short that Android takes it for a press. */
function swipe({left,top,right,bottom}: Box, isUp: boolean, screen: number): {x: number; from: number; to: number} | undefined {
    const x = Math.round((left + right) / 2), tall = bottom - top, [from,to] = (isUp ? [.3,.7] : [.7,.3]).map(part => Math.round(top + tall * part));
    return Math.abs(to - from) * 20 < screen ? undefined : {x,from,to};
}

/** Leads a phone of the user. This is the only place that decides what of it leaves: only windows of apps that `may` allows, and of apps that CCC installed here. */
export async function leadPhone(link: Link, may: May, owns: Owns): Promise<Running> {
    const shell = (command: string, limit?: number) => link.shell(command,limit,true);
    const mine = new Set<string>();
    let places = new Map<string,Place>(), front = ""; const since = (await shell("date '+%m-%d %H:%M:%S.000'")).trim();
    const firstOf = async (app: string) => /firstInstallTime=(.+)/.exec(await shell("dumpsys package " + quoted(app)))?.[1].trim();
    for (const {app,first} of owns.all()) if (await firstOf(app) === first) mine.add(app);
    const isMine = (app: string) => mine.has(app) && may(testPlace), mayApp: May = app => isMine(app) || may(app);
    // They went on if the cable was pulled out or CCC ended suddenly.
    const endMine = async () => { if (mine.size) await shell([...mine].map(app => "am force-stop " + quoted(app)).join("; "),endMs).catch(() => undefined); };
    await endMine();
    let isOver = false;
    const watch = watchCrashes(link), crashes = (isPeek = false) => watch([...mine].filter(isMine),since,isPeek);
    // An agent thinks longer than a phone stays on.
    const awake = await link.keep("while input keyevent 0; do sleep 10; done");

    const windows = async () => {
        for (let tries = 0; tries < 5; tries++) {
            const said = await shell(askWindows,dumpMs), found = readWindows(said);
            // Between two windows none is in front.
            if (found && (found.front || tries === 4)) return {...found,sum:sumOf(said)};
            await pause(pauseMs);
        }
        throw new Unfit("CCC cannot tell which app the phone shows.");
    };
    const lookAt = (found: Awaited<ReturnType<typeof windows>>) => { front = found.front?.app ?? ""; return lookOf(found,mayApp); };
    const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
    /** `take` happens between two looks at the windows that must be the same, so that nothing of another app gets in. */
    async function steady<T>(take: () => Promise<T | undefined>): Promise<{at: ReturnType<typeof lookOf>; id: string; sum: string; got: T}> {
        for (const until = Date.now() + settleMs; Date.now() < until;) {
            const before = await windows(), at = lookAt(before), got = await take();
            if (got !== undefined && same(before,await windows())) return {at,id:before.front!.id,sum:before.sum,got};
            await pause(pauseMs);
        }
        throw new Unfit("The screen does not keep still. Try again in a moment.");
    }
    async function read(): Promise<Look> {
        const {at,id,sum,got} = await steady(async () => {
            const xml = await nodesOf(link);
            // While something moves Android cannot name what is there. The picture shows it all the same.
            if (!xml) return {places:new Map<string,Place>(),text:undefined};
            return [...xml.matchAll(/\bpackage="([^"]*)"/g)].every(([,app]) => mayApp(app)) ? readScreen(xml) : undefined;
        });
        return {...at,id,sum,places:got.places,text:got.text};
    }
    const capture = async () => {
        const {at,id,got} = await steady(() => link.bytes("screencap",dumpMs)), raw = readCapture(got), front = at.seen.find(w => w.id === id)!;
        return {width:raw.width,height:raw.height,front,looksAt:(body: Box) => looksOf(raw,body,at.over),picture:() => pictureOf(raw,at.seen,at.over)};
    };
    const nothingYet: View = {address:testPlace,title:"",text:"No app of yours is on the phone yet. Install one with borrowed_install."};
    /** Nothing but apps of the agent can be seen, so nothing of the user can be met. */
    const isFreeAt = (now: ReturnType<typeof lookOf>) => isMine(now.app) && now.seen.every(w => isMine(w.app));
    const wholeOf = (now: Look): Target => { const {app,left,top,right,bottom} = now.seen.find(w => w.id === now.id)!, box = {left,top,right,bottom}; return {kind:"",name:"",id:"",app,row:"",isFocused:false,ref:"",...box,body:box}; };
    const placeOf = (ref: string, now: Look): Target => {
        const all = now.places;
        const point = /^(\d{1,5}),(\d{1,5})$/.exec(ref), named = all.get(ref);
        if (named) return {...named,body:named};
        if (!point) throw new Unfit("There is no place " + ref + " on the screen. Look again with borrowed_see.");
        const [x,y] = [Number(point[1]),Number(point[2])], size = (p: Place) => (p.right - p.left) * (p.bottom - p.top);
        const hit = [...all.values()].filter(p => isIn(x,y,p)).sort((a,b) => size(a) - size(b))[0];
        return {...(hit ? {...hit,body:hit} : wholeOf(now)),ref,left:x - 1,top:y - 1,right:x + 1,bottom:y + 1};
    };
    /** Where that place is now. A point stays one, if whatever is there will do. In an app with the account of the user also what stands beside it must be the same. */
    const again = (was: Place, now: Look, isFree: boolean): Target | undefined => {
        if (isPoint(was)) {
            const is = placeOf(was.ref,now);
            return isFree || sortOf(is) === sortOf(was) && is.row === was.row ? is : undefined;
        }
        const alike = [...now.places.values()].filter(p => sortOf(p) === sortOf(was) && (isFree || p.row === was.row));
        const is = alike.length === 1 ? alike[0] : alike.find(p => p.left === was.left && p.top === was.top && (isFree || p.right === was.right && p.bottom === was.bottom));
        return is && {...is,body:is};
    };
    const focused = (all: Map<string,Place>) => [...all.values()].find(p => p.isFocused);

    /** Only while the windows are still those of this look. False if they are not. */
    async function into(now: Look, command: string): Promise<boolean> {
        if (isOver) throw new Unfit("The phone was given back.");
        const said = await shell(onlyAt(now.sum,command));
        if (said.includes("ccc-failed")) throw new Unfit("Android did not do it.");
        return said.includes("ccc-did");
    }
    async function carryOut({do:action,text = ""}: Step, was: Target | undefined, app: string, isFree: boolean) {
        const looks = action === "scroll" ? undefined : was?.looks, until = Date.now() + settleMs;
        const isStill = (now: ReturnType<typeof lookOf>) => isFree ? isFreeAt(now) : now.app === app;
        let now: Look, place: Target | undefined;
        for (let isHidden = false;; await pause(pauseMs)) {
            now = await read();
            if (!isStill(now)) throw new Unfit("Another app is on the screen now.");
            place = was && again(was,now,isFree || action === "scroll");
            if (was && !place) throw new Unfit("The screen is not as it was before.");
            const own = wholeOf(now), isUp = text === "up", screen = Math.max(...now.seen.concat(now.over).map(w => w.bottom));
            // What is too small to move in, like a button or a point, moves with the window.
            const way = action === "scroll" ? place && swipe(place.body,isUp,screen) || swipe(own,isUp,screen) : undefined;
            if (action === "scroll" && !way) throw new Unfit("This window is too small to scroll.");
            /** Where the finger touches the screen first. */
            const at: [number,number] | undefined = way ? [way.x,way.from] : place && middle(place);
            // What counts by its looks has to be seen as a whole.
            const over = now.over.filter(o => at && now.all.find(w => isIn(...at,w)) === o || looks !== undefined && isKeyboard(o) && meet(o,place!.body));
            if (over.length) {
                if (Date.now() > until) throw new Unfit("Something lies over that place.");
                // The keyboard lies over the lower half, and over all of it as long as it moves. A short message goes by itself.
                if (!isHidden && over.some(o => isKeyboard(o) && !isBehind(o,now))) isHidden = await into(now,away);
                continue;
            }
            // The topmost window gets it, whichever app has the keys.
            if (at && now.seen.find(w => isIn(...at,w))?.app !== now.app) throw new Unfit("That place is not in the app in front.");
            if (looks !== undefined && (await capture()).looksAt(place!.body) !== looks) throw new Unfit("The screen is not as it was before.");
            const command = way ? "input swipe " + [way.x,way.from,way.x,way.to,400].join(" ") : action === "tap" || action === "type" ? "input tap " + at!.join(" ")
                : "input keyevent " + (action === "back" ? 4 : keys[nameOf(text)]);
            if (await into(now,command)) break;
            if (Date.now() > until) throw new Unfit("Another window came in front.");
        }
        if (action !== "type") return;
        let field = "";
        for (const until = Date.now() + settleMs / 2;;) {
            const all = await read(), own = focused(all.places);
            if (all.app === now.app && own && whichOf(all.places,own) === whichOf(now.places,place!,place!.body)) { field = all.id; break; }
            if (Date.now() > until) throw new Unfit("That place takes no text.");
        }
        await type(link,text,follow(async () => { const all = await read(); return all.text === undefined ? false : all.id === field ? fieldIn(all.places) : undefined; }),async () => {
            const found = await windows(), at = lookAt(found);
            if (isOver || found.front!.id !== field || !isStill(at)) throw new Unfit("Another window came in front.");
        });
    }
    async function plan(steps: Step[]): Promise<Plan> {
        for (const {do:action,text = ""} of steps) {
            if (action === "choose" || action === "answer") throw new Unfit("A phone knows tap, type, key, scroll and back.");
            if (action === "key" && !allowed.has(nameOf(text))) throw new Unfit("Keys are: " + [...allowed].join(", ") + ".");
        }
        const now = await read();
        const last = places, asks = !isFreeAt(now) && !isLooking(steps), find = () => steps.map(({do:action,ref}): Target | undefined => {
            if (ref === undefined) return undefined;
            const was = placeOf(ref,{...now,places:last}), is = again(was,now,isFreeAt(now) || action === "scroll");
            if (!is) throw new Unfit("The screen changed. Look again with borrowed_see.");
            return {...is,ref};
        });
        const targets = find(), needsLooks = (t: Target, i: number) => isNameless(t) || isPoint(t) && !(steps[i].do === "type" && isField(t));
        // A key that puts the keyboard away can also reach the app, so that is a step to ask for like any other.
        if (asks && now.over.some(o => isKeyboard(o) && targets.some((t,i) => t && needsLooks(t,i) && meet(o,t.body)))) throw new Unfit("The keyboard lies over that place, so the user could not see on the card what is there. Put the keyboard away first, with a back step alone, and look again.");
        const isFree = isFreeAt(now), {app} = now;
        // The user has to see what a tap means.
        const seen = isFree || !asks ? undefined : await capture(), {width,height} = seen ?? {width:1,height:1}, picture = await seen?.picture();
        // What has no name they know only by that picture, and so what is at a point of a map. In a field that is written into only the cursor blinks.
        for (const [i,target] of targets.entries()) if (target && seen && needsLooks(target,i)) target.looks = seen.looksAt(target.body);
        const planned = steps.map(({do:action,text: given},i): Planned => {
            const place = targets[i], text = action === "key" ? nameOf(given!) : given, name = place?.name || place?.id || (action === "key" ? focused(now.places)?.name : undefined);
            return {do:action,...(text === undefined ? {} : {text}),...(name ? {name} : {}),
                ...(place && picture ? {at:{picture:0,x:place.left / width * 100,y:place.top / height * 100,width:(place.right - place.left) / width * 100,height:(place.bottom - place.top) / height * 100}} : {})};
        });
        const keyed = focused(now.places), keyedLooks = keyed && !isNameless(keyed) ? undefined : seen?.looksAt(keyed ?? wholeOf(now));
        return {steps:planned,isFree,pictures:picture ? [picture] : [],size:{width,height},address:app,async run() {
            for (const [done,step] of steps.entries()) {
                try {
                    // The user saw where a key goes. Later ones go where the step before left the focus.
                    if (step.do === "key" && !isFree && done === 0) {
                        const now = await read(), own = focused(now.places);
                        if ((own && sortOf(own)) !== (keyed && sortOf(keyed)) || keyedLooks !== undefined && (await capture()).looksAt(own ?? wholeOf(now)) !== keyedLooks) throw new Unfit("The focus is elsewhere now.");
                    }
                    await carryOut(step,targets[done],app,isFree);
                } catch (error) {
                    if (!(error instanceof Unfit)) throw error;
                    return {done,stopped:"Step " + (done + 1) + " was not done: " + (error instanceof Elsewhere ? "Another app is in front now." : error.message)};
                }
                await pause(pauseMs);
                if (isFree && done < steps.length - 1 && await crashes(true)) return {done:done + 1,stopped:"The app crashed."};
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
        shows:app => app === front || app === testPlace && mine.size > 0 ? "front" : undefined,
        async see() {
            if (may(testPlace) && !mine.size && !mayApp((await windows()).front?.app ?? "")) return nothingYet;
            let now: Look, picture: Buffer;
            try { now = await read(); picture = await (await capture()).picture(); }
            catch (error) {
                const crash = error instanceof Elsewhere ? await crashes() : undefined;
                throw crash ? new Elsewhere((error as Elsewhere).place,undefined,crash + "\n") : error;
            }
            places = now.places;
            const crash = await crashes();
            return {address:now.app,title:"",text:(crash ? crash + "\n\n" : "") + (now.text ?? "The phone cannot name what is on the screen while it moves. Tap by the place in the picture, such as ref \"360,800\".") + (now.over.some(isKeyboard) ? "\n(The keyboard is open. The picture leaves out the place where it is.)" : ""),picture,pictureType:"image/png"};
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
                // Others may be installed in the same moment, such as from the shop. Only ours is this very file.
                let app = taken;
                if (!app) for (const [name,path] of await list()) if (!before.has(name) && (await shell("cmp " + there + " " + quoted(path) + " >/dev/null 2>&1 && echo ccc-same",installMs)).includes("ccc-same")) { app = name; break; }
                const first = app && await firstOf(app);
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
        async close() {
            isOver = true;
            // They would go on with the network of the user. A phone that is gone already needs nothing.
            await endMine();
            awake.end();
            await link.close();
        },
    };
}
