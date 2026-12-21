import type { LayoutNode } from "./layout.js";

type Tabs = Extract<LayoutNode,{tabs: string[]}>;
type Split = Extract<LayoutNode,{split: string}>;
export type Side = "center" | "left" | "right" | "above" | "below";
const isTabs = (node: LayoutNode): node is Tabs => "tabs" in node;
export const panelsOf = (node: LayoutNode): string[] => isTabs(node) ? node.tabs : (node as Split).children.flatMap(panelsOf);
const own = new Set(["split","children","sizes"]);
const plain = (node: LayoutNode) => Object.keys(node).every(key => own.has(key));

/** Removes empty groups and needless nesting. A split with settings of its own stays. */
function tidy(node: LayoutNode): LayoutNode | undefined {
    if (isTabs(node)) return node.tabs.length ? node.active === undefined || node.tabs.includes(node.active) ? node : {...node,active:node.tabs[0]} : undefined;
    const {split,children,sizes,...rest} = node as Split;
    const total = sizes?.reduce((a,b) => a + b,0) ?? children.length;
    const kept = children.flatMap((child,i): {node: LayoutNode; size: number}[] => {
        const next = tidy(child), size = (sizes?.[i] ?? 1) / total;
        if (!next) return [];
        if (isTabs(next) || (next as Split).split !== split || !plain(next)) return [{node:next,size}];
        const inner = next as Split, sum = inner.sizes?.reduce((a,b) => a + b,0) ?? inner.children.length;
        return inner.children.map((c,k) => ({node:c,size:size * (inner.sizes?.[k] ?? 1) / sum}));
    });
    if (!kept.length) return undefined;
    if (kept.length === 1 && !Object.keys(rest).length) return kept[0].node;
    if (kept.length === children.length && kept.every((k,i) => k.node === children[i])) return node;
    return {...rest,split,sizes:kept.map(k => Math.round(k.size * 1000) / 1000 || 0.001),children:kept.map(k => k.node)};
}
function without(node: LayoutNode, panel: string): LayoutNode {
    if (isTabs(node)) return node.tabs.includes(panel) ? {...node,tabs:node.tabs.filter(t => t !== panel)} : node;
    const split = node as Split, children = split.children.map(c => without(c,panel));
    return children.every((c,i) => c === split.children[i]) ? node : {...split,children};
}
function at(node: LayoutNode, path: number[], change: (target: LayoutNode) => LayoutNode): LayoutNode {
    if (!path.length) return change(node);
    const split = node as Split;
    return {...split,children:split.children.map((c,i) => i === path[0] ? at(c,path.slice(1),change) : c)};
}
/** The path of the group that holds this panel. */
export function groupOf(root: LayoutNode, panel: string): number[] | undefined {
    if (isTabs(root)) return root.tabs.includes(panel) ? [] : undefined;
    for (const [i,child] of (root as Split).children.entries()) { const inner = groupOf(child,panel); if (inner) return [i,...inner]; }
    return undefined;
}
/** Brings a panel to the front of its group. */
export const frontPanel = (root: LayoutNode, panel: string): LayoutNode => at(root,groupOf(root,panel) ?? [],group => isTabs(group) && group.tabs.includes(panel) && (group.active ?? group.tabs[0]) !== panel ? {...group,active:panel} : group);
/** The same groups of panels beside each other. Sizes and the panel in front do not count. */
export function sameStructure(a: LayoutNode, b: LayoutNode): boolean {
    if (isTabs(a) || isTabs(b)) return isTabs(a) && isTabs(b) && a.tabs.length === b.tabs.length && a.tabs.every(id => b.tabs.includes(id));
    const [one,two] = [a as Split,b as Split];
    return one.split === two.split && one.children.length === two.children.length && one.children.every((child,i) => sameStructure(child,two.children[i]));
}
/** `now` with the sizes of `wanted` for every split that still looks as it did `before`. A window that is too small
 *  for the wanted sizes shows others, and a click there must not make those the choice of the user. */
