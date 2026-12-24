import { h } from "../ui/element";

/** How much of something is done, between 0 and 1. With a value it is large and says it in the middle, otherwise `label` says it. */
export function ring(part: number, {label,value}: {label?: string; value?: string}) {
    const made = h("span",{class:"home-ring",data:value === undefined ? {} : {large:""},attrs:label ? {role:"img","aria-label":label} : {}},value !== undefined && h("b",{},value));
    made.style.setProperty("--part",String(Math.max(0,Math.min(1,part)) * 100) + "%");
    return made;
}
