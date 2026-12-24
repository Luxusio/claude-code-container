import "./switch.css";
import type { App } from "../app/contract";
import { hasAutomation } from "../app/offered";
import { createReading } from "../app/reading";
import { addIcons } from "../ui/atoms/icon";
import { button, iconButton, setButton } from "../ui/atoms/button";
import { h } from "../ui/element";
import { menu, type MenuItem } from "../ui/molecules/menu";
import { homes as shared, type Home } from "./homes";
import { elsewhere } from "./order";
import { readJobs } from "./work";

addIcons({check:["m5 12 5 5 9-11"],none:[]});
interface Count { needs: number; doing: number }

/** The name of the home in the header. It leads to the others and says what waits there. */
export function mountSwitch(app: App) {
    const homes = shared(), reading = createReading(app), problem = h("div",{hidden:true});
    let counts = new Map<string,Count>(), shown = false;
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
        events:["inbox.changed","task.changed","session.*","automation.run"],
        async read(_all,signal) {
            const [jobs,{notices}] = await Promise.all([readJobs(app,signal),app.request<{notices: {attention: boolean; project?: string}[]}>("inboxList",{},signal)]);
            const docs = homes.all().map(h => h.doc);
            return homes.all().map(home => {
                const not = elsewhere(own(home),docs), here = (project?: string) => project === undefined || !not.includes(project);
                return [home.id,{needs:notices.filter(n => n.attention && here(n.project)).length,doing:jobs.filter(j => here(j.project)).length}] as const;
            });
        },
        draw(found) { counts = new Map(found); draw(); }});
    const panel = reading.panel({});

    function draw() {
        const home = homes.current(), needs = Math.max(0,...[...counts].filter(([id]) => id !== home?.id).map(([,c]) => c.needs));
        setButton(name,{label:(home && !home.builtin && home.doc.title) || "홈"});
        // What belongs to every home is already here.
        const mine = home ? counts.get(home.id)?.needs ?? 0 : 0, more = needs > mine;
        others.hidden = !more;
        plus.hidden = !homes.additions();
        setButton(others,{label:"다른 홈에 확인 필요"});
    }
    const during = "편집을 먼저 끝내세요.";
    function items(): MenuItem[] {
        const blocked = homes.locked() ? during : "";
        const all = homes.all(), chosen = homes.current();
        const said = (id: string) => { const c = counts.get(id); return c ? [c.needs && `확인 필요 ${c.needs}개`,c.doing && `진행 중 ${c.doing}개`].filter(Boolean).join(" · ") || "진행 중인 일 없음" : undefined; };
        return [...all.map((home): MenuItem => ({label:home.doc.title ?? home.id,detail:said(home.id),checked:home === chosen,blocked:home === chosen ? "" : blocked,data:{home:home.id},run() { homes.use(home.id); app.open("home"); }})),
            {label:"새 홈",icon:"plus",apart:all.length > 0,blocked,data:{action:"new-home"},async run() {
                try { await (await import("./setup")).newHome(app); } catch (error) { app.failed(error); }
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
