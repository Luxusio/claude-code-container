import "./panel.css";
import type { App, Panel, PanelEntry, PanelModule } from "../app/contract";
import { keepPut } from "../app/dom";
import { createHost, type Host } from "../app/host";
import { hasAutomation } from "../app/offered";
import { load } from "../app/page";
import { mountAssistant } from "../assistant/panel";
import type { Catalog } from "../dashboard/widgets";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { invite, mount as mountBoard } from "./board";
import { homes as shared } from "./homes";
import { mainList, ordered, type Settings } from "./order";
import { mount as mountPlan } from "./plan";
import { mount as mountReviews } from "./reviews";
import { mount as mountTodo } from "./todo";
import { mountWork } from "./work";

export interface HomePart { id: string; title: string; element: HTMLElement }

/** What the user works through stands in the middle, and beside it what else goes on. Each part reads for itself, so one that fails leaves
 *  the others. Another part is one more entry in `parts`: the user can move and hide it like the others. */
export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, scope) => {
    const homes = shared(), count = h("span",{class:"home-count",attrs:{role:"status"}});
    /** Sessions that another part already shows with what they work on. */
    const covered = {stage:new Set<string>(),reviews:new Set<string>()};
    let talking = false, editing = false, visible = false, catalog: Catalog | undefined;
    let board: ReturnType<typeof mountBoard> | undefined, assistant: ReturnType<typeof mountAssistant> | undefined;
    const part = (id: string) => made.find(m => m.id === id)!;
    const parts: {id: string; title: string; heading?: HTMLElement; load: PanelEntry["load"]}[] = [
        {id:"assistant",title:"메인 에이전트",load:async () => ({mount(root,app) {
            assistant = mountAssistant(root,app,{open() { talking = true; layout(); root.querySelector("textarea")?.focus(); },back() { talking = false; layout(); }});
            layout();
            return assistant;
        }})},
        {id:"notices",title:"확인 필요",heading:h("header",{},h("h2",{},"확인 필요"),count),
            async load() {
                const {mountNotices} = await import("../inbox/panel");
                return {mount:(root,app) => mountNotices(root,app,{
                    count(number) {
                        count.textContent = number ? String(number) : "";
                        part("notices").element.toggleAttribute("data-none",!number);
                    },
                    // The conversation asks this itself, right beside, and so does the list for its issues.
                    shows:n => homes.shows(n.project) && !(n.feature === "assistant" && inTalk()) && !(n.session && covered.stage.has(n.session)),
                    key:() => JSON.stringify([homes.key(),inTalk(),[...covered.stage]]),
                })};
            }},
        ...(hasAutomation() ? [{id:"reviews",title:"리뷰 요청",load:async () => ({mount:(root: HTMLElement,app: App) => mountReviews(root,app,sessions => cover("reviews",sessions))})}] : []),
        {id:"work",title:"진행 중",load:async () => ({mount:(root,app) => mountWork(root,app,() => new Set([...covered.stage,...covered.reviews]))})},
        {id:"todo",title:"내 할 일",load:async () => ({mount:mountTodo})},
        {id:"board",title:"내 위젯",load:async () => ({mount:(root,app,scope) => board = mountBoard(root,app,scope,(_doc,known) => { catalog = known ?? catalog; layout(); })})},
        ...(hasAutomation() ? [{id:"plan",title:"자동화",load:async () => ({mount:mountPlan})}] : []),
    ];
    const made = parts.map(({id,title,heading,load}) => {
        const place = h("div"), element = h("section",{class:"home-part",data:{part:id}},heading,place);
        return {id,title,element,host:createHost({id:"home-" + id,load},place,app,scope)};
    });
    const stage = h("section",{class:"home-part",data:{part:"stage"}}), foot = h("footer",{},button("지난 알림",() => app.open("inbox"),{kind:"quiet"}));
    const main = h("div",{class:"home-main"}), side = h("div",{class:"home-side"}), page = h("div",{class:"home"},main,side);
    root.replaceChildren(page);

    function cover(by: keyof typeof covered, sessions: string[]) {
        if (sessions.length === covered[by].size && sessions.every(s => covered[by].has(s))) return;
        covered[by] = new Set(sessions);
        for (const id of ["notices","work"]) part(id).host.setScope(scope,true);
    }
    /** The list in the middle. It is made anew only if the list itself was changed. */
    let list: {key: string; host?: Host} | undefined;
    function drawStage(entry: ReturnType<typeof mainList>) {
        const rule = catalog?.automations.find(a => a.id === entry?.automationId), key = JSON.stringify([homes.current()?.id,entry,rule]);
        if (entry && !catalog || list?.key === key) return;
        list?.host?.dispose();
        list = {key};
        if (entry === undefined) return stage.replaceChildren();
        if (!entry) return stage.replaceChildren(...invite(app));
        const place = h("div"), known = catalog!;
        stage.replaceChildren(place);
        list.host = createHost({id:"home-stage",load:async () => {
            const {mountStage} = await import("../boards/stage");
            return {mount:(root,app): Panel => mountStage(root,app,entry,known,{covers:sessions => cover("stage",sessions)})};
        }},place,app,scope);
        list.host.setVisible(visible);
    }
    function middle({main}: Settings, entry: ReturnType<typeof mainList>) { return entry !== undefined ? "stage" : main === "work" ? "work" : "assistant"; }
    /** Whether the user sees the conversation and not only the place to write. */
    let inTalk = () => true;
    /** Puts every part where the home wants it. What the user types or scrolls in a part survives, because the part only moves. */
    function layout() {
        if (editing) return;
        const home = homes.current(), doc = home?.builtin ? undefined : home?.doc, settings = homes.settings(), entry = hasAutomation() ? mainList(doc) : undefined, center = middle(settings,entry);
        const aside = center !== "assistant" && !talking, away = center !== "assistant" && settings.hidden.includes("assistant");
        inTalk = () => !aside && !away;
        drawStage(entry);
        page.dataset.main = center;
        page.toggleAttribute("data-aside",aside);
        put(main,[center === "stage" ? stage : part(center).element,...(center === "assistant" ? [] : [part("assistant").element])]);
        put(side,[...ordered(made.map(m => m.id),settings).filter(id => id !== center && id !== "assistant").map(id => part(id).element),foot]);
        for (const {id,element} of made) element.hidden = id !== center && settings.hidden.includes(id) || id === center && id !== "assistant" && talking;
        stage.hidden = talking;
        assistant?.setAside(aside,center !== "assistant");
        const now = JSON.stringify([homes.key(),aside,away]);
        if (now === looked) return;
        looked = now;
        for (const {host} of made) host.setScope(scope,true);
    }
    let looked = "";
    function put(parent: HTMLElement, wanted: HTMLElement[]) {
        for (const [i,element] of wanted.entries()) if (parent.children[i] !== element) keepPut(parent,element,parent.children[i] ?? null);
        if (parent === main) for (const extra of [...main.children].slice(wanted.length)) if (extra === stage) extra.remove();
    }
    let shown = homes.current()?.id;
    const stop = homes.on(() => {
        if (homes.current()?.id !== shown) talking = false;
        shown = homes.current()?.id;
        layout();
    });
    layout();
    async function edit() {
        if (editing) return;
        editing = true;
        homes.lock(true);
        try {
            const {editHome} = await load(() => import("./edit"));
            stage.remove();
            assistant?.setAside(false);
            await editHome({app,page:main,foot,parts:made,saved:() => board?.refresh()});
        } catch (error) { app.failed(error); }
        finally {
            editing = false;
            homes.lock(false);
            layout();
        }
    }
    homes.editor(() => void edit());
    return {
        ready:Promise.all(made.map(m => m.host.ready)),
        setVisible(next) { visible = next; for (const {host} of made) host.setVisible(next); list?.host?.setVisible(next); },
        setScope(next) { for (const {host} of made) host.setScope(next); },
        dirty:() => main.dataset.changed === "true" || made.some(({host}) => host.dirty()) || !!list?.host?.dirty(),
        dispose() {
            stop();
            homes.editor(undefined);
            for (const {host} of made) host.dispose();
            list?.host?.dispose();
            root.replaceChildren();
        },
    };
};
