// How a panel looks inside the merged page. Shared by the checks of this area.
/** Texts in `selector` with less contrast than WCAG AA asks for. Overlays with transparency are mixed. */
exports.contrast = (page, selector) => page.evaluate(selector => {
    const parse = text => { const [r,g,b,a = 1] = text.match(/[\d.]+/g).map(Number); return [r,g,b,a]; };
    const over = ([r,g,b,a], [x,y,z]) => [r * a + x * (1 - a),g * a + y * (1 - a),b * a + z * (1 - a),1];
    const light = ([r,g,b]) => [r,g,b].map(c => (c /= 255) <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum,c,i) => sum + c * [.2126,.7152,.0722][i],0);
    const back = item => item ? over(parse(getComputedStyle(item).backgroundColor),back(item.parentElement)) : [255,255,255,1];
    const found = [];
    for (const item of document.querySelector(selector).querySelectorAll("*")) {
        if (item.disabled || !item.checkVisibility() || ![...item.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || ["STYLE","OPTION"].includes(item.tagName)) continue;
        const under = back(item), [a,b] = [light(over(parse(getComputedStyle(item).color),under)),light(under)].sort((x,y) => y - x);
        const ratio = (a + .05) / (b + .05);
        if (ratio < 4.5) found.push(item.textContent.slice(0,40) + " " + ratio.toFixed(1));
    }
    return found;
},selector);
/** Rules of other panels that name a class used in `selector`. `own` are the starts of the own class names, also of domain parts. */
exports.foreign = (page, selector, own) => page.evaluate(([selector,own]) => {
    const view = document.querySelector(selector), names = [...new Set([view,...view.querySelectorAll("[class]")].flatMap(e => [...e.classList]))];
    // The shared parts of web/ui, with the short words that say how a part of them is shown.
    const shared = /^(ui-|glyph$|icon$)/, state = ["plain","main","danger","quiet","off","good","wait","bad","low","state","outside","unsure","defect","info","end"];
    const mine = names.filter(n => own.some(o => n.startsWith(o))), found = names.filter(n => !mine.includes(n) && !shared.test(n) && !state.includes(n)).map(n => "class " + n);
    const named = (rule, name) => new RegExp("\\." + name + "(?![\\w-])").test(rule);
    const visit = rules => { for (const rule of rules) {
        if (rule.cssRules) visit(rule.cssRules);
        for (const part of (rule.selectorText ?? "").split(",")) {
            // A rule that starts at another panel does not reach this one.
            if (mine.some(n => named(part,n)) && !own.some(o => part.includes("." + o))) found.push(part);
        }
    } };
    for (const sheet of document.styleSheets) visit(sheet.cssRules);
    return found;
},[selector,own]);
