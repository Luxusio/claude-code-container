// What a page looks like in both themes, measured on what the browser computes. Used by web-theme.cjs, and by every other check of
// the real page when THEME_LOOK names a file: it then gets each state that the check walks through, see web-support.cjs.
const { appendFileSync } = require("node:fs");

/** Runs in the page. Returns text with less than 4.5, and marks, dots and edges of controls with less than 3 (WCAG 2.2 AA).
 *  Not in the terminal, where xterm sees to it, and not in a panel that still has colors of its own (`staysDark`). */
function measure() {
    const canvas = window.themeCanvas ??= new OffscreenCanvas(1,1).getContext("2d",{willReadFrequently:true}), known = window.themeColors ??= new Map();
    /** Any color of CSS as numbers. Opacity is 0 to 1. */
    const parse = text => {
        if (!known.has(text)) {
            const plain = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(text);
            canvas.clearRect(0,0,1,1);
            canvas.fillStyle = text;
            if (!plain) canvas.fillRect(0,0,1,1);
            const [r,g,b,a] = plain ? [plain[1],plain[2],plain[3],plain[4] ?? 1].map(Number) : canvas.getImageData(0,0,1,1).data;
            known.set(text,[r,g,b,plain ? a : a / 255]);
        }
        return known.get(text);
    };
    const mix = (front, back, part) => front.map((v,i) => v * part + back[i] * (1 - part));
    const over = ([r,g,b,a], back) => mix([r,g,b],back,a);
    const level = color => {
        const [r,g,b] = color.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
    };
    const contrast = (a, b) => {
        const [low,high] = [level(a),level(b)].sort((x,y) => x - y);
        return (high + .05) / (low + .05);
    };
    const above = e => e.parentElement ?? e.getRootNode().host;
    const styles = new Map(), styleOf = e => styles.get(e) ?? styles.set(e,getComputedStyle(e)).get(e);
    const grounds = new Map();
    /** The ground of an element, with everything that shines through. */
    const ground = e => {
        if (!e) return parse(getComputedStyle(document.body).backgroundColor).slice(0,3);
        if (!grounds.has(e)) {
            const back = ground(above(e)), {backgroundColor,opacity} = styleOf(e);
            grounds.set(e,mix(over(parse(backgroundColor),back),back,Number(opacity)));
        }
        return grounds.get(e);
    };
    /** How a color inside of an element is seen on the ground behind it. */
    const seen = (e, color, more = 1) => {
        let part = more;
        for (let at = e; at; at = above(at)) part *= Number(styleOf(at).opacity);
        const [r,g,b,a] = parse(color);
        return over([r,g,b,a * part],ground(e));
    };
    const found = [], name = e => e ? e.tagName.toLowerCase() + [...e.classList].map(c => "." + c).join("") : "";
    const low = (kind, e, value, least) => {
        if (value < least - .005) found.push(`${kind} ${value.toFixed(2)} ${name(above(above(e) ?? e))} > ${name(above(e))} > ${name(e)} "${e.textContent.trim().slice(0,24)}"`);
    };
    const off = e => e.closest(":disabled,[aria-disabled=true],[aria-busy=true]");
    const visit = root => {
        for (const e of root.querySelectorAll("*")) {
            if (e.shadowRoot) visit(e.shadowRoot);
            if (["STYLE","SCRIPT","OPTION","IFRAME"].includes(e.tagName) || e.closest(".xterm,.theme-dark") || off(e)) continue;
            if (!e.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
            // The box that the browser shows for it is in the colors of the system. A frame needs its name for screen readers.
            if (e.title && e.tagName !== "IFRAME") found.push(`title of the browser ${name(above(e))} > ${name(e)} "${e.title.slice(0,30)}"`);
            const style = styleOf(e), {width,height} = e.getBoundingClientRect();
            if (width < 2 || height < 2) if (!(e instanceof SVGElement)) continue;
            const svg = e instanceof SVGElement, front = c => contrast(seen(e,c),ground(e));
            // A letter in a drawing stands on the filled circle that was drawn right before it.
            const below = e.matches("text") && e.previousElementSibling?.matches("circle") ? styleOf(e.previousElementSibling).fill : "none";
            const drawnOn = below === "none" ? ground(e) : seen(e.previousElementSibling,below);
            if ([...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) low("text",e,svg ? contrast(over(parse(style.fill),drawnOn),drawnOn) : front(style.color),4.5);
            for (const part of ["::before","::after"]) {
                const own = getComputedStyle(e,part);
                if (/^"[^"\s]+"$/.test(own.content)) low("sign",e,front(own.color),3);
            }
            if (svg) {
                if (!e.matches("path,line,rect,circle,ellipse,polygon,polyline") || e.closest("defs,clipPath,marker,.node:not(.checkout)") && e.matches("rect")) continue;
                // Put out of sight on purpose while one session of the graph is looked at.
                if (e.matches(".picked .edge:not(.near)")) continue;
                const drawn = [["stroke",style.stroke],["fill",style.fill]].filter(([,c]) => c !== "none" && parse(c)[3] > 0);
                if (drawn.length) low("mark",e,Math.max(...drawn.map(([k,c]) => contrast(seen(e,c,Number(style[k + "Opacity"])),ground(e)))),3);
                continue;
            }
            if (e.matches("input,textarea") && !e.value && e.placeholder) {
                const hint = getComputedStyle(e,"::placeholder");
                low("hint",e,contrast(seen(e,hint.color,Number(hint.opacity)),ground(e)),4.5);
            }
            const around = ground(above(e)), fill = contrast(ground(e),around);
            const ring = style.borderTopStyle !== "none" && parseFloat(style.borderTopWidth) > 0 && parse(style.borderTopColor)[3] > 0;
            if (e.matches("button,select,textarea,input:not([type=checkbox],[type=radio],[type=range])") && ring)
                low("edge",e,Math.max(fill,contrast(over(parse(style.borderTopColor),around),around)),3);
            // A box to tick has an edge while it is empty, a switch is always filled.
            if (e.matches("input[type=checkbox]") && style.appearance === "none") low("switch",e,ring ? Math.max(fill,contrast(over(parse(style.borderTopColor),around),around)) : fill,3);
            if (width <= 12 && height <= 12 && style.borderRadius === "50%" && parse(style.backgroundColor)[3] > 0) low("dot",e,fill,3);
        }
    };
    if (document.body) visit(document);
    return found;
}
/** In the page: measures both themes and puts the one of the user back before anything is painted. */
const both = `(() => {
    const measure = ${measure}, root = document.documentElement, before = root.dataset.theme;
    // A color on its way from one theme to the other says nothing.
    const still = document.createElement("style");
    still.textContent = "*,*::before,*::after{transition:none!important}";
    document.head.append(still);
    const all = ["light","dark"].flatMap(theme => { root.dataset.theme = theme; return measure().map(line => theme + " " + line); });
    root.dataset.theme = before;
    still.remove();
    return all;
})()`;

/** Text, marks and edges that are hard to see in one of the themes, now. */
exports.faint = async page => {
    // The one thin line is light on purpose. It has to be strong for whoever asks the system for more contrast, like in web-theme.test.ts.
    const usual = (await page.evaluate(both)).filter(line => !/^(light|dark) edge /.test(line));
    await page.emulateMedia({contrast:"more"});
    try { return [...new Set([...usual,...await page.evaluate(both)])]; }
    finally { await page.emulateMedia({contrast:null}); }
};
/** Writes what is hard to see in any state of the pages of this context into a file. */
exports.follow = async (context, file) => {
    const told = new Set();
    await context.exposeFunction("themeFound",lines => {
        for (const line of lines) if (!told.has(line)) { told.add(line); appendFileSync(file,line + "\n"); }
    });
    await context.addInitScript(`if (window === top) {
        let changed = true;
        new MutationObserver(() => { changed = true; }).observe(document,{childList:true,subtree:true,attributes:true});
        setInterval(() => {
            if (!changed || !document.body) return;
            const found = ${both};
            if (found.length) window.themeFound(found);
            // Its own change of the theme is no change of the page.
            setTimeout(() => { changed = false; });
        },300);
    }`);
};
