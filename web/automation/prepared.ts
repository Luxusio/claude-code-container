import { beside, filled, needsPlace, ofProject, type Blank, type Prepared } from "../../src/plugin/domain/index.js";
import { createIntent } from "../app/change";
import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { button, field, form, h, input, loading, notice, row, select, setButton, setOptions, type Child, type Option, type Select } from "../ui";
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
    missing: {plugin: string; title?: string; from?: string; installed: boolean}[];
}
export interface PreparedPorts {
    app: App;
    projects: {id: string; name: string}[];
    project?: string;
    names: Names;
    choices(project?: string): Promise<Choices>;
    onAccounts?(listener: (accounts: Choices["accounts"]) => void): () => void;
    made(rule: string): void;
    signal?: AbortSignal;
}
export const connectionsOf = async (app: App, signal?: AbortSignal): Promise<Option[]> => (await app.request<{connections: {id: string; name?: string}[]}>("integrationState",{},signal)).connections
    .map(c => ({value:c.id,label:c.name || c.id}));

/** What the user can begin with, besides a sentence of their own. */
export const preparedList = (items: PreparedAutomation[], open: (item: PreparedAutomation) => void): Child => items.length > 0
    && h("section",{class:"auto-prepared",attrs:{"aria-label":"준비된 자동화"}},h("h3",{class:"ui-quiet"},"플러그인에 준비된 자동화"),
        ...items.map(item => row({title:item.title,detail:[item.from !== item.title && item.from,item.missing.length && "다른 플러그인 필요",item.description].filter(Boolean).join(" · "),open:() => open(item)})));

