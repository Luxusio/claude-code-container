import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { openFile } from "@ccc/safe-files";
import { z } from "zod";
import type { Step } from "../../domain/index.js";
import { Unfit, type Device, type Screen } from "../../ports/index.js";

/** `give` can only be read in there, `take` is written by it. So nothing that this Windows does leads CCC to another place of the computer. */
export interface Folders { give: string; take: string }
/** Where that Windows sees them. */
export const inside = {give:"C:\\ccc\\give",take:"C:\\ccc\\take",tools:"C:\\ccc\\tools"};

const answerMs = 30_000, runMs = 60_000, installMs = 180_000, largest = 60_000_000, mostSaid = 30_000, longest = 40_000;
const line = z.object({depth:z.number(),kind:z.string(),name:z.string(),id:z.string(),value:z.string().nullable(),left:z.number(),top:z.number(),right:z.number(),bottom:z.number(),isFocused:z.boolean(),isOff:z.boolean(),isPassword:z.boolean()});
const seen = z.object({app:z.string(),title:z.string(),lines:z.array(line),window:z.string(),others:z.array(z.object({title:z.string(),window:z.string()})),isCut:z.boolean(),picture:z.object({width:z.number(),height:z.number(),data:z.string()})});
type Line = z.infer<typeof line>;
const answered = z.union([z.object({ok:z.literal(true),got:z.unknown().optional()}),z.object({ok:z.literal(false),why:z.string()})]);
const wait = (ms: number) => new Promise<void>(done => { setTimeout(done,ms); });
const cut = (text: string) => text.length > mostSaid ? "(the beginning is cut)\n" + text.slice(-mostSaid) : text;

/** Kinds that only hold others together. They are left out if they have no name. */
const plain = new Set(["Pane","Group","Custom","Window","TitleBar","Thumb","ScrollBar","Separator"]);
/** What the window in front shows, as lines that an agent reads. */
export function readLines(all: Line[]): {text: string; places: Map<string,Line>} {
    const places = new Map<string,Line>(), lines: string[] = [];
    for (const [i,one] of all.entries()) {
        const {kind,name,id,value,depth} = one;
        if (one.right <= one.left || one.bottom <= one.top || plain.has(kind) && !name) continue;
        // A text inside of what has the same name says nothing new.
        if (kind === "Text" && all.slice(0,i).filter(o => o.depth < depth).at(-1)?.name === name) continue;
        const ref = "w" + (places.size + 1), state = [one.isFocused && "focused",one.isOff && "disabled",one.isPassword && "password"].filter(Boolean);
        places.set(ref,one);
        lines.push("  ".repeat(Math.min(depth,12)) + "- " + kind + (name ? " " + JSON.stringify(name.slice(0,2000)) : "") + (id && !/^\d+$/.test(id) ? " #" + id : "") + (value && value !== name ? " = " + JSON.stringify(value.slice(0,5000)) : "") + (state.length ? " (" + state.join(", ") + ")" : "") + " [ref=" + ref + "]");
    }
    const text = lines.join("\n");
    return {text:text.length > longest ? text.slice(0,longest) + "\n(cut)" : text,places};
}

