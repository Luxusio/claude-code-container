import type { BrowserContext, Dialog, ElementHandle, Frame, Page } from "playwright-core";
import { bare, isClipboard, keyOf, type Planned, type Step } from "../domain/index.js";
import { Elsewhere, Unfit, type May, type Plan, type Running, type View } from "../ports/index.js";
import { createBorder, placeOf } from "./border.js";

const navigationMs = 30_000, stepMs = 10_000, lookMs = 15_000, settleMs = 3000;
const longest = 60_000;
/** What a place is, so that a yes counts for this place only. */
interface Place { name: string; /** What a list without a name shows now. */ now?: string; kind: string; /** What tells it from others like it: the words of its row or card. */ row: string; /** What the user reads with it: also those of its form or dialog. */ around: string }
type Spot = ElementHandle<Element>;
interface Fixed { step: Step; element?: Spot; place?: Place; /** Of the part of the page that it is in, if that is of another site. */ site?: string; /** A key goes where this step was. */ after?: Fixed }

/** Runs in the page. */
function describe(element: Element): Place {
    // Nothing has the focus.
    if (element === document.body || element === document.documentElement) return {name:"",kind:"",row:"",around:""};
    const isList = element instanceof HTMLSelectElement, labels = (element as HTMLInputElement).labels, text = (e: Element) => (e as HTMLElement).innerText?.trim() ?? "";
    const by = element.getAttribute("aria-labelledby")?.split(/\s+/).map(id => document.getElementById(id)).filter(e => e !== null).map(text).join(" ");
    const name = by || element.getAttribute("aria-label") || (labels?.length ? text(labels[0]) : "") || (isList ? "" : text(element)) || element.getAttribute("placeholder") || element.getAttribute("title") || element.querySelector("img[alt]")?.getAttribute("alt") || element.getAttribute("alt")
        || (element instanceof HTMLInputElement && ["submit","button","reset"].includes(element.type) ? element.value : "");
    const parents: Element[] = [], called = (e: Element) => e.getAttribute("aria-label") + "\n" + text(e);
    for (let e = element.parentElement; e && e !== document.body; e = e.parentElement) parents.push(e);
    const twins = [...document.querySelectorAll(element.tagName)].filter(e => e !== element && called(e) === called(element));
    /** Says something besides what one can press. */
    const says = (e: Element) => {
        const words = document.createTreeWalker(e,NodeFilter.SHOW_TEXT);
        while (words.nextNode()) if (words.currentNode.nodeValue!.trim() && !words.currentNode.parentElement!.closest("a,button,select,label,script,style,[role=button]")) return true;
        return false;
    };
    // Each holds the ones before it, so the last one that counts says it all.
    const row = Math.max(parents.findIndex(e => e.matches("tr,li,article,[role=row],[role=listitem],[role=article]")),twins.length ? parents.filter(e => !twins.some(t => e.contains(t))).length - 1 : -1);
    const around = Math.max(row,parents.findIndex(e => e.matches("form,dialog,[role=dialog],[role=alertdialog]")),parents.findIndex(says));
    return {name:name.replace(/\s+/g," ").slice(0,200),...(isList ? {now:element.selectedOptions[0]?.label ?? ""} : {}),kind:[element.tagName,element.getAttribute("role"),element.getAttribute("type"),element.getAttribute("href"),element.getAttribute("formaction")].join(" "),row:row < 0 ? "" : text(parents[row]),around:around < 0 ? "" : text(parents[around])};
}
/** What is written beside the place, as far as the user can read it at a glance. */
function rowOf(place?: Place) {
    const row = place?.row.replace(/\s+/g," ").trim() ?? "", rest = place?.name && row.endsWith(place.name) ? row.slice(0,-place.name.length).trim() : row;
    return rest && rest.length <= 80 && rest !== place?.name ? {row:rest} : {};
}
/** Runs in the page. What a tap in the middle of the element really meets: a button in it, or the innermost thing that has a name. */
function met(element: Element): Element {
    const {x,y,width,height} = element.getBoundingClientRect(), above = (e: Element) => e.parentElement ?? (e.getRootNode() as ShadowRoot).host as Element | undefined;
    const press = "a[href],button,input,select,textarea,summary,label,[onclick],[tabindex],[contenteditable],[role=button],[role=link],[role=menuitem],[role=option],[role=tab],[role=checkbox],[role=radio],[role=switch]";
    let hit = document.elementFromPoint(x + width / 2,y + height / 2);
    for (let inner = hit?.shadowRoot?.elementFromPoint(x + width / 2,y + height / 2); inner && inner !== hit; inner = inner.shadowRoot?.elementFromPoint(x + width / 2,y + height / 2)) hit = inner;
    const way: Element[] = [];
    for (let e: Element | undefined = hit ?? undefined; e !== element; e = above(e)) { if (!e) return element; way.push(e); }
    const button = way.find(e => e.matches(press));
    return button ?? (element.matches(press) ? element : way.find(e => (e as HTMLElement).innerText?.trim() || e.getAttribute("aria-label") || e.getAttribute("alt")) ?? element);
}
/** Runs in the page. From the inside also a closed part of the page tells what it is in, and what is put into a slot is where that is. */
function isIn(inner: Element, outer: Element): boolean {
    for (let e: Node | null = inner; e; e = (e as Element).assignedSlot ?? e.parentNode ?? (e instanceof ShadowRoot ? e.host : null)) if (e === outer) return true;
    return false;
}
/** Runs in the page. In a closed part of it only that part itself knows what has the focus. */
const hasFocus = (element: Element) => (element.getRootNode() as Document | ShadowRoot).activeElement === element;
const isSame = (a: Place, b: Place, around: boolean) => a.name === b.name && a.kind === b.kind && a.row === b.row && (!around || a.around === b.around);
/** Whatever `work` does later counts no more. */
export const within = <T>(work: Promise<T>, milliseconds: number, why: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work,new Promise<never>((_done,failed) => { timer = setTimeout(() => { failed(new Unfit(why)); },milliseconds); })]).finally(() => { clearTimeout(timer); });
};