export function chosenSizes(now: LayoutNode, before: LayoutNode, wanted: LayoutNode): LayoutNode {
    if (isTabs(now) || isTabs(before) || isTabs(wanted)) return now;
    const [one,two,three] = [now as Split,before as Split,wanted as Split];
    if (one.split !== two.split || one.split !== three.split || one.children.length !== two.children.length || one.children.length !== three.children.length) return now;
    const children = one.children.map((child,i) => chosenSizes(child,two.children[i],three.children[i]));
    const same = JSON.stringify(one.sizes) === JSON.stringify(two.sizes) && one.children.every((child,i) => sameStructure(child,two.children[i]) && sameStructure(child,three.children[i]));
    return {...one,children,...(same && three.sizes ? {sizes:three.sizes} : {})};
}
/** `path` names a group of the given tree, `share` is what a new group takes of it. The last panel cannot be removed. */
export function movePanel(root: LayoutNode, panel: string, path: number[], side: Side, share = .5): LayoutNode {
    const group = path.reduce<LayoutNode | undefined>((node,i) => node && !isTabs(node) ? (node as Split).children[i] : undefined,root);
    // Splitting a group off itself changes nothing. A new group would lose the settings of the old one.
    if (group && isTabs(group) && group.tabs.length === 1 && group.tabs[0] === panel) return root;
    const next = at(without(root,panel),path,target => {
        if (side === "center" && isTabs(target)) return {...target,tabs:[...target.tabs,panel],...(target.active === undefined ? {} : {active:panel})};
        const added: LayoutNode = {tabs:[panel]}, first = side === "left" || side === "above";
        return {split:side === "above" || side === "below" ? "column" : "row",sizes:first ? [share,1 - share] : [1 - share,share],children:first ? [added,target] : [target,added]};
    });
    return tidy(next) ?? root;
}
export const removePanel = (root: LayoutNode, panel: string): LayoutNode => tidy(without(root,panel)) ?? root;

/** Puts panels of a group that is not on the screen beside those that were next to it, with their former share. What is
 *  on the screen keeps its proportions, so that leaving the group out again gives the same screen. */
function restore(root: LayoutNode, group: Tabs, tabs: string[], saved: LayoutNode): LayoutNode {
    const above: {split: Split; at: number}[] = [], added: LayoutNode = {...group,tabs};
    const find = (node: LayoutNode): boolean => node === group || !isTabs(node) && (node as Split).children.some((child,i) => {
        above.push({split:node as Split,at:i});
        return find(child) || (above.pop(),false);
    });
    find(saved);
    const shown = new Set(panelsOf(root)), round = (size: number) => Math.round(size * 1000) / 1000 || 0.001;
    for (const {split,at} of above.reverse()) {
        const beside = split.children.map((child,i) => ({i,panels:i === at ? [] : panelsOf(child).filter(panel => shown.has(panel))})).filter(({panels}) => panels.length)
            .sort((a,b) => Math.abs(a.i - at) - Math.abs(b.i - at))[0];
        if (!beside) continue;
        const size = (i: number) => split.sizes?.[i] ?? 1, before = at < beside.i;
        // Goes down to the smallest part of the screen that holds all of these neighbours now.
        const place = (node: LayoutNode): LayoutNode => {
            const {children = [],sizes,split:direction} = node as Partial<Split>, inner = children.findIndex(child => beside.panels.every(panel => panelsOf(child).includes(panel)));
            const deeper = inner >= 0 && !isTabs(children[inner]) && (children[inner] as Split).children.some(child => beside.panels.every(panel => panelsOf(child).includes(panel)));
            if (inner >= 0 && (deeper || direction !== split.split)) return {...node,children:children.map((child,i) => i === inner ? place(child) : child)};
            if (inner >= 0) {
                const share = size(at) / split.children.reduce((sum,_,i) => sum + size(i),0), all = children.reduce((sum,_,i) => sum + (sizes?.[i] ?? 1),0);
                const next = children.map((child,i) => ({child,size:round((sizes?.[i] ?? 1) / all * (1 - share))}));
                next.splice(before ? inner : inner + 1,0,{child:added,size:round(share)});
                return {...node,sizes:next.map(n => n.size),children:next.map(n => n.child)};
            }
            const share = round(size(at) / (size(at) + size(beside.i))), rest = round(1 - share);
            return before ? {split:split.split,sizes:[share,rest],children:[added,node]} : {split:split.split,sizes:[rest,share],children:[node,added]};
        };
        return tidy(place(root)) ?? root;
    }
    return tidy({split:"row",sizes:[2,1],children:[root,added]}) ?? root;
}
/** Takes an arrangement the user made on the screen into the saved one. Fields and panels the screen
 *  does not know stay: a panel of an extension that is off keeps its group, or its place beside its former neighbours. */