let preparing = false;
/** Something that the automation uses is not there yet. */
function lacking(item: PreparedAutomation, {app,signal}: PreparedPorts) {
    const [first] = item.missing, install = !first.installed && first.from, named = (m: PreparedAutomation["missing"][number]) => m.title || m.plugin;
    const getting = createIntent(), text = "이 자동화는 플러그인 " + item.missing.map(named).join(", ") + "도 있어야 동작합니다. "
        + (first.installed ? "설치는 되어 있지만 켜져 있지 않습니다." : install ? "아래 저장소에서 받습니다. 받은 뒤 플러그인 화면에서 내용을 확인하고 켜세요." : "플러그인 화면에서 추가하세요.");
    return form({title:item.title,about:item.plugin + " " + item.id,action:install ? "받기" : "플러그인 열기",signal,body:[h("p",{},text),install && h("code",{class:"auto-code-line"},named(first) + "\n" + install)],
        async submit() {
            if (install) await app.change({about:"플러그인 " + named(first),done:() => "플러그인을 받았습니다. 확인한 뒤 켜세요.",
                run:send => getting.run(install,requestId => send("pluginInstallGit",{url:install,requestId}))});
            app.open("plugins");
        },
        failed(error) { const shown = explain(error); return shown && notice(shown); }});
}
/** Asks only for what differs from person to person, and makes a copy that is off. */
export async function prepare(item: PreparedAutomation, ports: PreparedPorts) {
    if (preparing || ports.signal?.aborted) return false;
    preparing = true;
    const closing = new AbortController();
    const loadSignal = ports.signal ? AbortSignal.any([ports.signal,closing.signal]) : closing.signal;
    try {
        if (item.missing.length) return await lacking(item,ports);
        const {app,projects,names} = ports, {blanks} = item, values: Record<string,string> = {}, place = needsPlace(blanks);
        const listed = ports.project && projects.some(p => p.id === ports.project) ? ports.project : undefined;
        let project = listed ?? (projects.length === 1 ? projects[0].id : undefined), offered: Choices | undefined, connections: Option[] = [];
        let main: (state: {blocked?: string}) => void = () => undefined, initialError = false;
        const fields = h("div",{class:"ui-stack"}), making = createIntent();
        const blocked = () => {
            if (fields.inert) return "선택 항목을 불러오는 중입니다.";
            if (initialError) return "선택 항목을 불러오지 못했습니다.";
            if (!offered) return "선택 항목을 불러오지 못했습니다.";
            if (place && !project) return "프로젝트를 고르세요.";
            const empty = blanks.find(b => !b.optional && !values[b.id]?.trim());
            return empty ? "먼저 채우세요: " + empty.title : "";
        };
        const update = () => main({blocked:blocked()});
        const depKey = (b: Blank) => {
            const deps = names.uses?.(b.type);
            if (!deps?.length) return undefined;
            const around = beside(item,b.id,values);
            return JSON.stringify(deps.map(k => around[k] ?? null));
        };
        const snapDeps = () => new Map(blanks.filter(b => isPluginList(b.type)).map(b => [b.id,depKey(b)] as const));
        /** Clears plugin-list values whose declared `uses` inputs changed (including transitive chains). */
        const clearDependents = (before: Map<string,string | undefined>, skip?: string) => {
            let any = false;
            for (let cleared = true; cleared;) {
                cleared = false;
                for (const b of blanks) {
                    if (b.id === skip || !isPluginList(b.type) || !(b.id in values)) continue;
                    const prev = before.get(b.id), now = depKey(b);
                    if (prev !== undefined && now !== prev) { delete values[b.id]; cleared = true; any = true; }
                }
            }
            return any;
        };
        const set = (id: string, value: string, redraw = false) => {
            const before = snapDeps();
            values[id] = value;
            const cleared = clearDependents(before,id);
            if (redraw || cleared) draw(); else update();
        };
        const accountSelects: {id: string; optional?: boolean; control: Select}[] = [];
        const pickButtons = new Map<string,{blank: Blank; button: HTMLButtonElement}>();
        let latestAccounts: Choices["accounts"] | undefined, accountsDirty = false;
        function syncAccounts(nextAccounts?: Choices["accounts"]) {
            if (nextAccounts) {
                latestAccounts = nextAccounts;
                if (offered) offered = {...offered,accounts:nextAccounts};
            }
            if (loadSignal.aborted || fields.inert || !offered || !accountSelects.length) return;
            if (accountSelects.some(s => s.control.getAttribute("aria-expanded") === "true")) {
                accountsDirty = true;
                return;
            }
            accountsDirty = false;
            let needDraw = false;
            for (const {id,optional,control} of accountSelects) {
                const prev = values[id] ?? "";
                setOptions(control,[{value:"",label:optional ? "기본값" : "선택"},...offered.accounts.map(c => ({value:c.id,label:c.label}))],prev);
                if (control.value !== prev) {
                    const before = snapDeps();
                    values[id] = control.value;
                    if (clearDependents(before,id)) needDraw = true;
                }
            }
            if (needDraw) draw(); else update();
        }
        const stopAccounts = blanks.some(b => b.type === "accounts") ? ports.onAccounts?.(syncAccounts) : undefined;
        if (stopAccounts) loadSignal.addEventListener("abort",stopAccounts,{once:true});
        function control(blank: Blank): HTMLElement {
            const {id,title,type,description,optional} = blank;
            const value = values[id] ?? "", label = title + (optional ? " (선택)" : "");
            if (isPluginList(type)) {
                const given = beside(item,id,values) as Parameters<Names["of"]>[1];
                const choose = button(value ? names.of(type,given,value) : "고르기",async () => {
                    const chosen = await pick(title,type,given,names,loadSignal);
                    if (chosen === undefined || loadSignal.aborted) return;
                    set(id,chosen,true);
                });
                choose.classList.add("auto-pick");
                choose.setAttribute("aria-label",label + ": " + choose.textContent);
                choose.id = "blank-" + id;
                choose.dataset.key = choose.id;
                pickButtons.set(id,{blank,button:choose});
                return h("div",{class:"ui-field"},h("label",{htmlFor:choose.id},label),choose,description && h("small",{class:"ui-quiet"},description));
            }
            if (type === "text") return field(label,input({value,oninput:v => set(id,v)}),{hint:description}).root;
            const options = type === "connection" ? connections : (offered?.[type as keyof Choices] ?? []).map(c => ({value:c.id,label:c.label}));
            const hint = ofProject.includes(type) && !project ? "프로젝트를 먼저 고르세요." : description;
            if (type === "accounts") {
                const sel = select([{value:"",label:optional ? "기본값" : "선택"},...options],{value,onchange:v => set(id,v),onclose:() => { if (accountsDirty) syncAccounts(); }});
                accountSelects.push({id,optional,control:sel});
                return field(label,sel,{hint}).root;
            }
            return field(label,select([{value:"",label:optional ? "기본값" : "선택"},...options],{value,onchange:v => set(id,v)}),{hint}).root;
        }
        function draw() {
            accountSelects.length = 0;
            pickButtons.clear();
            const where = select([{value:"",label:place ? "선택" : "모든 프로젝트"},...projects.map(p => ({value:p.id,label:p.name}))],{value:project ?? "",onchange:v => { void move(v || undefined).catch(() => undefined); }});
            where.dataset.key = "project";
            const back = keepPlace(fields);
            fields.replaceChildren(field("프로젝트",where).root,...blanks.map(control));
            back();
            update();
        }
        /** Folders and repositories belong to a project. */
        async function move(next: string | undefined) {
            const before = snapDeps(), back = keepPlace(fields);
            project = next;
            offered = undefined;
            for (const {id,type} of blanks) if (ofProject.includes(type)) delete values[id];
            clearDependents(before);
            fields.inert = true;
            update();
            let found: Choices;
            try { found = await ports.choices(next); }
            catch (error) {
                if (project === next) {
                    fields.inert = false;
                    if (!loadSignal.aborted) { draw(); back(); }
                }
                throw error;
            }
            if (project !== next || loadSignal.aborted) return;
            fields.inert = false;
            offered = latestAccounts ? {...found,accounts:latestAccounts} : found;
            const after = snapDeps();
            // A single one needs no question.
            for (const {id,type} of blanks) {
                if (ofProject.includes(type) && found[type as keyof Choices].length === 1) values[id] = found[type as keyof Choices][0].id;
                else if ((type === "accounts" || type === "profiles") && values[id] && !offered[type].some(c => c.id === values[id])) delete values[id];
            }
            clearDependents(after);
            draw();
            back();
        }
        async function loadInitial() {
            initialError = false;
            fields.inert = true;
            fields.replaceChildren(loading());
            update();
            if (blanks.some(b => b.type === "connection")) connections = await connectionsOf(app,loadSignal).catch(() => []);
            if (loadSignal.aborted) return;
            try { await move(project); }
            catch (error) {
                if (loadSignal.aborted) return;
                initialError = true;
                fields.inert = false;
                const shown = explain(error);
                fields.replaceChildren(...(shown ? [notice(shown,{again:() => { void loadInitial(); }})] : []));
                update();
                return;
            }
            if (loadSignal.aborted) return;
            // The names come after the first drawing.
            const listBlanks = blanks.filter(b => isPluginList(b.type));
            if (listBlanks.length) {
                await Promise.all(listBlanks.map(b => names.read(b.type,beside(item,b.id,values) as Parameters<Names["read"]>[1]).catch(() => undefined)));
                if (!loadSignal.aborted && !fields.inert) {
                    for (const {blank,button:choose} of pickButtons.values()) {
                        const value = values[blank.id] ?? "";
                        if (!value) continue;
                        const text = names.of(blank.type,beside(item,blank.id,values) as Parameters<Names["of"]>[1],value);
                        setButton(choose,{label:text});
                        choose.setAttribute("aria-label",blank.title + (blank.optional ? " (선택)" : "") + ": " + text);
                    }
                }
            }
        }
        void loadInitial();
        return await form({title:item.title,about:item.plugin + " " + item.id,action:"만들기",signal:ports.signal,body:[item.description && h("p",{},item.description),fields,
            h("p",{class:"ui-quiet"},"꺼진 채로 만들고 열어 보여 줍니다. 내용을 확인한 뒤 켜세요.")],
            opened(change) { main = change; update(); },
            async submit() {
                const {plugin,id:automation,version,title:name} = item, made = {name,...(project ? {project} : {}),draft:filled(item,values),origin:{plugin,automation,version}};
                const {value} = await app.change({about:"자동화 ‘" + name + "’",done:() => "만들었습니다. 아직 꺼져 있습니다.",run:send => making.run(made,requestId => send<RuleDetail>("automationCreate",{requestId,...made}))});
                if (!ports.signal?.aborted) ports.made(value.id);
            },
            failed(error) { const shown = explain(error); return shown && notice(shown); }});
    } finally { closing.abort(); preparing = false; }
}
/** The plugin has another version of what this rule was copied from. The copy belongs to the user, so nothing changes it. */
export function newerOf({origin}: RuleDetail, items: PreparedAutomation[], open: (item: PreparedAutomation) => void): Child {
    const found = origin && items.find(i => i.plugin === origin.plugin && i.id === origin.automation && i.version !== origin.version);
    return found && h("p",{class:"ui-quiet auto-newer"},`플러그인 ${found.from}에 이 자동화의 다른 버전(${found.version})이 있습니다. 지금 것은 그대로 둡니다. `,
        button("그 버전으로 새로 만들기",() => open(found),{kind:"quiet"}));
}
