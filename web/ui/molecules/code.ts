import { iconButton } from "../atoms/button";
import { icon } from "../atoms/icon";
import { hideTip, showTip } from "../atoms/tip";
import { h } from "../element";

/** A command, an address or a key that the user takes along: whole, however long it is, with a button that copies it.
 *  `name`: what it is, for the button, such as "명령". */
export function code(text: string, name: string) {
    const content = h("code",{},text), said = h("span",{class:"ui-said",attrs:{role:"status"}});
    let reset: ReturnType<typeof setTimeout> | undefined;
    const live = (el: Element) => el.isConnected && el.checkVisibility?.({visibilityProperty:true}) !== false;
    const copy: HTMLButtonElement = iconButton("copy",name + " 복사",async () => {
        clearTimeout(reset);
        let done = true;
        try { await navigator.clipboard.writeText(text); }
        catch {
            done = false;
            if (live(content)) getSelection()?.selectAllChildren(content);
        }
        if (!live(copy)) return;
        said.textContent = done ? "복사했습니다." : "복사하지 못했습니다. 골라 둔 글을 직접 복사하세요.";
        copy.querySelector("svg")?.replaceWith(icon(done ? "check" : "copy"));
        showTip(copy,said.textContent);
        reset = setTimeout(() => {
            hideTip(copy);
            said.textContent = "";
            copy.querySelector("svg")?.replaceWith(icon("copy"));
        },done ? 1500 : 5000);
    });
    return h("div",{class:"ui-code"},content,copy,said);
}
