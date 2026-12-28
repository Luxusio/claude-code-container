import type { BrowserContext, Dialog, ElementHandle, Page } from "playwright-core";
import type { Planned, Step } from "../domain/index.js";
import { Unfit, type Plan, type Running, type View } from "../ports/index.js";

const navigationMs = 30_000, stepMs = 10_000, lookMs = 15_000, settleMs = 3000;
const longest = 60_000, logged = 200;
/** What a place is, so that a yes counts for this place only. */
interface Place { name: string; kind: string; /** What belongs together with it: the words of its form or dialog. */ around: string }
interface Fixed { step: Step; element?: ElementHandle<Element>; place?: Place }

/** Runs in the page. */
function describe(element: Element): Place {
    const labels = (element as HTMLInputElement).labels, text = (e: Element) => (e as HTMLElement).innerText?.trim() ?? "";
    const by = element.getAttribute("aria-labelledby")?.split(/\s+/).map(id => document.getElementById(id)).filter(e => e !== null).map(text).join(" ");
    const name = by || element.getAttribute("aria-label") || (labels?.length ? text(labels[0]) : "") || text(element) || element.getAttribute("placeholder") || element.getAttribute("title") || element.querySelector("img[alt]")?.getAttribute("alt") || element.getAttribute("alt")
        || (element instanceof HTMLInputElement && ["submit","button","reset"].includes(element.type) ? element.value : "");
    const group = element.closest("form,dialog,[role=dialog],[role=alertdialog]");
    return {name:name.replace(/\s+/g," ").slice(0,200),kind:[element.tagName,element.getAttribute("role"),element.getAttribute("type"),element.getAttribute("href"),element.getAttribute("formaction")].join(" "),around:group ? text(group) : ""};
}
const isSame = (a: Place, b: Place, around: boolean) => a.name === b.name && a.kind === b.kind && (!around || a.around === b.around);
const within = <T>(work: Promise<T>, milliseconds: number, why: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work,new Promise<never>((_done,failed) => { timer = setTimeout(() => { failed(new Unfit(why)); },milliseconds); })]).finally(() => { clearTimeout(timer); });
};