/** Leads one new Windows through its folders. */
export function leadWindows({give,take}: Folders, stop: () => Promise<void>, there = inside.give) {
    let places = new Map<string,Line>(), others = new Map<string,string>(), front = "", size = {width:0,height:0}, over = false;
    /** Undefined as long as there is none. The file is opened without following links. */
    async function read(name: string): Promise<unknown> {
        const file = await openFile(join(take,name),take).catch((error: unknown) => { if (["ENOENT","EBUSY","EPERM","EACCES"].includes((error as {code?: string}).code ?? "")) return undefined; throw error; });
        if (!file) return undefined;
        try {
            if ((await file.stat()).size > largest) throw new Unfit("The answer of Windows is too long.");
            return JSON.parse(await file.readFile("utf8"));
        } finally { await file.close(); }
    }
    async function answer(name: string, limit: number) {
        for (const until = Date.now() + limit; !over && Date.now() < until; await wait(50)) {
            const said = await read(name);
            if (said === undefined) continue;
            const {data} = answered.safeParse(said);
            if (!data) throw new Unfit("CCC does not understand the answer of Windows.");
            if (!data.ok) throw new Unfit(data.why.slice(0,2000));
            return data.got;
        }
        throw new Unfit(over ? "This Windows is gone." : "Windows did not answer in " + limit / 1000 + " seconds.");
    }
    async function ask(request: object, limit = answerMs) {
        const name = randomUUID() + ".json", at = join(give,name);
        writeFileSync(at + ".part",JSON.stringify(request));
        renameSync(at + ".part",at);
        try { return await answer(name,limit); }
        finally { rmSync(at,{force:true}); rmSync(join(take,name),{force:true}); }
    }
    function middle(ref: string) {
        const point = /^(\d{1,5}),(\d{1,5})$/.exec(ref), place = places.get(ref);
        if (point) return {x:Number(point[1]),y:Number(point[2])};
        if (!place) throw new Unfit("There is no place " + ref + " on the screen. Look again with borrowed_see.");
        return {x:Math.round((place.left + place.right) / 2),y:Math.round((place.top + place.bottom) / 2),window:front};
    }
    async function carryOut({do:action,ref,text = ""}: Step) {
        switch (action) {
            case "tap": await ask(others.has(ref!) ? {do:"front",window:others.get(ref!)} : {do:"tap",...middle(ref!)}); return;
            case "choose": await ask({do:"choose",...middle(ref!),text}); return;
            case "type": {
                // Only into the window that was tapped. The tap can open another one.
                const {window} = z.object({window:z.string()}).parse(await ask({do:"tap",...middle(ref!)}));
                // Everything that is there. Older programs do not know Control+A.
                await ask({do:"keys",keys:["Control","Home"],window});
                await ask({do:"keys",keys:["Control","Shift","End"],window});
                await ask(text ? {do:"write",text,window} : {do:"keys",keys:["Delete"],window},answerMs + text.length * 10); return;
            }
            case "key": await ask({do:"keys",keys:text.split("+").map(k => k.trim())}); return;
            case "scroll": await ask({do:"scroll",...(ref ? middle(ref) : {x:Math.round(size.width / 2),y:Math.round(size.height / 2)}),amount:text === "up" ? 480 : -480}); return;
            default: throw new Unfit("Windows knows tap, type, key, choose and scroll.");
        }
    }
    const device: Device = {
        async see(): Promise<Screen> {
            const {app,title,window,lines,others:more,isCut,picture} = seen.parse(await ask({do:"see"})), found = readLines(lines);
            ({places} = found);
            front = window;
            others = new Map(more.map((o,i) => ["o" + (i + 1),o.window]));
            size = picture;
            return {app,text:(title ? "Window " + JSON.stringify(title) + "\n" : "No window is in front. Tap by the place in the picture, such as ref \"360,800\".\n") + found.text + (isCut ? "\n(cut: this window has more than CCC can name in time. The picture shows it. Tap by the place in the picture, such as ref \"360,800\".)" : "") + (more.length ? "\nOther windows (tap one to bring it to the front): " + more.map((o,i) => JSON.stringify(o.title) + " [ref=o" + (i + 1) + "]").join(", ") : ""),picture:Buffer.from(picture.data,"base64")};
        },
        async act(steps) {
            for (const [done,step] of steps.entries()) {
                try { await carryOut(step); }
                catch (error) { return {done,stopped:"Step " + (done + 1) + " did not work: " + (error as Error).message}; }
                await wait(300);
            }
            return {done:steps.length};
        },
        async install(path) {
            const name = basename(path), folder = randomUUID();
            mkdirSync(join(give,folder));
            try {
                copyFileSync(path,join(give,folder,name));
                const {at,started} = z.object({at:z.string(),started:z.boolean()}).parse(await ask({do:"open",name,from:[there,folder,name].join("\\")},installMs));
                return {app:at,started};
            } finally { rmSync(join(give,folder),{recursive:true,force:true,maxRetries:5}); }
        },
        async log() { return cut(z.object({lines:z.array(z.string())}).parse(await ask({do:"log"})).lines.join("\n")).split("\n").filter(Boolean); },
        async run(command) {
            const {text,code} = z.object({text:z.string(),code:z.number().nullable()}).parse(await ask({do:"run",command,limit:runMs},runMs + answerMs));
            return cut(text.replaceAll("\r\n","\n").trimEnd() + "\n[" + (code === null ? "stopped after " + runMs / 1000 + " seconds" : "ended with " + code) + "]");
        },
        async close() { over = true; await stop(); },
    };
    return {device,/** Fails if nobody in there answers in this time. */ ready:(limit: number) => answer("ready.json",limit)};
}
