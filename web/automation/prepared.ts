import { beside, filled, needsPlace, ofProject, type Blank, type Prepared } from "../../src/plugin/domain/index.js";
import { createIntent } from "../app/change";
import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { button, field, form, h, input, notice, row, select, type Child, type Option } from "../ui";
import { keepPlace } from "./focus";
import type { Choices, RuleDetail } from "./model";
import { isPluginList, pick, type Names } from "./names";

/** An automation that a plugin carries. */
export interface PreparedAutomation extends Prepared {
    plugin: string;
    /** The title of the plugin. */
    from: string;
    version: string;
    /** Plugins that it needs and that are not on. `from`: a Git repository that has it. */
    missing: {plugin: string; from?: string; installed: boolean}[];
}
export interface PreparedPorts {
    app: App;
    projects: {id: string; name: string}[];
    project?: string;
    names: Names;
    choices(project?: string): Promise<Choices>;
    made(rule: string): void;
}
export const connectionsOf = async (app: App): Promise<Option[]> => (await app.request<{connections: {id: string; name?: string}[]}>("integrationState")).connections
    .map(c => ({value:c.id,label:c.name || c.id}));

/** What the user can begin with, besides a sentence of their own. */
export const preparedList = (items: PreparedAutomation[], open: (item: PreparedAutomation) => void): Child => items.length > 0
    && h("section",{class:"auto-prepared",attrs:{"aria-label":"준비된 자동화"}},h("h3",{class:"ui-quiet"},"플러그인에 준비된 자동화"),
        ...items.map(item => row({title:item.title,detail:[item.from !== item.title && item.from,item.missing.length && "다른 플러그인 필요",item.description].filter(Boolean).join(" · "),open:() => open(item)})));

