import { h, mark } from "../element";
import { toolIcon } from "./icon";
import { setTip } from "./tip";
import "./choice.css";

export interface ChoiceOption { value: string; label: string; /** The tool whose mark stands there. */ logo?: string }
/** One of a few, all of them in sight. For more, or for rare ones, take `select`. Tells of a change with the usual event on `root`. */
export function choice(label: string, options: ChoiceOption[], {name,value}: {name: string; value?: string}) {
    const made = options.map(o => {
        const box = h("input",{type:"radio",name,value:o.value,checked:o.value === value});
        return {box,root:h("label",{},box,o.logo && toolIcon(o.logo),h("span",{},o.label))};
    });
    return {
        root:h("div",{class:"ui-choice",ariaLabel:label,attrs:{role:"radiogroup"}},...made.map(m => m.root)),
        get value() { return made.find(m => m.box.checked)?.box.value ?? ""; },
        set value(next: string) { for (const {box} of made) box.checked = box.value === next; },
        /** Can be chosen, but does not work now. */
        dim(of: string, why: string) {
            const one = made.find(m => m.box.value === of);
            one?.root.classList.toggle("dim",!!why);
            if (one) {
                setTip(one.root,why);
                mark(one.box,"aria-description",why || undefined);
            }
        },
        focus() { (made.find(m => m.box.checked) ?? made[0])?.box.focus(); },
    };
}
