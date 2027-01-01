import type { GraphRow } from "../../src/git/domain/model";
import { h, icon, bare } from "../ui";
import type { Git } from "./git";
import "./icons";

type Ref = GraphRow["refs"][number];
/** One name beside a commit. A branch that is at the same commit here and on its remotes has one label for all of them. */
export interface Label { name: string; refs: Ref[]; current: boolean }
const order = ["head","remote","tag","stash"];
const signs: Record<Ref["kind"],[icon: string, word: string]> = {head:["computer","이 컴퓨터"],remote:["cloud","원격"],tag:["tag","태그"],stash:["stash","Stash"]};

/** `remotes`: the names of all remotes. They can hold a slash as well as the names of branches. */
export function labelsOf(refs: readonly Ref[], remotes: readonly string[]): Label[] {
    const labels: Label[] = [], own = new Map<string,Label>(), longest = [...remotes].sort((a,b) => b.length - a.length);
    for (const ref of [...refs].sort((a,b) => Number(b.current ?? false) - Number(a.current ?? false) || order.indexOf(a.kind) - order.indexOf(b.kind))) {
        const remote = ref.kind === "remote" && longest.find(name => ref.name.startsWith(name + "/"));
        const same = remote ? own.get(ref.name.slice(remote.length + 1)) : undefined;
        if (same) {
            same.refs.push(ref);
            continue;
        }
        const label = {name:ref.name,refs:[ref],current:!!ref.current};
        labels.push(label);
        if (ref.kind === "head") own.set(ref.name,label);
    }
    return labels;
}
/** The labels of a commit as they stand in the graph, `most` of them. What can be done with a branch in the list can be done here too. */
export function drawLabels(git: Git, refs: readonly Ref[], most: number) {
    const labels = labelsOf(refs,git.folder.refs?.remoteNames ?? []), {branches} = git;
    const openMenu = (at: HTMLElement, {refs:[ref]}: Label) => {
        const item = branches.find(ref.kind,ref.name);
        if (item) branches.menu(item,at);
    };
    const drawn = labels.slice(0,most).map(label => {
        const {refs:[ref]} = label, kinds = [...new Set(label.refs.map(r => r.kind))];
        const node = h("span",{class:["ref",...kinds,label.current && "now"].filter(Boolean).join(" "),
            // Without a branch this name only tells where one is.
            tip:label.current && ref.name === "HEAD" ? "현재 위치 (브랜치 없음)" : label.refs.map(r => signs[r.kind][1] + ": " + r.name).join("\n") + (label.current ? "\n현재 브랜치" : ref.kind === "head" || ref.kind === "remote" ? "\n더블클릭하면 전환합니다. 다른 브랜치에 끌어다 놓으면 합칠 수 있습니다." : ""),
            onclick(event) {
                // The graph row was drawn anew after the first of the two clicks.
                if (event.detail < 2) return;
                event.stopPropagation();
                const item = branches.find(ref.kind,ref.name);
                if (item) branches.open(item);
            },
            oncontextmenu(event) {
                event.preventDefault();
                event.stopPropagation();
                openMenu(node,label);
            }},label.current && icon("check"),h("span",{},label.name),...kinds.map(kind => icon(signs[kind][0])));
        if (ref.kind === "head" || ref.kind === "remote") git.drag.join(node,() => branches.find(ref.kind,ref.name));
        return node;
    });
    const rest = labels.slice(most);
    if (!rest.length) return drawn;
    const more = bare({class:"ref rest",tabIndex:-1,tip:rest.map(l => l.name).join("\n"),onclick(event) {
        event.stopPropagation();
        const here = git.choices.now("folder");
        git.menu(more,rest.map(label => ({label:label.name,icon:signs[label.refs[0].kind][0],run:() => { setTimeout(() => { if (here() && git.folder.visible && more.isConnected && more.checkVisibility?.() !== false) openMenu(more,label); }); }})));
    }},"+" + rest.length);
    return [...drawn,more];
}
