import type { ConsoleMessage, Frame, Page, Request } from "playwright-core";
import { bare, siteOf } from "../domain/index.js";
import { Elsewhere, Unfit, type May } from "../ports/index.js";

/** What a frame without an address of its own shows was written by the page around it. */
export function placeOf(frame: Frame): string | undefined {
    const address = frame.url(), parent = frame.parentFrame();
    return parent && (!address || /^(about|data):/.test(address)) ? placeOf(parent) : siteOf(address.replace(/^blob:/,""));
}
/** As the text of a page writes the value of a field: alone at the end of a line. */
const written = (value: string) => [value,"\"" + value.replace(/[\\"]/g,"\\$&") + "\""];
const unclear = "(lines that may be from a part of another site are left out)";
/** Shorter ones would also hide words that are none. */
const surelyNoWord = 4;

/** Whatever of a page leaves for an agent goes through here, so that it only gets what the user agreed to. */
export function createBorder(may: May) {
    /** A frame that goes to a further site, or could not be asked, spoils the look under way. */
    let strays = 0;
    const isOpen = (frame: Frame) => { const place = placeOf(frame); return place !== undefined && may(place); };
    /** Throws unless the page is one of the agreed sites. */
    function check(page: Page) {
        const place = placeOf(page.mainFrame());
        if (place === undefined) throw new Unfit("The page is empty, or the browser shows an error of its own. Open an address with device_borrow.");
        if (!may(place)) throw new Elsewhere(place);
    }
    /** Runs `look` until no further site came into the page meanwhile. */
    async function looking<T>(page: Page, look: (closed: Set<Frame>) => Promise<T>): Promise<T> {
        for (let i = 0; i < 4; i++) {
            check(page);
            const before = strays;
            const seen = await look(new Set(page.frames().filter(f => f !== page.mainFrame() && !isOpen(f))));
            check(page);
            if (strays === before) return seen;
        }
        throw new Unfit("The page keeps loading. Look again in a moment.");
    }
    async function passwords(page: Page, closed: Set<Frame>) {
        const all = await Promise.all(page.frames().filter(f => !closed.has(f)).map(f => f.locator("input[type=password]").evaluateAll(fields => fields.map(e => (e as HTMLInputElement).value)).catch(() => { strays++; return []; })));
        return all.flat().map(v => v.replace(/[\u200b\u00ad]/g,"").replace(/\s+/g," ").trim()).filter(Boolean);
    }
    /** Without other sites in it, values of passwords, and what addresses carry. */
    async function text(page: Page, closed: Set<Frame>, timeout: number) {
        const before = await passwords(page,closed), raw = await page.ariaSnapshot({mode:"ai",timeout}), secrets = [...new Set([...before,...await passwords(page,closed)])];
        const ends = secrets.flatMap(written).map(v => ": " + v), long = secrets.filter(v => v.length >= surelyNoWord).flatMap(v => [v,written(v)[1].slice(1,-1)]);
        const lines: string[] = [];
        let left: number | undefined;
        for (const line of raw.split("\n")) {
            const depth = line.search(/\S/);
            if (left !== undefined && depth > left) continue;
            left = undefined;
            if (/^\s*- '?iframe\b/.test(line)) {
                const ref = /.*\[ref=(\w+)\]/.exec(line)?.[1], inner = ref && await page.locator("aria-ref=" + ref).elementHandle({timeout:1000}).then(e => e?.contentFrame()).catch(() => undefined);
                if (!inner || closed.has(inner) || !isOpen(inner)) {
                    left = depth;
                    const site = inner ? placeOf(inner) : undefined;
                    lines.push(line.slice(0,depth) + "- iframe: " + (site ? "(a part of " + site + ", which the user has not agreed to. device_borrow with this address asks them.)" : "(not shown)"));
                    continue;
                }
            }
            const secret = ends.find(e => line.endsWith(e)), link = /^(\s*- \/(?:url|baseURI): )(.*)$/.exec(line);
            let own = secret ? line.slice(0,-secret.length) + ": (hidden)" : link ? link[1] + bare(link[2]) : line;
            for (const value of long) own = own.replaceAll(value,"(hidden)");
            lines.push(own);
        }
        return lines.join("\n");
    }
    /** A picture without what other sites show. They are hidden from the inside, because a page can hold and move them in many ways. */
    async function picture(closed: Set<Frame>, shoot: () => Promise<Buffer>) {
        const cover = (on: boolean) => Promise.all([...closed].map(f => f.evaluate(on => {
            const {style} = document.documentElement;
            if (on) style.setProperty("display","none","important"); else style.removeProperty("display");
        },on).catch(() => { if (on && !f.isDetached()) strays++; })));
        await cover(true);
        try { return await shoot(); } finally { await cover(false); }
    }
    /** Lines of the log, each with the site it is from. */
    const lines: {site?: string; line: string}[] = [], longestLog = 200;
    /** Pages that held a part of another site since they were opened. */
    const mixed = new WeakSet<Page>();
    const note = (site: string | undefined, line: string) => { lines.push({site,line:new Date().toLocaleTimeString("en-GB") + " " + line.replace(/\bhttps?:\/\/[^\s"'<>]+/g,bare).slice(0,1000)}); if (lines.length > longestLog) lines.shift(); };
    const leftOut = (site: string | undefined) => { if (!lines.at(-1)?.line.endsWith(unclear)) note(site,unclear); };
    return {
        check,looking,text,picture,isOpen,note,
        /** A part of another site can run a script of the agreed one. What it wrote knows in which part that was. */
        async said(page: Page, message: ConsoleMessage) {
            // The page can have gone on to another one before the answer is there.
            const {url} = message.location(), line = message.type() + ": " + message.text(), site = placeOf(page.mainFrame());
            if (!mixed.has(page)) { note(site,line); return; }
            const from = siteOf(url), part = await message.args()[0]?.evaluate(() => origin).catch(() => undefined);
            if (part !== undefined && may(part) && from !== undefined && may(from)) note(site,line); else leftOut(site);
        },
        /** `realm`: in which part of the page it happened. Without that it counts only while the page has no part of another site. */
        failed(page: Page, line: string, realm?: string) {
            const site = placeOf(page.mainFrame());
            // Each error comes in both ways.
            if (mixed.has(page) !== (realm !== undefined)) return;
            const from = realm === undefined ? site : siteOf(realm);
            if (from !== undefined && may(from)) note(site,line); else leftOut(site);
        },
        request(page: Page, request: Request, line: string) {
            let site: string | undefined;
            try { site = request.isNavigationRequest() ? siteOf(request.url()) : placeOf(request.frame()); } catch { site = placeOf(page.mainFrame()); }
            note(site,line);
        },
        log:() => lines.flatMap(({site,line}) => site !== undefined && may(site) ? [line] : []),
        watch(page: Page) {
            page.on("framenavigated",frame => {
                if (frame === page.mainFrame()) mixed.delete(page);
                if (isOpen(frame)) return;
                strays++;
                if (frame !== page.mainFrame()) mixed.add(page);
            });
        },
        /** For the list of tabs. */
        address(page: Page) { const site = placeOf(page.mainFrame()); return site === undefined ? "(empty)" : may(site) ? bare(page.url()) : site; },
    };
}