/** Leads one browser window for an agent. Only what is here can be done with it: no scripts, no cookies, no tools for developers. */
export function lead(context: BrowserContext, may: May, close: () => Promise<void>): Running {
    let current: Page;
    /** Who waits for something, and wants to know if a page asks meanwhile. */
    const waiting = new Set<(page: Page) => void>();
    /** A page that asks waits for the answer. Another tab may ask meanwhile. */
    const questions = new Map<Page,Dialog>(), question = () => questions.get(current);
    const border = createBorder(may);
    /** Only the browser itself says in which part of a page an error happened. */
    async function realms(page: Page) {
        const talk = await context.newCDPSession(page), origins = new Map<number,string>();
        talk.on("Runtime.executionContextCreated",({context}) => { origins.set(context.id,context.origin); });
        talk.on("Runtime.exceptionThrown",({exceptionDetails:{executionContextId:id,exception,text}}) => {
            border.failed(page,"exception: " + (exception?.description?.split("\n    at ")[0] ?? (exception && "value" in exception ? String(exception.value) : text)),id === undefined ? "" : origins.get(id) ?? "");
        });
        await talk.send("Runtime.enable");
    }
    function watch(page: Page) {
        current = page;
        page.setDefaultTimeout(stepMs);
        border.watch(page);
        const note = (line: string) => { border.note(placeOf(page.mainFrame()),line); };
        page.on("dialog",d => { questions.set(page,d); for (const tell of waiting) tell(page); });
        page.on("console",m => { void border.said(page,m); });
        page.on("pageerror",error => { border.failed(page,"exception: " + error.message); });
        void realms(page).catch(() => undefined);
        page.on("requestfailed",r => { border.request(page,r,"no answer: " + r.method() + " " + r.url() + " " + (r.failure()?.errorText ?? "")); });
        page.on("response",r => { if (r.status() >= 400) border.request(page,r.request(),r.status() + ": " + r.request().method() + " " + r.url()); });
        // Otherwise a window of the computer opens that nobody closes.
        page.on("filechooser",() => { note("The page asked for a file. CCC cannot give it one yet."); });
        page.on("download",d => { note("The page offered the file " + d.suggestedFilename() + ". It was not saved."); });
        page.on("close",() => { questions.delete(page); if (current === page) { current = context.pages().at(-1) ?? page; } });
    }
    for (const page of context.pages()) watch(page);
    context.on("page",watch);
    current = context.pages()[0];

    /** Until it is done, or the page asks something and waits. */
    async function unlessAsked(work: Promise<unknown>) {
        let tell: ((page: Page) => void) | undefined;
        const asks = new Promise<void>(done => { tell = page => { if (page === current) done(); }; });
        waiting.add(tell!);
        // It ends once the question is answered, or never.
        work.catch(() => undefined);
        try { if (!question()) await Promise.race([work,asks]); } finally { waiting.delete(tell!); }
    }
    /** What a page is asked about itself. The browser sets no limit for that: a page that is busy, or asks the user something, never answers. */
    async function soon<T>(work: Promise<T>, milliseconds = lookMs): Promise<T> {
        const page = current;
        let tell: ((page: Page) => void) | undefined;
        const asks = new Promise<never>((_done,failed) => { tell = one => { if (one === page) failed(new Unfit(askedBy(page,questions.get(page)!.message()) + " Answer it first, with an answer step.")); }; });
        waiting.add(tell!);
        // Only one of them is waited for.
        work.catch(() => undefined);
        asks.catch(() => undefined);
        if (questions.has(page)) tell!(page);
        try { return await within(Promise.race([work,asks]),milliseconds,"The page does not answer."); } finally { waiting.delete(tell!); }
    }
    /** A click may lead somewhere. */
    const settle = () => unlessAsked(new Promise(done => { setTimeout(done,150); }).then(() => current.waitForLoadState("load",{timeout:settleMs}).catch(() => undefined)));

    /** For the user, who may see all of it. */
    const shoot = () => current.screenshot({type:"jpeg",quality:70,scale:"css",timeout:lookMs});
    async function see(tab?: number): Promise<View> {
        const pages = context.pages();
        if (tab !== undefined) {
            if (question()) throw new Unfit("The page asks something. Answer it first.");
            const wanted = pages.at(tab);
            if (!wanted) throw new Unfit("There is no such tab.");
            current = wanted;
            await soon(current.bringToFront());
        }
        const page = current, tabs = pages.length > 1 ? {tabs:pages.map((p,i) => i + ": " + border.address(p) + (p === page ? " (this one)" : ""))} : {};
        const asks = questions.get(page);
        try {
            if (asks) { border.check(page); return {address:bare(page.url()),title:"",text:"",dialog:asks.message(),...tabs}; }
            const [text,picture,title] = await soon(border.looking(page,async closed => Promise.all([border.text(page,closed,lookMs),
                border.picture(closed,() => page.screenshot({type:"jpeg",quality:70,scale:"css",timeout:lookMs})),page.title()])));
            return {address:bare(page.url()),title,text:text.length > longest ? text.slice(0,longest) + "\n(cut)" : text,picture,...tabs};
        } catch (error) {
            // It asked while it was looked at.
            if (!asks && current === page && questions.has(page)) return see();
            // Tabs that opened each other can share one program, and that waits for the answer.
            if (!(error instanceof Elsewhere) && [...questions.keys()].some(p => p !== page)) throw new Unfit("The page does not answer, because another tab asks something and waits. See that tab first: " + tabs.tabs?.filter((_t,i) => pages[i] !== page && questions.has(pages[i])).join(", "));
            throw error instanceof Elsewhere ? new Elsewhere(error.place,tabs.tabs) : error;
        }
    }
    /** A press on something can meet a part of another site in it. */
    async function strangerIn(element: Spot): Promise<string | undefined> {
        const own = await soon(element.ownerFrame());
        // The browser knows every part of another site. The page can hide where it is.
        for (const stranger of current.frames().filter(f => !border.isOpen(f))) {
            let outer: Frame | null = stranger;
            while (outer && outer.parentFrame() !== own) outer = outer.parentFrame();
            if (!outer) continue;
            // One that went meanwhile is nowhere. Of any other that cannot be asked nobody knows.
            const isHere = await soon(outer.frameElement().then(e => e.evaluate(isIn,element))).catch(() => !stranger.isDetached());
            if (isHere) return placeOf(stranger) ?? "another site";
        }
        return undefined;
    }
    /** What a page asks, as far as the agent may know it. */
    const askedBy = (page: Page, asks: string) => border.isOpen(page.mainFrame()) ? "The page asks: " + asks : "A page of a site that the user has not agreed to asks something.";
    /** What a key would go to. */
    async function focused(): Promise<Spot | null> {
        for (let frame = current.mainFrame();;) {
            const all = await Promise.all(frame.childFrames().map(async inner => ({inner,has:await soon(inner.frameElement().then(e => e.evaluate(hasFocus))).catch(() => !inner.isDetached())}))), inner = all.find(f => f.has)?.inner;
            if (!inner) return (await soon(frame.evaluateHandle(() => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return e ?? document.body; }))).asElement();
            if (!border.isOpen(inner)) throw new Unfit("What has the focus is a part of " + (placeOf(inner) ?? "another site") + ", which the user has not agreed to.");
            frame = inner;
        }
    }

    /** Pictures in which the user finds every place, with as few of them as possible. */
    async function picture(fixed: Fixed[]) {
        const pictures: Buffer[] = [], at = new Map<Fixed,Planned["at"]>();
        // A page that asks something answers nothing else.
        const {width,height} = question() ? {width:0,height:0} : await soon(current.evaluate(() => ({width:innerWidth,height:innerHeight})));
        for (const one of fixed) if (one.element && one.place?.kind && !at.has(one)) {
            await soon(one.element.scrollIntoViewIfNeeded({timeout:stepMs}));
            pictures.push(await soon(shoot()));
            for (const other of fixed) if (other.element && other.place?.kind && !at.has(other)) {
                let box = await soon(other.element.boundingBox());
                const isInside = box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
                // The user has to see what the tap meets, not what the agent called it.
                if (other.step.do === "tap" && box && (isInside || other === one)) {
                    other.element = (await soon(other.element.evaluateHandle(met))).asElement() ?? other.element;
                    other.place = await soon(other.element.evaluate(describe));
                    box = await soon(other.element.boundingBox());
                }
                if (box && (isInside || other === one)) at.set(other,{picture:pictures.length - 1,x:box.x / width * 100,y:box.y / height * 100,width:box.width / width * 100,height:box.height / height * 100});
            }
        }
        if (!pictures.length && !question()) pictures.push(await soon(shoot()));
        return {pictures,at,size:{width,height}};
    }
    /** The browser can lay a window of its own over the page, such as a warning. That takes the presses, and nobody else says so. */
    async function reaching(element: Spot | undefined, events: string[], press: () => Promise<void>) {
        const came = element && await soon(element.evaluateHandle((e,events) => {
            const seen = {yes:false,page:e.ownerDocument};
            for (const event of events) e.ownerDocument.defaultView?.addEventListener(event,() => { seen.yes = true; },{capture:true,once:true});
            return seen;
        },events));
        await press();
        // One in a frame of its own has the focus then. A page that is gone was reached.
        if (came && await soon(came.evaluate(s => !s.yes && !s.page.activeElement?.matches("iframe,object,embed"))).catch(() => false)) throw new Unfit("CCC cannot tell whether the page got it. Look with borrowed_see before you do it again. If nothing changed, the browser probably shows a window of its own over the page. Then ask the user to look at the browser window and close that.");
    }
    async function carryOut({step,element}: Fixed) {
        const {text = ""} = step;
        switch (step.do) {
            case "tap": return reaching(element,["pointerdown","mousedown","pointerup","mouseup","click","focus"],() => element!.click({timeout:stepMs}));
            case "type": return element!.fill(text,{timeout:stepMs});
            case "choose": { await element!.selectOption({label:text},{timeout:stepMs}); return; }
            case "key": return reaching(element,["keydown","keypress","input","keyup"],() => within(current.keyboard.press(text),stepMs,"The page does not answer, so nobody knows whether it got the key. Look with borrowed_see before you do it again."));
            case "scroll": return soon(current.evaluate(by => { scrollBy({top:by * innerHeight * 0.8,behavior:"instant"}); },text === "up" ? -1 : 1));
            case "back": { await current.goBack({timeout:navigationMs,waitUntil:"domcontentloaded"}); return; }
            case "answer": { const open = question()!; questions.delete(current); return text === "yes" ? open.accept() : open.dismiss(); }
        }
    }
    async function plan(steps: Step[]): Promise<Plan> {
        const page = current;
        border.check(page);
        const wasAsking = questions.has(page);
        try { return await prepare(page,steps); }
        // It asked meanwhile, and that is why it did not say where things are.
        catch (error) { const asks = questions.get(page); throw asks && !wasAsking ? new Unfit(askedBy(page,asks.message()) + " Answer it first, with an answer step.") : error; }
    }
    async function prepare(page: Page, steps: Step[]): Promise<Plan> {
        const address = page.url(), asks = questions.get(page)?.message();
        if (asks !== undefined && steps[0].do !== "answer") throw new Unfit(askedBy(page,asks) + " Answer it first, with an answer step.");
        if (asks === undefined && steps[0].do === "answer") throw new Unfit("The page asks nothing.");
        const fixed: Fixed[] = [];
        /** Named to the user if it is another one than that of the page. */
        const siteOf = (frame: Frame | null) => { const site = frame ? placeOf(frame) : undefined; return site === undefined || site === placeOf(page.mainFrame()) ? {} : {site}; };
        for (const [i,given] of steps.entries()) {
            const key = given.do === "key" ? keyOf(given.text!) : undefined, step = key === undefined ? given : {...given,text:key};
            if (step.do === "key") {
                if (key === undefined) throw new Unfit("Step " + (i + 1) + ": there is no such key. Keys are letters, digits, signs, Enter, Escape, Tab, Backspace, Delete, Space, ArrowDown and the like, Home, End, PageUp, PageDown and F1 to F12, also with Control, Meta, Shift or Alt, such as Control+A.");
                if (isClipboard(key)) throw new Unfit("Step " + (i + 1) + ": CCC does not touch what the user copied. Write text with a type step.");
                const after = fixed.filter(f => f.step.do !== "scroll").at(-1);
                if (after && !after.element) throw new Unfit("Step " + (i + 1) + ": look first, then press the key, because nobody knows where it goes after a step like that.");
                if (after) { fixed.push({step,after}); continue; }
                const element = await focused();
                fixed.push({step,...(element ? {element,place:await soon(element.evaluate(describe)),...siteOf(await soon(element.ownerFrame()))} : {})});
                continue;
            }
            if (!step.ref) { fixed.push({step}); continue; }
            if (asks !== undefined) throw new Unfit("The page may change with your answer. Answer first, look, and go on then.");
            const element = await page.locator("aria-ref=" + step.ref).elementHandle({timeout:1000}).catch(() => null);
            const frame = element && await soon(element.ownerFrame());
            if (!element || !frame || !border.isOpen(frame)) throw new Unfit("Step " + (i + 1) + ": the page has no place " + step.ref + " any more. Look again with borrowed_see.");
            const stranger = await strangerIn(element);
            if (stranger) throw new Unfit("Step " + (i + 1) + ": this place has a part of " + stranger + " in it, which the user has not agreed to. Take a smaller place" + (stranger.includes("//") ? ", or ask for it with device_borrow." : "."));
            fixed.push({step,element,place:await soon(element.evaluate(describe)),...siteOf(frame)});
        }
        const {pictures,at,size} = await picture(fixed);
        // A key after other steps goes to where the last of them was.
        for (const one of fixed) if (one.after) { one.element = one.after.element; one.place = one.after.place; one.site = one.after.site; const spot = at.get(one.after); if (spot) at.set(one,spot); }
        const planned = fixed.map((one): Planned => ({do:one.step.do,...(one.place ? {name:one.place.name || one.place.now} : one.step.do === "answer" && one === fixed[0] ? {name:asks} : {}),...rowOf(one.place),...(one.site === undefined ? {} : {site:one.site}),...(one.step.text === undefined ? {} : {text:one.step.text}),...(at.get(one) ? {at:at.get(one)} : {})}));
        return {steps:planned,pictures,size,address,async run() {
            const changed = "The page is not the same any more as when you asked. Look again with borrowed_see.";
            const still = async ({element,place}: Fixed, around: boolean) => !element || await soon(element.evaluate(e => e.isConnected)).catch(() => false) && isSame(await soon(element.evaluate(describe)),place!,around);
            // The user agreed to what they saw, so all of it has to be there still.
            const isThere = async ({step,element}: Fixed) => step.do !== "key" || !element || await focused().then(e => e && soon(e.evaluate((a,b) => a === b,element))).catch(() => false) === true;
            border.check(page);
            let done = 0;
            // A question that came meanwhile is why nothing else could be asked of the page.
            const stop = (why = changed) => ({done,stopped:questions.has(page) && (done || asks === undefined) ? askedBy(page,questions.get(page)!.message()) : why});
            if (current !== page || page.url() !== address || questions.get(page)?.message() !== asks) return stop();
            try {
                if (!questions.has(page)) for (const one of fixed) if (!await still(one,true) || !one.after && !await isThere(one)) return stop();
                for (const one of fixed) {
                    if (done) {
                        if (question() && one.step.do !== "answer") return {done,stopped:askedBy(current,question()!.message())};
                        if (current !== page || !border.isOpen(page.mainFrame()) || !await still(one,false)) return stop();
                        if (one.step.do === "answer" && !question()) return {done,stopped:"Step " + (done + 1) + ": the page asked nothing."};
                        if (!await isThere(one)) return stop("Step " + (done + 1) + ": the focus is somewhere else now, so the key was not pressed. Look again with borrowed_see.");
                    }
                    // It could have come meanwhile. Where a key goes was asked just now.
                    if (one.element && one.step.do !== "key" && await strangerIn(one.element).catch(() => "unknown")) return stop();
                    try { await unlessAsked(carryOut(one).catch((error: unknown) => { throw new Unfit((error as Error).message.split("\n")[0]); })); }
                    catch (error) { return {done,stopped:"Step " + (done + 1) + " did not work: " + (error as Error).message}; }
                    await settle();
                    done++;
                }
            } catch (error) { return stop((error as Error).message.split("\n")[0]); }
            return {done:fixed.length};
        }};
    }
    return {
        async open(address) {
            const asks = question();
            if (asks) { questions.delete(current); await asks.dismiss(); }
            await unlessAsked(current.goto(address,{timeout:navigationMs,waitUntil:"load"}));
        },
        shows:site => placeOf(current.mainFrame()) === site ? "front" : current.frames().some(f => placeOf(f) === site) ? "part" : undefined,see,plan,log:border.log,close,
    };
}
