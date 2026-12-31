import { button } from "../atoms/button";
import { files } from "../atoms/file";
import { h } from "../element";

/** A button that asks for a file and the name of the chosen one beside it. `control` is what a `field` names. */
export function fileField({accept,name,onchange}: {accept: string; name?: string; onchange?(file: File | undefined): void}) {
    const chosen = h("span",{class:"ui-quiet ui-clip"},"고른 파일 없음");
    let file: File | undefined;
    const hidden = files({accept,...(name ? {name} : {}),onchange([next]) {
        file = next;
        chosen.textContent = next?.name ?? "고른 파일 없음";
        onchange?.(next);
    },oncancel() {
        if (!file) return;
        try {
            const kept = new DataTransfer();
            kept.items.add(file);
            hidden.files = kept.files;
        } catch {
            file = undefined;
            chosen.textContent = "고른 파일 없음";
            onchange?.(undefined);
        }
    }});
    const control = button("파일 고르기",() => {
        // The browser tells nothing when the same file is chosen again, but it can have been written anew since, and then the first one can't be read.
        hidden.value = "";
        hidden.click();
    });
    return {root:h("div",{class:"ui-file"},control,chosen,hidden),control,get file() { return file; }};
}
