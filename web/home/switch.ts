import "./switch.css";
import type { Notice } from "../app/answers";
import type { App } from "../app/contract";
import { hasAutomation } from "../app/offered";
import { createReading } from "../app/reading";
import { button, iconButton, setButton } from "../ui/atoms/button";
import { h } from "../ui/element";
import { menu, type MenuItem } from "../ui/molecules/menu";
import { homes as shared, type Home } from "./homes";
import { elsewhere } from "./order";
import { readJobs, type Job } from "./work";

/** `needs`: what waits for the user, by notice or by session. A session that asks in its own conversation has no notice. */
interface Count { needs: string[]; doing: number }

export function needsOf(notices: Pick<Notice,"id" | "session">[], jobs: Pick<Job,"id" | "asks" | "asking" | "session">[]) {
    const told = new Set(notices.flatMap(n => n.session !== undefined ? [n.session] : []));
    const extra = new Set<string>();
    for (const j of jobs) {
        const waiting = j.asking ?? (j.asks ? [j.session?.session ?? j.id] : []);
        for (const id of waiting) if (!told.has(id)) extra.add(id);
    }
    return [...notices.map(n => n.id),...extra];
}

/** The name of the home in the header. It leads to the others and says what waits there. */
export function mountSwitch(app: App) {
    const homes = shared(), reading = createReading(app), problem = h("div",{hidden:true});
    let counts = new Map<string,Count>(), shown = false, openingNew = false;
    const name = button("홈",undefined,{kind:"quiet",icon:"open"}), others = button("",() => name.click(),{kind:"quiet"});
    others.classList.add("home-others");
    const plus = iconButton("plus","위젯 추가");
    plus.classList.add("home-plus");
    const root = h("div",{class:"home-switch",hidden:true},name,others,plus);
    menu(name,items);
    menu(plus,() => homes.additions()?.() ?? []);

    const own = (h: Home) => h.builtin ? undefined : h.doc;
    /** Only with several homes there is something to compare. */
    const reader = reading.reader({of:() => homes.all().length > 1 ? homes.all().map(h => [h.id,h.doc.home]) : undefined,place:problem,waiting:"",every:30000,
        events:["inbox.changed","task.changed","session.*","agent.*","automation.run"],
        async read(_all,signal) {
            const [{jobs},{notices}] = await Promise.all([readJobs(app,signal),app.request("inboxList",{},signal)]);
            const docs = homes.all().map(h => h.doc);
            return homes.all().map(home => {
                const not = elsewhere(own(home),docs), here = (project?: string) => project === undefined || !not.includes(project);
                return [home.id,{needs:needsOf(notices.filter(n => n.attention && here(n.project)),jobs.filter(j => here(j.project))),doing:jobs.filter(j => here(j.project)).length}] as const;
            });
        },
        draw(found) { counts = new Map(found); draw(); }});
    const panel = reading.panel({});

    function draw() {
        const home = homes.current();
        setButton(name,{label:(home && !home.builtin && home.doc.title) || "홈"});
        // What belongs to every home is already here.
        const mine = new Set(home && counts.get(home.id)?.needs), more = [...counts.values()].some(c => c.needs.some(id => !mine.has(id)));
        others.hidden = !more;
        plus.hidden = !homes.additions();
        setButton(others,{label:"다른 홈에 확인 필요"});
    }
    const during = "편집을 먼저 끝내세요.";
    function items(): MenuItem[] {
        const blocked = homes.locked() ? during : "";
        const all = homes.all(), chosen = homes.current();
        const said = (id: string) => { const c = counts.get(id); return c ? [c.needs.length && `확인 필요 ${c.needs.length}개`,c.doing && `진행 중 ${c.doing}개`].filter(Boolean).join(" · ") || "진행 중인 일 없음" : undefined; };
        return [...all.map((home): MenuItem => ({label:home.doc.title ?? home.id,detail:said(home.id),checked:home === chosen,blocked:home === chosen ? "" : blocked,data:{home:home.id},run() { homes.use(home.id); app.open("home"); }})),
            {label:"새 홈",icon:"plus",apart:all.length > 0,blocked:blocked || (openingNew ? "새 홈을 여는 중입니다." : ""),data:{action:"new-home"},async run() {
                if (openingNew) return;
                openingNew = true;
                try { await (await import("./setup")).newHome(app); }
                catch (error) { app.failed(error); }
                finally { openingNew = false; }
            }},
            {label:"이 홈 편집",icon:"edit",blocked,data:{action:"edit-home"},run() { app.open("home"); homes.edit(); }},
            ...(hasAutomation() ? [{label:"지난 알림",icon:"bell",data:{action:"notices"},run() { app.open("inbox"); }}] : [])];
    }
    homes.on(() => { reading.moved(); draw(); });
    draw();
    // 홈 says why it cannot be read.
    homes.load().catch(() => undefined);
    void reader;
    return {root,show(next: boolean) {
        root.hidden = !next;
        const visible = next && !document.hidden;
        if (visible !== shown) panel.setVisible(shown = visible);
    }};
}
export type Switch = ReturnType<typeof mountSwitch>;
