import "./files.css";
import type { PanelModule, RequestError, Scope } from "../app/contract";
import { explain, placeOfNext, type Explained } from "../app/errors";
import { page } from "../app/page";
import { empty, h, iconButton, loading, notice, row, select, setOptions, restFocus, type Child, setTip } from "../ui";
import { closePopoverSilently } from "../ui/molecules/float";
import { pressing } from "../ui/organisms/late";
import { copyName } from "./copies";
import { openFile } from "./selection";
import "./texts";

interface Entry { name: string; kind: "folder" | "file" | "link" }
/** What a folder shows now. `failed`: the code of the failure that stands there instead of its content. */
interface Shown { state: string; rows: Map<string,HTMLElement>; failed?: string }
const watchMs = 4000;
const codeOf = (error: unknown) => (error as RequestError).code;

/** Files of one checkout. The server decides what belongs to it. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    /** `asked`: what the page shows. The user can look at another copy of the project here. `known`: the copy that was in the project at the last look. */
    let scope: Scope = first, asked = first, known: string | undefined, visible = false, loaded = "", drawn = "", timer = 0;
    let abort = new AbortController();
    const shown = new WeakMap<HTMLElement,Shown>();
    const {store} = page();
    const head = h("div",{class:"file-bar"}), problem = h("div",{class:"file-problem",attrs:{"aria-live":"polite"}}), tree = h("div",{class:"file-list"});
    const name = h("strong",{class:"ui-clip"}), copies = select([],{label:"작업 사본",onchange(checkout) {
        const all = store.project(scope.project)?.checkouts ?? [];
        if (!all.some(c => c.id === checkout)) { draw(); return; }
        scope = {...scope,checkout};
        draw();
    }});
    const reload = iconButton("refresh","파일 목록 새로고침",() => refresh(true));
    let missed = false, missedProblem = false;
    let pendingProblem: {has: boolean; error?: unknown} | undefined;
    const turns = new WeakMap<HTMLElement,number>(), opening = new WeakSet<HTMLElement>();
    let refreshTurn = 0;
    const nextTurn = (target: HTMLElement) => { const n = (turns.get(target) ?? 0) + 1; turns.set(target,n); return n; };
    const copiesMenu = () => copies.popoverTargetElement as HTMLElement | null;
    const copiesOpen = () => copies.getAttribute("aria-expanded") === "true" || Boolean(copiesMenu()?.matches?.(":popover-open"));
    const closeCopiesMenu = () => {
        const menuEl = copiesMenu();
        if (menuEl) closePopoverSilently(menuEl);
        copies.setAttribute("aria-expanded","false");
    };
    const flushProblem = () => {
        if (!missedProblem || pressed() || pressedProblem()) return;
        missedProblem = false;
        const next = pendingProblem;
        pendingProblem = undefined;
        if (next && visible) tell(next.has ? next.error : undefined);
    };
    const pressed = pressing(tree,() => {
        if (pressed()) return;
        flushProblem();
        if (!missed) return;
        missed = false;
        if (visible && loaded) void refresh();
    });
    const pressedProblem = pressing(problem,() => {
        if (pressedProblem()) return;
        flushProblem();
    });
    head.append(name,copies,reload);
    root.append(h("div",{class:"files"},head,problem,tree));

    const why = ({next,...text}: Explained) => notice(text,{again:() => refresh(true),next:next && {label:next.label,run:() => app.open(next.panel,placeOfNext(next))}});
    function entry(path: string, {name,kind}: Entry): HTMLElement {
        const {project,checkout} = scope;
        if (kind === "link") return h("div",{class:"link"},row({title:name,detail:"링크 · 열지 않음",tip:path}));
        if (kind === "file") return row({title:name,tip:path,data:{path},open() {
            page().open("editor",{project:project!,checkout:checkout!});
            openFile({project:project!,checkout:checkout!,path,from:store.scope()});
        }});
        const children = h("div",{class:"children",hidden:true}), {signal} = abort;
        const line = row({title:name,tip:path,data:{path},expanded:false,async open() {
            children.hidden = !children.hidden;
            line.firstElementChild!.setAttribute("aria-expanded",String(!children.hidden));
            if (children.hidden) {
                opening.delete(children);
                nextTurn(children);
                shown.delete(children);
                children.replaceChildren();
                return;
            }
            const mine = nextTurn(children);
            opening.add(children);
            try { await list(path,children,mine); }
            catch (error) { if (!signal.aborted && !children.hidden && tree.contains(children) && (turns.get(children) ?? 0) === mine) tell(error); }
            finally { if ((turns.get(children) ?? 0) === mine) opening.delete(children); }
        }});
        return h("div",{},line,children);
    }
    /** Shows one folder. It says itself why it cannot be read. Throws what is no matter of this folder, or no news about it. */
    async function list(folder: string, target: HTMLElement, mine = nextTurn(target), stale = () => false) {
        const {signal} = abort;
        const isStale = () => signal.aborted || target.hidden || !tree.contains(target) || (turns.get(target) ?? 0) !== mine || stale();
        try { await read(folder,target,isStale); }
        catch (error) {
            if (isStale()) return;
            const before = shown.get(target), rawCode = codeOf(error);
            // What was read stays while the server is away. A folder that was closed to CCC has nothing to show.
            if (before && !before.failed && rawCode !== "file-unreadable") throw error;
            const text = explain(error);
            if (!text) return;
            const code = rawCode || text.incident || text.kind;
            if (before?.failed === code) return;
            if (before && pressed()) { missed = true; return; }
            shown.set(target,{state:"",rows:new Map(),failed:code});
            const focused = target.contains(document.activeElement);
            target.replaceChildren(why(text));
            if (focused) restFocus(tree);
        }
    }
    /** Entries that are still there keep their element, so open folders, the focus and the place in the list stay. */
    async function read(folder: string, target: HTMLElement, isStale: () => boolean) {
        const {project,checkout} = scope, {signal} = abort;
        if (!project || !checkout) return;
        const {entries,truncated} = await app.request<{entries: Entry[]; truncated: boolean}>("fileList",{project,checkout,folder},signal);
        // The user moved to another folder, closed this one, or a newer read superseded this one.
        if (isStale()) return;
        const state = JSON.stringify([entries,truncated]), before = shown.get(target);
        // Under the mouse nothing moves. The next look shows it.
        if (before && before.state === state) return;
        if (before && pressed()) { missed = true; return; }
        const rows = new Map(entries.map(e => {
            const key = e.kind + "/" + e.name;
            return [key,before?.rows.get(key) ?? entry(folder ? folder + "/" + e.name : e.name,e)];
        }));
        const remark = truncated ? "처음 1,000개만 표시합니다." : entries.length ? "" : "빈 폴더입니다.";
        const all = new Set<ChildNode>([...rows.values(),...(remark ? [h("p",{class:"ui-quiet"},remark)] : [])]);
        // A row that leaves the document, even for a moment, loses the focus and the scroll position with it.
        const gone = [...target.childNodes].filter(old => !all.has(old)), left = gone.some(old => old.contains(document.activeElement));
        for (const old of gone) old.remove();
        if (left) restFocus(tree);
        let next = target.firstChild;
        for (const element of all) if (element === next) next = next.nextSibling; else target.insertBefore(element,next);
        shown.set(target,{state,rows});
    }
    /** A failure that belongs to no folder. The list below keeps what it had. */
    function tell(error?: unknown, force = false) {
        const text = error === undefined ? undefined : explain(error), code = text ? codeOf(error) || text.incident || text.kind : "";
        if (problem.dataset.code === code && !!text === !!problem.childElementCount) {
            missedProblem = false;
            pendingProblem = undefined;
            return;
        }
        if (!force && (pressed() || problem.childElementCount > 0 && pressedProblem())) {
            missedProblem = true;
            pendingProblem = {has:error !== undefined,error};
            return;
        }
        missedProblem = false;
        pendingProblem = undefined;
        const focused = problem.contains(document.activeElement);
        problem.dataset.code = code;
        problem.replaceChildren(...(text ? [why(text)] : []));
        if (focused) restFocus(tree);
    }
    function clear(...content: Child[]) {
        const focused = tree.contains(document.activeElement);
        missed = false;
        shown.delete(tree);
        tree.replaceChildren(...content.filter(c => !!c) as (Node | string)[]);
        if (focused) restFocus(tree);
        tell(undefined,true);
    }
    async function load() {
        if (!visible) return;
        refreshTurn++;
        abort.abort();
        abort = new AbortController();
        loaded = scope.project + "/" + scope.checkout;
        if (!scope.checkout) return clear(empty(scope.project ? "이 프로젝트에 연결된 폴더가 없습니다." : "프로젝트를 고르면 파일이 여기에 보입니다."));
        clear(loading(undefined,"folders"));
        await list("",tree);
    }
    /** Shells and other programs change files too. Reads what is open again and draws only what is different. */
    async function refresh(asked = false) {
        if (!loaded) return load();
        const {signal} = abort, myRefresh = ++refreshTurn;
        const stale = () => signal.aborted || myRefresh !== refreshTurn;
        try {
            await list("",tree,nextTurn(tree),stale);
            if (stale()) return;
            for (const button of tree.querySelectorAll<HTMLElement>('[aria-expanded="true"]')) {
                if (stale()) return;
                if (!button.isConnected || !tree.contains(button)) continue;
                const children = button.parentElement!.nextElementSibling as HTMLElement;
                if (opening.has(children)) continue;
                // It may be gone since the list above it was read. The next round shows that.
                await list(button.dataset.path!,children,nextTurn(children),stale).catch((error: unknown) => { if (codeOf(error) !== "file-missing") throw error; });
            }
            if (!stale()) tell();
        } catch (error) {
            // The page itself says that the server is away.
            if (!stale() && (asked || codeOf(error) !== "offline")) tell(error);
        }
    }
    function watch() {
        clearTimeout(timer);
        if (visible && !document.hidden) timer = window.setTimeout(() => void (!document.hidden && loaded ? refresh() : Promise.resolve()).finally(watch),watchMs);
    }
    function draw() {
        if (!visible) return;
        const project = store.project(scope.project), all = project?.checkouts ?? [];
        // It belongs to the project no more, and nobody can choose it here. One that is new is not in the store yet.
        if (project && scope.checkout && scope.checkout === known && !all.some(c => c.id === known))
            scope = {...scope,checkout:(all.find(c => c.id === asked.checkout) ?? all[0])?.id};
        const own = all.find(c => c.id === scope.checkout);
        known = own?.id;
        const hideCopies = all.length < 2;
        const options = all.map(c => ({value:c.id,label:copyName(all,c)}));
        const state = JSON.stringify(options), changed = state !== drawn;
        const menuEl = copiesMenu();
        const inMenu = Boolean(menuEl?.contains(document.activeElement));
        const chosen = copies.contains(document.activeElement) || inMenu;
        const onName = name.contains(document.activeElement);
        const closeCopies = (hideCopies || changed) && copiesOpen();
        if (closeCopies) closeCopiesMenu();
        if (changed) {
            drawn = state;
            setOptions(copies,options,own?.id);
        }
        copies.hidden = hideCopies;
        name.hidden = !copies.hidden;
        name.textContent = own ? copyName(all,own) : "파일";
        copies.value = own?.id ?? "";
        setTip(name,own?.path); setTip(copies,own?.path);
        if (chosen && copies.hidden) restFocus(name);
        else if (onName && name.hidden) restFocus(copies);
        else if (closeCopies && inMenu) restFocus(copies);
        if (loaded !== scope.project + "/" + scope.checkout) void load();
    }
    function hasFailed() {
        if (shown.get(tree)?.failed || problem.dataset.code) return true;
        for (const button of tree.querySelectorAll<HTMLElement>('[aria-expanded="true"]')) {
            const children = button.parentElement?.nextElementSibling as HTMLElement | null;
            if (children && shown.get(children)?.failed) return true;
        }
        return false;
    }
    const off = store.on(draw);
    const back = page().connection.onChange?.(({online}) => { if (online && visible && hasFailed()) void refresh(); });
    document.addEventListener("visibilitychange",watch);
    return {
        setVisible(next) {
            visible = next;
            if (!visible) closeCopiesMenu();
            const before = loaded;
            draw();
            if (visible && before && before === loaded) void refresh();
            watch();
        },
        setScope(next) {
            asked = next;
            if (next.project === scope.project && next.checkout === scope.checkout) { scope = next; return; }
            refreshTurn++;
            abort.abort();
            clear();
            loaded = "";
            scope = next;
            draw();
        },
        dispose() { visible = false; closeCopiesMenu(); off(); back?.(); document.removeEventListener("visibilitychange",watch); clearTimeout(timer); abort.abort(); },
    };
};
