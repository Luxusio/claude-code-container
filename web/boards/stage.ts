import "./stage.css";
import type { WidgetEntry } from "../../src/dashboard/domain/index.js";
import type { App, Panel } from "../app/contract";
import type { Catalog } from "../dashboard/widgets";
import { kindNames, queryHelp } from "../integrations/model";
import { mountNotices } from "../inbox/panel";
import { details, empty, h, iconButton, input, lateDrawing, menu } from "../ui";
import { pressing } from "../ui/organisms/late";
import { issueRow, keepAt, redraw } from "./list";
import { createIssues, type Issue, type Setup } from "./source";

export interface Around {
    /** The sessions that work on the issues of the list. Other parts of the page then need not show them. */
    covers(sessions: string[]): void;
    /** `open`: how many of them nobody has begun, undefined if that is not known. `asked`: how many wait for the user. */
    counts?(open: number | undefined, asked: number): void;
    /** The home in which the list stands. */
    home: string | undefined;
    /** Live projects list so adding or renaming a project does not tear down the board tile. */
    projects?(): Catalog["projects"];
}
const at = (s: {project: string; session: string}) => s.project + " " + s.session;

/** One list of issues in the middle of 홈, by what the user can do with them. A question about an issue is answered right here. */
export function mountStage(root: HTMLElement, app: App, entry: WidgetEntry, catalog: Catalog, around: Around): Panel {
    const problem = h("div"), content = h("div"), asks = h("div"), needs = h("div",{hidden:true}), stuck = h("div"), body = h("div",{},needs,content);
    const heading = (title: string, count: number) => h("h3",{class:"board-group"},title,h("span",{},String(count)));
    let head = heading("확인 필요",0), issues: Issue[] = [], asked = 0, askedShown = 0, more = false, known = false, done = false, isDue = false, disposed = false, setup: Setup | undefined, drawnKnown = false, drawnSetup: Setup | undefined;
    const isPressed = pressing(body,() => { if (isDue) draw(); });
    needs.append(head,asks,stuck);
    const queryOf = () => words.value.trim().toLowerCase();
    const matches = (i: Issue, query = queryOf()) => !query || (i.key + " " + i.title).toLowerCase().includes(query);
    const words = input({type:"search",label:"이슈 찾기",placeholder:"제목 또는 번호",oninput() { notices.redraw(); draw(); }}), search = h("div",{class:"board-search",hidden:true},words);
    function find(open: boolean) {
        if (search.hidden !== open) return;
        search.hidden = !open;
        finder.setAttribute("aria-expanded",String(open));
        words.value = "";
        notices.redraw();
        draw();
        if (open) words.focus();
    }
    const finder = iconButton("search","이슈 찾기",() => find(search.hidden)), options = iconButton("more","목록 메뉴");
    finder.setAttribute("aria-expanded","false");
    words.addEventListener("keydown",event => {
        if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        find(false);
        finder.focus();
    });
    const {reading,label,blocked,start,open,refresh,edit,stop} = createIssues(app,entry,catalog,problem,now => {
        known = !!now && "issues" in now;
        issues = now && "issues" in now ? now.issues : [];
        more = !!now && "issues" in now && now.more;
        setup = now && "setup" in now ? now.setup : undefined;
        around.covers(issues.flatMap(i => i.progress?.session ? [i.progress.session.session] : []));
        notices.setScope?.({});
        if (asks.isConnected) syncNotices.late(); else syncNotices.now();
        draw();
    },around.home);
    const of = (n: {project?: string; session?: string}) => n.project && n.session ? issues.find(i => i.progress?.session && at(i.progress.session) === at({project:n.project!,session:n.session!})) : undefined;
    const notices = mountNotices(asks,app,{silent:true,lead:true,shows:n => !!of(n),filter:n => { const i = of(n); return !!i && matches(i); },key:() => JSON.stringify([...new Set(issues.flatMap(i => i.progress?.session ? [at(i.progress.session)] : []))].sort()),
        names(n) {
            const i = of(n), project = (around.projects?.() ?? catalog.projects).find(p => p.id === n.project)?.name;
            return i && {title:i.title,detail:[i.key,project].filter(Boolean).join(" · ")};
        },
        count(number,sessions = [],visible = number) {
            asked = number;
            askedShown = visible;
            answered = new Set(sessions);
            // The notices still have to give the focus of an answered question to their list, which may be hidden then.
            queueMicrotask(() => { if (root.contains(body)) draw(); });
        }});
    const syncNotices = lateDrawing(asks,() => { if (!disposed) notices.redraw(); });
    let answered = new Set<string>();
    menu(options,() => [{label:"새로 읽기",icon:"refresh",run:() => void refresh()},{label:"목록 설정",icon:"edit",run:() => void edit().catch(e => app.failed(e))}]);
    root.classList.add("board");
    const own = typeof entry.title === "string" && entry.title !== "이슈" && entry.title, asksFor = (entry.settings as {query?: unknown} | undefined)?.query;
    // Only the condition tells whose issues they are.
    const mine = Object.keys(kindNames).some(kind => queryHelp(kind as keyof typeof kindNames).initial === asksFor);
    root.replaceChildren(h("header",{},h("h2",{},own || (mine ? "내게 배정된 이슈" : "이슈")),finder,options),search,problem,body);

    let folded: HTMLDetailsElement | undefined;
    function draw() {
        isDue = isPressed();
        if (!isDue) keepAt(body,drawParts);
    }
    function drawParts() {
        const waiting = issues.filter(i => i.progress?.state === "attention");
        const unasked = waiting.filter(i => !(i.progress!.session && answered.has(i.progress!.session.session))).length;
        around.counts?.(known ? issues.filter(i => !i.progress).length : undefined,Math.max(waiting.length,asked + unasked));
        if (!known) {
            needs.hidden = true;
            if (drawnKnown || drawnSetup !== setup) {
                drawnKnown = false;
                drawnSetup = setup;
                content.replaceChildren(...(setup ? [empty(setup.text,setup.action ? {action:setup.action} : {})] : []));
            }
            return;
        }
        drawnKnown = true;
        drawnSetup = undefined;
        const query = queryOf(), found = issues.filter(i => matches(i,query));
        const line = (i: Issue) => issueRow(i,{label,blocked,start:again => start(i,again),open:() => { if (i.progress) open(i.progress); }},true);
        const group = (state?: string) => found.filter(i => i.progress?.state === state), over = [...group("done"),...group("ended")];
        const waits = group("attention"), rest = waits.filter(i => !(i.progress!.session && answered.has(i.progress!.session.session)));
        needs.hidden = !waits.length && !askedShown;
        const next = heading("확인 필요",Math.max(waits.length,askedShown + rest.length));
        head.replaceWith(next);
        head = next;
        const scrollBox = root.closest<HTMLElement>(".tile-body") ?? root;
        redraw(stuck,scrollBox,rest.map(line));
        const part = (title: string, list: Issue[]) => list.length ? [heading(title,list.length),...list.map(line)] : [];
        // Its event comes a moment after the click, and the list may be drawn anew before.
        done = folded?.open ?? done;
        folded = over.length ? details(`끝난 것 ${over.length}`,over.map(line),done) : undefined;
        folded?.querySelector("summary")!.setAttribute("data-key","over");
        redraw(content,scrollBox,[...part("진행 중",group("doing")),...part("할 일",group(undefined)),...(folded ? [folded] : []),
            ...(found.length ? [] : [h("p",{class:"ui-quiet"},query ? "찾는 이슈가 없습니다." : "조건에 맞는 이슈가 없습니다.")]),...(more ? [h("p",{class:"ui-quiet"},"처음 " + issues.length + "개만 표시합니다.")] : [])]);
    }
    const panel = reading.panel({});
    return {ready:panel.ready!,setScope:panel.setScope,dirty:() => notices.dirty?.() ?? false,
        setVisible(next) { panel.setVisible(next); notices.setVisible(next); },
        dispose() { disposed = true; stop(); panel.dispose(); notices.dispose(); root.classList.remove("board"); root.replaceChildren(); around.covers([]); }};
}