/** Leads one browser window for an agent. Only what is here can be done with it: no scripts, no cookies, no tools for developers. */
export function lead(context: BrowserContext, close: () => Promise<void>): Running {
    let current: Page, dialog: Dialog | undefined, asked: (() => void) | undefined;
    const log: string[] = [], note = (line: string) => { log.push(line.slice(0,1000)); if (log.length > logged) log.shift(); };
    /** Addresses can carry what signs somebody in. */
    const plain = (address: string) => address.replace(/[?#].*$/s,"");
    function watch(page: Page) {
        current = page;
        page.setDefaultTimeout(stepMs);
        page.on("dialog",d => { dialog = d; asked?.(); });
        page.on("console",m => { note(m.type() + ": " + m.text()); });
        page.on("pageerror",error => { note("exception: " + error.message); });
        page.on("requestfailed",r => { note("no answer: " + r.method() + " " + plain(r.url()) + " " + (r.failure()?.errorText ?? "")); });
        page.on("response",r => { if (r.status() >= 400) note(r.status() + ": " + r.request().method() + " " + plain(r.url())); });
        // Otherwise a window of the computer opens that nobody closes.
        page.on("filechooser",() => { note("The page asked for a file. CCC cannot give it one yet."); });
        page.on("download",d => { note("The page offered the file " + d.suggestedFilename() + ". It was not saved."); });
        page.on("close",() => { if (current === page) { dialog = undefined; current = context.pages().at(-1) ?? page; } });
    }
    for (const page of context.pages()) watch(page);
    context.on("page",watch);
    current = context.pages()[0];

    /** Until it is done, or the page asks something and waits. */
    async function unlessAsked(work: Promise<unknown>) {
        const asks = new Promise<void>(done => { asked = done; });
        // It ends once the question is answered, or never.
        work.catch(() => undefined);
        try { if (!dialog) await Promise.race([work,asks]); } finally { asked = undefined; }
    }
    /** A click may lead somewhere. */
    const settle = () => unlessAsked(new Promise(done => { setTimeout(done,150); }).then(() => current.waitForLoadState("load",{timeout:settleMs}).catch(() => undefined)));

    /** The text of the page names what is in its fields. A password is none of the agent's business. */
    async function withoutPasswords(text: string) {
        const lines = text.split("\n");
        await Promise.all(lines.map(async (line,i) => {
            const field = /^(\s*- textbox\b.*\[ref=(\w+)\][^:]*): ./.exec(line);
            if (!field) return;
            const isPassword = await current.locator("aria-ref=" + field[2]).evaluate(e => e instanceof HTMLInputElement && e.type === "password",undefined,{timeout:1000}).catch(() => true);
            if (isPassword) lines[i] = field[1] + ": (hidden)";
        }));
        return lines.join("\n");
    }
    const shoot = () => current.screenshot({type:"jpeg",quality:70,scale:"css",timeout:lookMs});
    async function see(tab?: number): Promise<View> {
        const pages = context.pages();
        if (tab !== undefined) {
            if (dialog) throw new Unfit("The page asks something. Answer it first.");
            // The numbers are those of the last list, in which the current page came first.
            const wanted = [current,...pages.filter(p => p !== current)][tab];
            if (!wanted) throw new Unfit("There is no such tab.");
            current = wanted;
            await current.bringToFront();
        }
        const tabs = pages.length > 1 ? {tabs:[current,...pages.filter(p => p !== current)].map((p,i) => i + ": " + p.url())} : {};
        if (dialog) return {address:current.url(),title:"",text:"",dialog:dialog.message(),...tabs};
        const [snapshot,picture,title] = await within(Promise.all([current.ariaSnapshot({mode:"ai",timeout:lookMs}),shoot(),current.title()]),lookMs,"The page does not answer.");
        const text = await withoutPasswords(snapshot);
        return {address:current.url(),title,text:text.length > longest ? text.slice(0,longest) + "\n(cut)" : text,picture,...tabs};
    }

    /** Pictures in which the user finds every place, with as few of them as possible. */
    async function picture(fixed: Fixed[]) {
        const pictures: Buffer[] = [], at = new Map<Fixed,Planned["at"]>();
        // A page that asks something answers nothing else.
        const {width,height} = dialog ? {width:0,height:0} : await current.evaluate(() => ({width:innerWidth,height:innerHeight}));
        for (const one of fixed) if (one.element && !at.has(one)) {
            await one.element.scrollIntoViewIfNeeded({timeout:stepMs});
            pictures.push(await shoot());
            for (const other of fixed) if (other.element && !at.has(other)) {
                const box = await other.element.boundingBox();
                const isInside = box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
                if (box && (isInside || other === one)) at.set(other,{picture:pictures.length - 1,x:box.x / width * 100,y:box.y / height * 100,width:box.width / width * 100,height:box.height / height * 100});
            }
        }
        if (!pictures.length && !dialog) pictures.push(await shoot());
        return {pictures,at,size:{width,height}};
    }
    async function carryOut({step,element}: Fixed) {
        const {text = ""} = step;
        switch (step.do) {
            case "tap": return element!.click({timeout:stepMs});
            case "type": return element!.fill(text,{timeout:stepMs});
            case "choose": { await element!.selectOption({label:text},{timeout:stepMs}); return; }
            case "key": return current.keyboard.press(text);
            case "scroll": return current.evaluate(by => { scrollBy({top:by * innerHeight * 0.8,behavior:"instant"}); },text === "up" ? -1 : 1);
            case "back": { await current.goBack({timeout:navigationMs,waitUntil:"domcontentloaded"}); return; }
            case "answer": { const open = dialog!; dialog = undefined; return text === "yes" ? open.accept() : open.dismiss(); }
        }
    }
    async function plan(steps: Step[]): Promise<Plan> {
        const page = current, address = page.url(), question = dialog?.message();
        if (question !== undefined && steps[0].do !== "answer") throw new Unfit("The page asks: " + question + " Answer it first, with an answer step.");
        if (question === undefined && steps[0].do === "answer") throw new Unfit("The page asks nothing.");
        const fixed: Fixed[] = [];
        for (const [i,step] of steps.entries()) {
            if (!step.ref) { fixed.push({step}); continue; }
            if (question !== undefined) throw new Unfit("The page may change with your answer. Answer first, look, and go on then.");
            const element = await page.locator("aria-ref=" + step.ref).elementHandle({timeout:1000}).catch(() => null);
            if (!element) throw new Unfit("Step " + (i + 1) + ": the page has no place " + step.ref + " any more. Look again with borrowed_see.");
            fixed.push({step,element,place:await element.evaluate(describe)});
        }
        const {pictures,at,size} = await picture(fixed);
        const planned = fixed.map((one): Planned => ({do:one.step.do,...(one.place ? {name:one.place.name} : one.step.do === "answer" ? {name:question} : {}),...(one.step.text === undefined ? {} : {text:one.step.text}),...(at.get(one) ? {at:at.get(one)} : {})}));
        return {steps:planned,pictures,size,address,async run() {
            const changed = "The page is not the same any more as when you asked. Look again with borrowed_see.";
            const still = async ({element,place}: Fixed, around: boolean) => !element || await element.evaluate(e => e.isConnected).catch(() => false) && isSame(await element.evaluate(describe),place!,around);
            // The user agreed to what they saw, so all of it has to be there still.
            if (current !== page || page.url() !== address || dialog?.message() !== question) return {done:0,stopped:changed};
            if (!dialog) for (const one of fixed) if (!await still(one,true)) return {done:0,stopped:changed};
            for (const [done,one] of fixed.entries()) {
                if (done && dialog) return {done,stopped:"The page asks: " + dialog.message()};
                if (done && (current !== page || !await still(one,false))) return {done,stopped:changed};
                try { await unlessAsked(carryOut(one).catch((error: unknown) => { throw new Unfit((error as Error).message.split("\n")[0]); })); }
                catch (error) { return {done,stopped:"Step " + (done + 1) + " did not work: " + (error as Error).message}; }
                await settle();
            }
            return {done:fixed.length};
        }};
    }
    return {
        async open(address) {
            if (dialog) { await dialog.dismiss(); dialog = undefined; }
            await unlessAsked(current.goto(address,{timeout:navigationMs,waitUntil:"load"}));
        },
        see,plan,log:() => [...log],close,
    };
}
