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
/** `path` names a group of the given tree. The last panel cannot be removed. */
export function movePanel(root: LayoutNode, panel: string, path: number[], side: Side): LayoutNode {
    const group = path.reduce<LayoutNode | undefined>((node,i) => node && !isTabs(node) ? (node as Split).children[i] : undefined,root);
    // Splitting a group off itself changes nothing. A new group would lose the settings of the old one.
    if (group && isTabs(group) && group.tabs.length === 1 && group.tabs[0] === panel) return root;
    const next = at(without(root,panel),path,target => {
        if (side === "center" && isTabs(target)) return {...target,tabs:[...target.tabs,panel],...(target.active === undefined ? {} : {active:panel})};
        const added: LayoutNode = {tabs:[panel]}, first = side === "left" || side === "above";
        return {split:side === "above" || side === "below" ? "column" : "row",sizes:[1,1],children:first ? [added,target] : [target,added]};
    });
    return tidy(next) ?? root;
}
export const removePanel = (root: LayoutNode, panel: string): LayoutNode => tidy(without(root,panel)) ?? root;

/** Takes an arrangement the user made on the screen into the saved one. Fields and panels the screen
 *  does not know stay: a panel of a removed extension returns to the group of its former neighbours. */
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
    for (const group of groups) for (const panel of group.tabs) if (!known(panel) && !panelsOf(next).includes(panel)) {
        const neighbour = visible(group).find(t => panelsOf(next).includes(t));
        const place = (node: LayoutNode): LayoutNode => {
            if (isTabs(node)) return !neighbour || node.tabs.includes(neighbour) ? {...node,tabs:[...node.tabs,panel]} : node;
            const split = node as Split;
            if (neighbour) return {...split,children:split.children.map(place)};
            return {...split,children:split.children.map((c,i) => i === split.children.length - 1 ? place(c) : c)};
        };
        next = place(next);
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