/** Something that the automation uses is not there yet. */
function lacking(item: PreparedAutomation, {app}: PreparedPorts) {
    const [first] = item.missing, install = !first.installed && first.from;
    const getting = createIntent(), text = "이 자동화는 플러그인 " + item.missing.map(m => m.plugin).join(", ") + "도 있어야 동작합니다. "
        + (first.installed ? "설치는 되어 있지만 켜져 있지 않습니다." : install ? "아래 저장소에서 받습니다. 받은 뒤 플러그인 화면에서 내용을 확인하고 켜세요." : "플러그인 화면에서 추가하세요.");
    return form({title:item.title,about:item.plugin + " " + item.id,action:install ? "받기" : "플러그인 열기",body:[h("p",{},text),install && h("code",{class:"auto-code-line"},first.plugin + "\n" + install)],
        async submit() {
            if (install) await app.change({about:"플러그인 " + first.plugin,done:() => "플러그인을 받았습니다. 확인한 뒤 켜세요.",
                run:send => getting.run(install,requestId => send("pluginInstallGit",{url:install,requestId}))});
            app.open("plugins");
        },
        failed(error) { const shown = explain(error); return shown && notice(shown); }});
}
/** Asks only for what differs from person to person, and makes a copy that is off. */
export async function prepare(item: PreparedAutomation, ports: PreparedPorts) {
    if (item.missing.length) return lacking(item,ports);
    const {app,projects,names} = ports, {blanks} = item, values: Record<string,string> = {}, place = needsPlace(blanks);
    let project = ports.project ?? (projects.length === 1 ? projects[0].id : undefined), offered: Choices | undefined, connections: Option[] = [];
    let main: (state: {blocked?: string}) => void = () => undefined;
    const fields = h("div",{class:"ui-stack"}), making = createIntent();
    const blocked = () => {
        if (place && !project) return "프로젝트를 고르세요.";
        const empty = blanks.find(b => !b.optional && !values[b.id]?.trim());
        return empty ? "먼저 채우세요: " + empty.title : "";
    };
    const update = () => main({blocked:blocked()});
    const set = (id: string, value: string) => { values[id] = value; update(); };
    function control({id,title,type,description,optional}: Blank): HTMLElement {
        const value = values[id] ?? "", label = title + (optional ? " (선택)" : "");
        if (isPluginList(type)) {
            const given = beside(item,id,values) as Parameters<Names["of"]>[1];
            const choose = button(value ? names.of(type,given,value) : "고르기",async () => {
                const chosen = await pick(title,type,given,names);
                if (chosen === undefined) return;
                set(id,chosen);
                // Other lists may depend on it.
                draw();
            });
            choose.classList.add("auto-pick");
            choose.setAttribute("aria-label",label + ": " + choose.textContent);
            choose.id = "blank-" + id;
            choose.dataset.key = choose.id;
            return h("div",{class:"ui-field"},h("label",{htmlFor:choose.id},label),choose,description && h("small",{class:"ui-quiet"},description));
        }
        if (type === "text") return field(label,input({value,oninput:v => set(id,v)}),{hint:description}).root;
        const options = type === "connection" ? connections : (offered?.[type as keyof Choices] ?? []).map(c => ({value:c.id,label:c.label}));
        const hint = ofProject.includes(type) && !project ? "프로젝트를 먼저 고르세요." : description;
        return field(label,select([{value:"",label:optional ? "기본값" : "선택"},...options],{value,onchange:v => set(id,v)}),{hint}).root;
    }
    function draw() {
        const where = select([{value:"",label:place ? "선택" : "모든 프로젝트"},...projects.map(p => ({value:p.id,label:p.name}))],{value:project ?? "",onchange:v => { void move(v || undefined); }});
        const back = keepPlace(fields);
        fields.replaceChildren(field("프로젝트",where).root,...blanks.map(control));
        back();
        update();
    }
    /** Folders and repositories belong to a project. */
    async function move(next: string | undefined) {
        project = next;
        for (const {id,type} of blanks) if (ofProject.includes(type)) delete values[id];
        const found = await ports.choices(next);
        if (project !== next) return;
        offered = found;
        // A single one needs no question.
        for (const {id,type} of blanks) if (ofProject.includes(type) && found[type as keyof Choices].length === 1) values[id] = found[type as keyof Choices][0].id;
        draw();
    }
    if (blanks.some(b => b.type === "connection")) connections = await connectionsOf(app).catch(() => []);
    await move(project);
    // The names come after the first drawing.
    await Promise.all(blanks.filter(b => isPluginList(b.type)).map(b => names.read(b.type,beside(item,b.id,values) as Parameters<Names["read"]>[1]).catch(() => undefined)));
    draw();
    return form({title:item.title,about:item.plugin + " " + item.id,action:"만들기",body:[item.description && h("p",{},item.description),fields,
        h("p",{class:"ui-quiet"},"꺼진 채로 만들고 열어 보여 줍니다. 내용을 확인한 뒤 켜세요.")],
        opened(change) { main = change; update(); },
        async submit() {
            const {plugin,id:automation,version,title:name} = item, made = {name,...(project ? {project} : {}),draft:filled(item,values),origin:{plugin,automation,version}};
            const {value} = await app.change({about:"자동화 ‘" + name + "’",done:() => "만들었습니다. 아직 꺼져 있습니다.",run:send => making.run(made,requestId => send<RuleDetail>("automationCreate",{requestId,...made}))});
            ports.made(value.id);
        },
        failed(error) { const shown = explain(error); return shown && notice(shown); }});
}
/** The plugin has another version of what this rule was copied from. The copy belongs to the user, so nothing changes it. */
export function newerOf({origin}: RuleDetail, items: PreparedAutomation[], open: (item: PreparedAutomation) => void): Child {
    const found = origin && items.find(i => i.plugin === origin.plugin && i.id === origin.automation && i.version !== origin.version);
    return found && h("p",{class:"ui-quiet auto-newer"},`플러그인 ${found.from}에 이 자동화의 다른 버전(${found.version})이 있습니다. 지금 것은 그대로 둡니다. `,
        button("그 버전으로 새로 만들기",() => open(found),{kind:"quiet"}));
}
