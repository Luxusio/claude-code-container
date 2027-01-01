import { withParticle } from "../app/particle";
import type { Branch } from "../../src/git/domain/model";
import type { MenuItem } from "../ui";
import type { Reference } from "./branches";
import type { Git } from "./git";
import { toward } from "./words";

type Held = {branch: Branch; remote: boolean};
const kind = "application/x-ccc-branch";
const held = (item?: Reference) => item && "branch" in item ? item : undefined;

/** Pulls one branch onto another one. Where it is dropped, a menu names what the two can do. */
export class Drag {
    private source: Held | undefined;
    private target: HTMLElement | undefined;
    constructor(private readonly git: Git) {}
    private unmark() {
        this.target?.classList.remove("drop");
        this.target = undefined;
    }
    clear() { this.source = undefined; this.unmark(); }
    /** What dropping `from` on `to` offers. Git merges into the present branch only, so another one is switched to first. */
    offers(from: Held, to: Held): MenuItem[] {
        const {branchActions:act} = this.git, a = from.branch, b = to.branch;
        if (a.ref === b.ref) return [];
        if (b.current) return [{label:`${withParticle(a.name,"을","를")} ${b.name}에 병합`,run:() => act.merge(a.ref,a.name)},
            {label:`${withParticle(b.name,"을","를")} ${a.name} 위로 rebase`,run:() => act.rebase(a.ref)}];
        const onto = {label:`${withParticle(a.name,"을","를")} ${b.name} 위로 rebase`,run:() => act.rebase(b.ref)};
        const into = {label:`${toward(b.name)} 전환한 뒤 ${a.name} 병합`,run:() => act.switchTo(b,target => act.merge(a.ref,a.name,undefined,undefined,{target}))};
        return [...(to.remote ? [] : [into]),...(a.current ? [onto] : [])];
    }
    /** Makes an element that stands for a branch a part of this. The branch is looked up when it is needed. */
    join(node: HTMLElement, find: () => Reference | undefined) {
        const offered = () => {
            const to = held(find());
            return this.source && to ? this.offers(this.source,to) : [];
        };
        const over = (event: DragEvent) => event.dataTransfer?.types.includes(kind) && offered().length > 0;
        node.draggable = true;
        node.addEventListener("dragstart",event => {
            this.unmark();
            const source = held(find());
            if (!source || !event.dataTransfer) { this.source = undefined; return event.preventDefault(); }
            this.source = source;
            event.stopPropagation();
            event.dataTransfer.effectAllowed = "link";
            event.dataTransfer.setData(kind,"");
            event.dataTransfer.setData("text/plain",source.branch.name);
        });
        node.addEventListener("dragend",() => { this.clear(); });
        node.addEventListener("dragover",event => {
            if (!over(event)) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer!.dropEffect = "link";
            if (this.target !== node) {
                this.unmark();
                this.target = node;
                node.classList.add("drop");
            }
        });
        node.addEventListener("dragleave",() => {
            node.classList.remove("drop");
            if (this.target === node) this.target = undefined;
        });
        node.addEventListener("drop",event => {
            this.unmark();
            node.classList.remove("drop");
            if (!over(event)) return;
            event.preventDefault();
            event.stopPropagation();
            this.git.menu(node,offered());
            this.source = undefined;
        });
    }
}