export function adopt(saved: LayoutNode, shown: LayoutNode, known: (panel: string) => boolean): LayoutNode {
    const groups: Tabs[] = [];
    const collect = (node: LayoutNode) => { if (isTabs(node)) groups.push(node); else (node as Split).children.forEach(collect); };
    collect(saved);
    const visible = (group: Tabs) => group.tabs.filter(known);
    const merge = (node: LayoutNode, old?: LayoutNode): LayoutNode => {
        if (isTabs(node)) {
            const same = groups.find(g => visible(g).some(t => node.tabs.includes(t)));
            const {tabs:_tabs,active:_active,...extra} = same ?? {tabs:[]};
            return {...extra,...node};
        }
        const split = node as Split, former = old && !isTabs(old) && (old as Split).split === split.split ? old as Split : undefined;
        const {split:_split,children:_children,sizes:_sizes,...extra} = former ?? {split:"row",children:[]};
        return {...extra,...split,children:split.children.map((c,i) => merge(c,former?.children[i]))};
    };
    let next = merge(shown,saved);
    for (const group of groups) {
        const rest = group.tabs.filter(panel => !known(panel) && !panelsOf(next).includes(panel)), neighbour = visible(group).find(panel => panelsOf(next).includes(panel));
        if (!rest.length) continue;
        const join = (node: LayoutNode): LayoutNode => !isTabs(node) ? {...node,children:(node as Split).children.map(join)} : node.tabs.includes(neighbour!) ? {...node,tabs:[...node.tabs,...rest]} : node;
        next = neighbour ? join(next) : restore(next,group,rest,saved);
    }
    return next;
}

/** The part of Dockview's own format that describes groups, tabs and sizes. */
export interface DockNode { type: "branch" | "leaf"; size?: number; data: DockNode[] | {id: string; views: string[]; activeView?: string} }
export interface DockState { grid: {root: DockNode; width: number; height: number; orientation: "HORIZONTAL" | "VERTICAL"}; panels: Record<string,{id: string; contentComponent?: string; title?: string}>; activeGroup?: string }
export function fromDock({grid}: DockState): LayoutNode | undefined {
    const visit = (node: DockNode, row: boolean): LayoutNode => {
        if (!Array.isArray(node.data)) return {tabs:[...node.data.views],...(node.data.activeView ? {active:node.data.activeView} : {})};
        const sum = node.data.reduce((a,c) => a + (c.size ?? 0),0);
        return {split:row ? "row" : "column",sizes:node.data.map(c => Math.max(0.001,Math.round((c.size ?? 0) / (sum || 1) * 1000) / 1000)),children:node.data.map(c => visit(c,!row))};
    };
    return tidy(visit(grid.root,grid.orientation === "HORIZONTAL"));
}
/** Panels that are unknown here are skipped. Undefined if nothing is left to show. */
export function toDock(root: LayoutNode, titles: ReadonlyMap<string,string>, width: number, height: number): DockState | undefined {
    const filter = (node: LayoutNode): LayoutNode => isTabs(node) ? {...node,tabs:node.tabs.filter(t => titles.has(t))} : {...node,children:(node as Split).children.map(filter)};
    const bare = (node: LayoutNode): LayoutNode => isTabs(node) ? node : {split:(node as Split).split,sizes:(node as Split).sizes,children:(node as Split).children.map(bare)};
    const shown = tidy(bare(filter(root)));
    if (!shown) return undefined;
    let groups = 0;
    // Directions alternate by level there. The outermost level is always a branch.
    const visit = (node: LayoutNode, across: number, along: number): DockNode => {
        if (isTabs(node)) return {type:"leaf",size:across,data:{id:String(++groups),views:node.tabs,activeView:node.active ?? node.tabs[0]}};
        const {children,sizes} = node as Split, sum = sizes?.reduce((a,b) => a + b,0) ?? children.length;
        return {type:"branch",size:across,data:children.map((c,i) => visit(c,Math.round(along * (sizes?.[i] ?? 1) / sum),across))};
    };
    const column = !isTabs(shown) && (shown as Split).split === "column";
    const outer: LayoutNode = isTabs(shown) ? {split:"row",children:[shown]} : shown;
    return {grid:{root:visit(outer,column ? width : height,column ? height : width),width,height,orientation:column ? "VERTICAL" : "HORIZONTAL"},
        panels:Object.fromEntries(panelsOf(shown).map(id => [id,{id,contentComponent:id,title:titles.get(id)}])),activeGroup:"1"};
}
