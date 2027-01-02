import { allSteps, needsProject } from "../../src/automation/domain/rule.js";
import { RequestError } from "../app/contract";
import { runtimes } from "../app/labels";
import { button, choice, dialog, field, h, icon, iconButton, menu, notice, row, section, select, textarea, toast, toggle, type Child, type MenuItem, bare } from "../ui";
import { newId } from "../ui/element";
import * as blocks from "./blocks";
import type { Group, Place } from "./blocks";
import { detailOf, face, groupTitle, lacking, lookOf, offers, pictureOf, startPicture } from "./blockview";
import { askCondition } from "./condition";
import { restFocus } from "../ui/atoms/rest";
import { keepPlace } from "./focus";
import { insertAt, problemNotices, visualEditor } from "./editor";
import { job, titleOf, type Catalog, type Choices, type Definition, type JsonObject, type Problem, type StepDefinition } from "./model";
import { placeName, placeOptions } from "./places";
import { whenText } from "./simple";
import { askSkill, skillName, type ChosenSkill, type Skill } from "./skills";
import { offered } from "./values";
import { edited, type Work } from "./work";

export interface FlowPorts {
    catalog: Catalog;
    choices(): Choices;
    choicesReady?(): boolean;
    projects: {id: string; name: string}[];
    /** What a new block of an agent uses if the automation has none yet. */
    crew(): {runtime: string; environment: string};
    title(type: string): string;
    /** Says why the start cannot work yet, for example without a connection. */
    lacks(): string | undefined;
    /** It has run before. */
    ran(): boolean;
    skills(project?: string): Promise<Skill[]>;
    /** Another project offers other values. */
    moved(w: Work): void;
    open(panel: "integrations" | "plugins"): void;
    advanced(): void;
    history(): void;
    preview(): void;
    keep(w: Work): unknown;
    apply(w: Work): Promise<unknown>;
    attempt(w: Work): Promise<unknown>;
    /** Draws for a late answer once the user presses nothing. */
    calm(draw: () => void): void;
    ask?(): AbortSignal;
    triggerChanged?(): void;
    failed(error: unknown): void;
}
const placeText = (environment: string) => environment === "docker" ? "Docker 컨테이너에서 실행" : "이 컴퓨터에서 실행, 내 권한 전체";
/** The button that turns it on says this in the words of the blocks. */
const noSteps = "단계를 하나 이상 추가하세요.";
const dragged = "application/x-ccc-block";

/** What the first field of an agent's block is called, also where it is said to be empty. */
const taskLabel = (skill: boolean) => skill ? "스킬에 함께 줄 내용" : "할 일";

/** One start and the blocks below it, from top to bottom. A block opens in its place. */
export function flowView(w: Work, bar: HTMLElement, ports: FlowPorts) {
    const root = h("div",{class:"auto-flow"}), foot = h("div",{class:"auto-foot"}), {catalog} = ports;
    const life = new AbortController();
    const askSignal = () => ports.ask ? AbortSignal.any([life.signal,ports.ask()]) : life.signal;
    /** `when`, `crew` or the ID of a step. */
    let open: string | undefined, pendingOpen: string | undefined, pendingEnv = false, pendingKeep = false, form: {dispose(): void} | undefined, before = "", problems = w.problems, skills: Skill[] = [], gone = false, held: string | undefined;
    let skillsOf: string | undefined | null = null, skillsLoading: string | undefined | null = null, skillsTurn = 0;
    const choicesReady = () => ports.choicesReady ? ports.choicesReady() : true;
    type Waiting = {title: string; when: Group["when"]} | {title: string; phrase: string; judgeId: string};
    /** A condition that has no block yet. The engine knows none without one. */
    let waiting: Waiting | undefined;
    let rooms: {host: HTMLElement; own(p: Problem): boolean}[] = [];
    const d = () => w.draft, now = () => JSON.stringify([w.draft,w.project]);
    const agents = () => [...d().steps,...d().failed ?? []].filter(s => s.type === job);
    const hasSkill = () => agents().some(s => s.input.skill);
    async function loadSkills(place = w.project) {
        const mine = ++skillsTurn;
        skillsLoading = place;
        try {
            const found = await ports.skills(place);
            if (!gone && mine === skillsTurn && place === w.project) {
                skills = found;
                skillsOf = place;
            }
            return found;
        } finally {
            if (mine === skillsTurn) skillsLoading = null;
        }
    }
    function syncSkills() {
        const place = w.project;
        if (skillsOf !== null && skillsOf !== place || skillsLoading !== null && skillsLoading !== place) {
            skills = [];
            skillsOf = null;
            skillsLoading = null;
            skillsTurn++;
        }
        if (!hasSkill() || skillsOf === place || skillsLoading === place) return;
        const mine = skillsTurn + 1;
        void loadSkills(place).then(() => {
            if (gone || mine !== skillsTurn || place !== w.project) return;
            ports.calm(() => { if (!gone && mine === skillsTurn && place === w.project && (!open || open === "crew" && !root.querySelector(".ui-menu:popover-open"))) draw(); });
        },() => undefined);
    }
    const look = (step: StepDefinition | undefined, place: Place) => lookOf(d(),blocks.known(d(),step,place,catalog),catalog,skills);

    function room(own: (p: Problem) => boolean) {
        const host = h("div",{class:"auto-problems"});
        rooms.push({host,own});
        return host;
    }
    /** The path of a value that is gone tells nobody anything. */
    const goneText = /^앞 단계나 이벤트에 없는 값입니다: (.*)$/, pathIn = (p: Problem) => goneText.exec(p.text)?.[1];
    const merged = (list: Problem[]): Problem[] => {
        const lost = list.filter(pathIn), [one] = lost;
        return [...list.filter(p => !pathIn(p)),...(one ? [{...one,text:"지운 블록이나 다른 시작 조건의 값을 쓰고 있습니다. 눌러서 고치세요."}] : [])];
    };
    /** What is said already as `채울 것` is not repeated, and nothing is wrong yet with what is being written. */
    function tell() {
        const all = [...d().steps,...d().failed ?? []];
        for (const {host,own} of rooms) host.replaceChildren(...problemNotices(merged(problems.filter(p => own(p) && (p.step === undefined || p.step !== open)
            && !(p.step && p.text.endsWith(": 값이 필요합니다.") && lacking(all.find(s => s.id === p.step)!,catalog).length)))).filter((n): n is HTMLDivElement => !!n));
    }
    /** One thing is open at a time. Closing it keeps what was changed. */
    function turn(next: string | undefined, focus?: string) {
        const changed = open && before !== now();
        if (next !== undefined && next !== "crew" && !choicesReady()) {
            pendingOpen = next;
            open = undefined;
            before = now();
            draw();
            if (changed) kept();
            return;
        }
        pendingOpen = undefined;
        open = next;
        before = now();
        draw();
        if (next && focus) root.querySelector<HTMLElement>(`[data-block="${CSS.escape(focus)}"] .auto-open :is(textarea,input,select,button)`)?.focus();
        else if (focus && !document.activeElement?.classList.contains("auto-face")) restAt(focus);
        if (changed) kept();
    }
    /** The block itself, not a control in it. */
    function restAt(key: string) {
        const found = root.querySelector<HTMLElement>(`[data-block="${CSS.escape(key)}"]`);
        if (found) restFocus(found);
    }
    function kept() {
        blocks.forget(d());
        if (pendingEnv) { pendingKeep = true; return; }
        pendingKeep = false;
        ports.keep(w);
    }
    /** A change of the order, or a block that came or went. */
    function changed(focus?: string) {
        pendingOpen = undefined;
        open = undefined;
        kept();
        draw();
        if (focus) restAt(focus);
    }

    function created(place: Place, type: string, group: Group | undefined, skill?: ChosenSkill) {
        const {steps} = d(), last = group?.steps.at(-1), earlier = place === "failed" ? steps : last ? steps.slice(0,steps.indexOf(last) + 1) : steps;
        const next = last && place === "steps" ? steps[steps.indexOf(last) + 1] : undefined, from = blocks.known(d(),next,place,catalog);
        const info = catalog.operations.find(o => o.id === type)!, input: JsonObject = blocks.filled(info.input,from);
        if (type === job) {
            const existing = blocks.crew(d()), {runtime,environment} = existing ?? ports.crew(), about = place === "failed" ? "\n\n실패한 이유:\n{{failure.message}}" : blocks.material(d(),earlier,from);
            if (!existing && !choicesReady()) pendingEnv = true;
            Object.assign(input,{runtime,environment});
            // A skill always gets some words along, and it may have been made for none.
            if (about || skill) input.prompt = skill ? about.trim() || "이 스킬대로 진행해 주세요." : about;
            if (skill) input.skill = {...skill};
        } else if (place === "failed" && info.input.properties?.text) input.text = "‘{{failure.title}}’에서 실패했습니다: {{failure.message}}";
        if (type === "approve") input.question = "이어서 진행할까요?";
        if (type === "delay") input.minutes = 10;
        return {id:blocks.newStepId(d(),type),type,input} as StepDefinition;
    }
    function insert(place: Place, step: StepDefinition, group?: Group) {
        const first = waiting && group === waiting as unknown;
        if (first) {
            const ready = materialize(waiting!);
            blocks.newGroup(d(),step,ready.title,ready.when);
            waiting = undefined;
        } else blocks.add(d(),place,step,group);
        open = undefined;
        turn(step.id,step.id);
        kept();
    }
    function adder(place: Place, group?: Group) {
        const isWaiting = !!waiting && group === waiting as unknown;
        const made = button("블록 추가",undefined,{icon:"plus",kind:"quiet",data:{key:"add-" + place + (isWaiting ? "-waiting" : group ? "-" + (group.id ?? "group") : "")}});
        const real = group && !isWaiting ? group : undefined;
        const put = (type: string, skill?: ChosenSkill) => insert(place,created(place,type,real,skill),group);
        // An open block closes with the choice. Drawing anew now would take away the button that the menu belongs to.
        menu(made,() => {
            const items = offers(catalog,{failed:place === "failed",inside:!!group,issue:d().trigger.type.startsWith("issue."),add:put,skill() { void chooseSkill().then(s => { if (s) put(job,s); }); },condition() { void addCondition(); },others(rest) {
                void dialog("어떤 블록을 추가할까요?",close => rest.map(({title,items}) => section(title,items.map(i => row({title:i.label,detail:i.detail,lead:icon(i.icon!),open() { close(); i.run(); }})))),{signal:askSignal()});
            }});
            return waiting && place === "steps" && !group
                ? items.map(item => item.label === "조건" ? {...item,blocked:"먼저 빈 조건에 블록을 추가하거나 조건을 지우세요."} : item)
                : items;
        });
        return h("div",{class:"auto-adder"},made);
    }
    const chooseSkill = () => askSkill(() => loadSkills(w.project),{plugins:() => ports.open("plugins"),failed:ports.failed,signal:askSignal()}).then(s => gone ? undefined : s);

    /** Asks for a condition. What an agent decides is asked at the nearest one before. */
    async function pickCondition(title: string, earlier: StepDefinition[], next: StepDefinition | undefined, given?: Group["when"]): Promise<Waiting | undefined> {
        const [judge] = blocks.judges(earlier), {from,words} = look(next,"steps"), said = given && blocks.judgement(d(),given), by = said?.step ?? judge;
        const found = await askCondition(title,{from,words,...(by ? {judge:titleOf(catalog,by)} : {}),...(given ? {now:{when:given,...(said ? {phrase:said.phrase} : {})}} : {}),about:w,advanced:ports.advanced,signal:askSignal()});
        if (!found || gone) return undefined;
        if (found.phrase === undefined) return {title:blocks.sentence(found.when,from,words),when:found.when};
        return {title:found.phrase,phrase:found.phrase,judgeId:by!.id};
    }
    function materialize(picked: Waiting): {title: string; when: Group["when"]} {
        if ("when" in picked) return picked;
        const by = d().steps.find(s => s.id === picked.judgeId);
        if (!by) throw new Error("Missing judge step: " + picked.judgeId);
        return {title:picked.title,when:blocks.judged(by,picked.phrase)};
    }
    async function condition(title: string, earlier: StepDefinition[], next: StepDefinition | undefined, given?: Group["when"]) {
        const picked = await pickCondition(title,earlier,next,given);
        return picked && materialize(picked);
    }
    const waitingUses = (target: Waiting, steps: StepDefinition[]) =>
        "when" in target ? blocks.conditionUses(target.when,steps) : steps.some(s => s.id === target.judgeId);
    async function addCondition() {
        if (waiting) return;
        const next = await pickCondition("언제 할까요?",d().steps,undefined);
        if (!next || gone || waiting) return;
        waiting = next;
        draw();
        const added = root.querySelector<HTMLElement>("[data-key=add-steps-waiting]")?.closest<HTMLElement>(".auto-group-of");
        if (added) restFocus(added);
    }

    function deleted(steps: StepDefinition[], name: string) {
        const users = blocks.usersOf(d(),steps), dropped = waiting && waitingUses(waiting,steps) ? structuredClone(waiting) : undefined;
        const allBefore = allSteps(d()), old = structuredClone(d()), allOld = allSteps(old);
        const oldFormats = new Map<StepDefinition,string>();
        allBefore.forEach((step,i) => {
            const text = w.formats.get(step);
            if (text !== undefined) oldFormats.set(allOld[i],text);
        });
        if (dropped) waiting = undefined;
        const hadPendingEnv = pendingEnv;
        blocks.remove(d(),steps);
        if (!blocks.crew(d())) pendingEnv = false;
        for (const s of steps) w.formats.delete(s);
        changed();
        const formatState = () => JSON.stringify([...w.formats].map(([s,text]) => [s.id,text]));
        const after = now(), afterWaiting = JSON.stringify(waiting), afterFormats = formatState();
        const hints = [
            users.length ? `${users.map(s => "‘" + titleOf(catalog,s) + "’").join(", ")}에서 이 결과를 쓰고 있어 다시 채워야 합니다.` : "",
            dropped ? `이 결과를 쓰던 빈 조건 ‘${dropped.title}’도 함께 지웠습니다.` : "",
        ].filter(Boolean).join(" ");
        const close = toast(notice({kind:"info",text:`‘${name}’ 블록을 지웠습니다.${hints ? " " + hints : ""}`},{next:{label:"되돌리기",run() {
            close();
            // Whatever was done since then counts more.
            if (gone) return;
            if (now() !== after || JSON.stringify(waiting) !== afterWaiting || formatState() !== afterFormats)
                return ports.failed(new RequestError("changed","그 사이 자동화를 고쳐서 되돌리지 못했습니다.",undefined,{kind:"state",original:"그 사이 자동화를 고쳐서 되돌리지 못했습니다."}));
            w.draft = old;
            if (hadPendingEnv && blocks.crew(d())) {
                if (choicesReady()) {
                    const current = blocks.crew(d()), wanted = ports.crew().environment;
                    if (current && current.environment !== wanted) {
                        blocks.setCrew(d(),{environment:wanted});
                        if (wanted !== "docker") delete d().profile;
                    }
                } else pendingEnv = true;
            }
            w.formats.clear();
            for (const [step,text] of oldFormats) w.formats.set(step,text);
            if (dropped) waiting = structuredClone(dropped);
            changed(steps[0].id);
        }}}),{key:"automation-block"});
    }
    const moves = (label: string, act: (d: Definition) => boolean, id: string): MenuItem => {
        const free = act(structuredClone(d()));
        return {label,...(!free ? {blocked:"더 옮길 곳이 없습니다."} : blocks.tried(d(),act,false) ? {} : {blocked:"앞 블록의 결과를 쓰므로 그 앞으로 옮길 수 없습니다."}),run() { if (blocks.tried(d(),act)) changed(); }};
    };
    function blockMenu(s: StepDefinition, group?: Group): MenuItem[] {
        return [{...moves("위로",x => blocks.step(x,s.id,-1),s.id),icon:"up"},{...moves("아래로",x => blocks.step(x,s.id,1),s.id),icon:"down"},
            {label:"복제",icon:"plus",run() {
                const copy = structuredClone(s);
                copy.id = blocks.newStepId(d(),s.type);
                blocks.add(d(),blocks.placeOf(d(),s),copy,group);
                const place = blocks.placeOf(d(),copy);
                if (!group) blocks.tried(d(),x => { const list = blocks.listOf(x,place), i = list.findIndex(y => y.id === copy.id); list.splice(list.findIndex(y => y.id === s.id) + 1,0,...list.splice(i,1)); return true; });
                changed(copy.id);
            }},
            {label:"지우기",icon:"close",danger:true,apart:true,run:() => deleted([s],titleOf(catalog,s))}];
    }

    /** Text with the values that it may name. They are picked from a list and shown by their names. */
    function text(s: StepDefinition, place: Place, label: string, placeholder: string) {
        const {from,words} = look(s,place), area = textarea({rows:5,max:30000,value:words.shown(String(s.input.prompt ?? "")),placeholder,oninput(v) {
            if (v.trim()) s.input.prompt = words.stored(v); else delete s.input.prompt;
        }});
        const values = button("값 넣기",undefined,{kind:"quiet",icon:"plus"});
        const readable = from.filter(v => ["string","number","integer","boolean"].includes(String(v.schema.type)) && v.path !== "event.id" && v.path !== "project");
        const {root:named} = field(label,area);
        area.setSelectionRange(0,0);
        if (!readable.length) return [named];
        const holder = h("div",{},values);
        menu(values,() => readable.map(v => ({label:words.name(v.path),run:() => insertAt(area,"〔" + words.name(v.path) + "〕")})));
        return [named,holder];
    }
    function rest(s: StepDefinition, hide: string[] = []) {
        const host = h("div");
        form = visualEditor(host,d(),{catalog,choices:ports.choices(),problems:[],formats:w.formats,only:s,hide,ask:askSignal,changed() {}});
        return host;
    }
    function fields(s: StepDefinition, place: Place): Child[] {
        if (s.type !== job) return [rest(s),s.type === "issue.start" && h("p",{class:"ui-quiet"},"이슈마다 연동 설정에서 정한 프로젝트, 도구와 시작 명령으로 터미널 세션을 엽니다."),
            s.type === "issue.start" && button("연동 설정 열기",() => ports.open("integrations")),
            s.type === "approve" && h("p",{class:"ui-quiet"},"거절하면 여기서 끝납니다.")];
        const skill = s.input.skill as unknown as ChosenSkill | undefined;
        const chosen = skill && h("div",{class:"auto-chosen"},h("span",{},h("strong",{},skillName(skill,skills)),h("span",{class:"ui-quiet"},skills.find(x => x.plugin === skill.plugin && x.skill === skill.skill)?.description)),
            button("다른 스킬",async () => { const next = await chooseSkill(); if (next) { s.input.skill = {...next}; kept(); before = now(); draw(); } }));
        const own = blocks.listOf(d(),place), follows = [...(place === "failed" ? d().steps : []),...own.slice(0,own.indexOf(s))].some(x => x.type === job);
        const asked = d().steps.map(x => x.when && blocks.judgement(d(),x.when)).filter(j => j?.step === s).map(j => "‘" + j!.phrase + "’");
        return [chosen,...text(s,place,taskLabel(!!skill),skill ? "예: 이슈 번호나 지켜야 할 것" : "예: 알림의 원인을 찾아 근거와 함께 정리해 줘. 코드는 바꾸지 마."),
            follows && toggle("새 대화에서 시작",{checked:s.input.fresh === true,onchange(on) { if (on) s.input.fresh = true; else delete s.input.fresh; }}),
            follows && h("p",{class:"ui-quiet"},"끄면 앞 AI 블록의 대화를 이어 갑니다. 검토처럼 새로운 눈이 필요한 일에 켜세요."),
            asked.length > 0 && h("p",{class:"ui-quiet"},"일을 마칠 때 " + [...new Set(asked)].join(", ") + "에 맞는지도 답합니다."),
            rest(s,["runtime","environment","prompt","fields","skill","fresh","profile","account"])];
    }

    function card(key: string, content: Child[], body: () => Child[], actions: Child[] = [], label?: string) {
        const shown = open === key;
        const head = bare({class:"auto-face",attrs:{"aria-expanded":String(shown),...(label ? {"aria-label":label} : {})},onclick:() => turn(shown ? undefined : key,key)},...content);
        return h("div",{class:"auto-block",data:{block:key}},h("div",{class:"auto-block-head"},head,...actions),
            shown && h("div",{class:"auto-open"},...body(),h("div",{class:"ui-actions"},button("확인",() => turn(undefined,key),{kind:"main"}))));
    }
    function more(label: string, items: () => MenuItem[]) {
        const made = iconButton("more",label), holder = h("span",{class:"auto-more"},made);
        menu(made,items);
        return holder;
    }
    function dragging(node: HTMLElement, s: StepDefinition) {
        const mine = (event: DragEvent) => event.dataTransfer?.types.includes(dragged) && held !== undefined && held !== s.id;
        const below = (event: DragEvent) => { const {top,height} = node.getBoundingClientRect(); return event.clientY > top + height / 2; };
        const act = (event: DragEvent) => { const id = held!, under = below(event); return (x: Definition) => blocks.put(x,id,s.id,under); };
        const clear = () => { delete node.dataset.drop; };
        node.draggable = open === undefined;
        node.addEventListener("dragstart",event => {
            held = s.id;
            event.dataTransfer!.effectAllowed = "move";
            event.dataTransfer!.setData(dragged,s.id);
            node.classList.add("held");
        });
        node.addEventListener("dragend",() => { held = undefined; node.classList.remove("held"); });
        node.addEventListener("dragover",event => {
            clear();
            // Where it cannot go, the browser says so with its own sign.
            if (!mine(event) || !blocks.tried(d(),act(event),false)) return;
            event.preventDefault();
            event.dataTransfer!.dropEffect = "move";
            node.dataset.drop = below(event) ? "below" : "above";
        });
        node.addEventListener("dragleave",clear);
        node.addEventListener("drop",event => {
            clear();
            if (!mine(event)) return;
            event.preventDefault();
            const id = held!;
            if (blocks.tried(d(),act(event))) changed(id);
        });
        return node;
    }
    function stepFace(s: StepDefinition, place: Place) {
        const seen = look(s,place), title = titleOf(catalog,s), missing = lacking(s,catalog).map(n => s.type === job && n === "맡길 작업" ? taskLabel(!!s.input.skill) : n);
        const ends = s.type === "condition", name = ends ? blocks.sentence(s.when ?? [],seen.from,seen.words) || "조건이 없습니다" : title;
        const detail = ends ? "아니면 여기서 끝냅니다" : detailOf(s,seen), skill = s.type === job && !!s.input.skill;
        return {name,ends,content:face(pictureOf(s.type,catalog,skill),skill && !s.title ? skillName(s.input.skill as unknown as ChosenSkill,skills) : name,detail,missing.length ? "채울 것: " + missing.join(", ") : "")};
    }
    function block(s: StepDefinition, place: Place, group?: Group) {
        const {name,ends,content} = stepFace(s,place);
        const made = card(s.id,content,
            () => ends ? [h("p",{class:"ui-quiet"},"이 조건에 맞지 않으면 나머지를 하지 않고 끝냅니다."),button("조건 고치기",async () => {
                const i = d().steps.indexOf(s), next = await condition("언제 이어서 할까요?",d().steps.slice(0,i),s,s.when);
                if (next) { s.when = next.when; kept(); before = now(); draw(); }
            })] : fields(s,place),[more(name + " 메뉴",() => blockMenu(s,group))]);
        const shared = JSON.stringify(group?.when ?? "");
        return h("div",{},dragging(made,s),room(p => p.step === s.id && !(pathIn(p) && shared.includes("{{" + pathIn(p) + "}}"))));
    }
    function grouped(group: Group) {
        const [first] = group.steps, {from,words} = look(first,"steps"), title = groupTitle(group,{from,words,catalog,skills}), exact = blocks.sentence(group.when,from,words);
        const edit = async () => {
            if (open) turn(undefined);
            const i = d().steps.indexOf(first), next = await condition("언제 할까요?",d().steps.slice(0,i),first,group.when);
            if (!next) return;
            blocks.setCondition(d(),group,next.title,next.when);
            changed();
        };
        const items = (): MenuItem[] => [{label:"조건 고치기",icon:"edit",run:edit},{...moves("묶음을 위로",x => blocks.stepGroup(x,first.id,-1),first.id),icon:"up"},{...moves("묶음을 아래로",x => blocks.stepGroup(x,first.id,1),first.id),icon:"down"},
            {label:"조건만 없애기",icon:"undo",apart:true,run() { blocks.ungroup(group); changed(first.id); }},{label:"블록과 함께 지우기",icon:"close",danger:true,run:() => deleted(group.steps,title)}];
        const head = bare({class:"auto-face",onclick:() => void edit()},...face("either",title,exact === title ? "" : exact));
        return h("div",{class:"auto-group-of",attrs:{role:"group","aria-label":title}},h("div",{class:"auto-block-head"},head,more(title + " 메뉴",items)),
            room(p => p.step === first.id && !!pathIn(p) && JSON.stringify(group.when).includes("{{" + pathIn(p) + "}}")),
            h("div",{class:"auto-under"},...group.steps.map(s => block(s,"steps",group)),adder("steps",group)));
    }
    function pending() {
        if (!waiting) return [];
        const {title} = waiting;
        return [h("div",{class:"auto-group-of",attrs:{role:"group","aria-label":title}},h("div",{class:"auto-block-head"},h("div",{class:"auto-face"},...face("either",title,"이때 할 블록을 추가하세요")),
            iconButton("close",title + " 조건 지우기",() => { waiting = undefined; turn(undefined); })),h("div",{class:"auto-under"},adder("steps",waiting as Group)))];
    }

    function trigger() {
        const {from,words} = look(d().steps[0],"steps"), {when} = d();
        const lacks = ports.lacks(), note = lacks ?? (w.unclear === "all" ? "시작할 때를 문장에서 찾지 못했습니다. 눌러서 고르세요" : w.unclear ? "문장에 적은 때를 모두 읽지는 못했습니다. 눌러서 확인하세요" : "");
        const only = when?.length ? blocks.sentence(when,from,words) : "";
        const shown = (note: string) => { const [title,detail] = whenText(d(),ports.title,catalog); return face(startPicture(d().trigger.type),title,[!note && detail,only].filter(Boolean).join(" · "),note); };
        return h("div",{},card("when",shown(note),() => {
            const host = h("div"), about = () => blocks.material(d(),[],blocks.known(d(),d().steps[0],"steps",catalog));
            let old = about(), oldType = d().trigger.type;
            form = visualEditor(host,d(),{catalog,choices:ports.choices(),problems:[],formats:w.formats,only:"trigger",ask:askSignal,changed() {
                const curType = d().trigger.type, next = curType === "manual" && oldType !== "manual" ? "" : about();
                w.unclear = undefined;
                if (next !== old) {
                    const hadCrew = !!blocks.crew(d());
                    blocks.followStart(d(),old,next,blocks.crew(d()) ?? ports.crew());
                    if (!hadCrew && !choicesReady() && blocks.crew(d())) pendingEnv = true;
                }
                old = next;
                oldType = curType;
                root.querySelector('[data-block="when"] .auto-face')?.replaceChildren(...shown(ports.lacks() ?? ""));
                const crewFace = root.querySelector<HTMLElement>('[data-block="crew"] .auto-face');
                if (crewFace) {
                    const {said,lack} = crewSummary();
                    crewFace.setAttribute("aria-label","맡길 AI와 프로젝트: " + said);
                    crewFace.replaceChildren(h("span",{class:lack ? "auto-lack" : "ui-quiet"},said));
                }
                for (const [place,list] of [["steps",d().steps],["failed",d().failed ?? []]] as const)
                    for (const s of list) root.querySelector(`[data-block="${CSS.escape(s.id)}"] .auto-face`)?.replaceChildren(...stepFace(s,place).content);
                actions();
                ports.triggerChanged?.();
            }});
            return [host,only && h("p",{class:"ui-quiet"},"이 조건에 맞을 때만 시작합니다: " + only),h("div",{class:"ui-actions"},button(only ? "조건 고치기" : "조건 추가",async () => {
                // Another start may have been chosen since this was drawn, and it brings other values.
                const values = blocks.known(d(),d().steps[0],"steps",catalog).filter(s => !s.path.startsWith("steps.")), {when} = d();
                const next = await askCondition("어떤 때만 시작할까요?",{none:"이렇게 시작할 때는 비교할 값이 없습니다. 다른 시작 조건을 고르거나, 블록을 추가한 뒤 그 앞에 조건을 두세요.",from:values,words:lookOf(d(),values,catalog,skills).words,...(when?.length ? {now:{when}} : {}),about:w,advanced:ports.advanced,signal:askSignal()});
                if (next?.when && !gone) { d().when = next.when; kept(); before = now(); draw(); }
            },{kind:"quiet",icon:only ? "edit" : "plus"}),only && button("조건 없애기",() => { delete d().when; kept(); before = now(); draw(); },{kind:"quiet"}))];
        }),room(p => !p.step && p.text !== noSteps));
    }
    function crewSummary() {
        const using = blocks.crew(d()), place = w.project && placeName(ports.projects,w.project), lack = missingPlace();
        const said = [using && (runtimes[using.runtime] ?? using.runtime),place ?? (lack ? "프로젝트를 고르세요" : "모든 프로젝트"),using && placeText(using.environment),d().notify && "끝나면 알림"].filter(Boolean).join(" · ");
        return {using,said,lack};
    }
    /** Who does it and where. One answer for the whole automation. */
    function crew() {
        const {using,said,lack} = crewSummary();
        const made = card("crew",[h("span",{class:lack ? "auto-lack" : "ui-quiet"},said)],() => {
            const tool = using && choice("맡길 AI",["claude","codex",...(["claude","codex"].includes(using.runtime) ? [] : [using.runtime])].map(id => ({value:id,label:runtimes[id] ?? id,logo:id})),{name:newId(),value:using.runtime});
            tool?.root.addEventListener("change",() => blocks.setCrew(d(),{runtime:tool.value}));
            const {profiles} = ports.choices();
            return [tool?.root,h("div",{class:"auto-fields"},
                field("프로젝트",select(placeOptions(ports.projects,w.project),{value:w.project ?? "",onchange(v) { w.project = v || undefined; syncSkills(); ports.moved(w); }})).root,
                using && field("실행할 곳",select([{value:"local",label:"이 컴퓨터"},{value:"docker",label:"Docker 컨테이너"}],{value:using.environment,onchange(v) { pendingEnv = false; blocks.setCrew(d(),{environment:v}); if (v !== "docker") delete d().profile; if (pendingKeep) kept(); draw(); }}),
                    {hint:using.environment === "docker" ? undefined : "내 권한 전체로 실행합니다."}).root,
                using?.environment === "docker" && (profiles.length > 1 || !!d().profile && !profiles.some(p => p.id === d().profile))
                    && field("계정(프로필)",select(offered([{value:"",label:"기본값"},...profiles.map(p => ({value:p.id,label:p.label}))],d().profile ?? ""),{value:d().profile ?? "",
                    onchange(v) { if (v) d().profile = v; else delete d().profile; }})).root),
                toggle("끝나면 알리기",{checked:!!d().notify,onchange(on) { if (on) d().notify = true; else delete d().notify; }}),h("p",{class:"ui-quiet"},"실패와 질문은 항상 알립니다.")];
        },[],"맡길 AI와 프로젝트: " + said);
        made.classList.add("auto-crew");
        return made;
    }
    const needsPlace = () => needsProject(d(),{operation:id => {
        const info = catalog.operations.find(o => o.id === id);
        return info?.project !== undefined ? info : id === job ? {id,title:"",effect:"write",input:{},output:{},...info,project:true} : info;
    }}).length > 0 || !!w.rule?.needsProject && !edited(w);
    /** Whether the chosen trigger names the project at run time (from catalog metadata, with fallback for minimal catalogs). */
    const triggerProvidesProject = () => {
        const type = d().trigger.type, info = catalog.triggers.find(t => t.id === type);
        return info?.project !== undefined ? info.project : type === "event" || type === "manual";
    };
    const missingPlace = () => !w.project && needsPlace() && !triggerProvidesProject();

    const part = (title: string, ...content: Child[]) => { const heading = h("h3",{id:newId()},title); return h("section",{attrs:{"aria-labelledby":heading.id}},heading,...content); };
    function draw() {
        if (gone) return;
        const back = keepPlace(root);
        form?.dispose();
        form = undefined;
        rooms = [];
        const {steps,failed} = d(), rows = blocks.rowsOf(steps);
        root.replaceChildren(crew(),part("언제",trigger()),
            part("무엇을",...rows.map(r => r.group ? grouped(r.group) : block(r.step,"steps")),...pending(),adder("steps")),
            part("실패하면",...(failed ?? []).map(s => block(s,"failed")),!failed && h("p",{class:"ui-quiet"},"CCC 알림으로 알려 줍니다. 더 할 일이 있으면 블록을 추가하세요."),adder("failed")));
        tell();
        actions();
        back();
    }
    /** What the buttons were drawn for. The bar outlives this rule, so it cannot tell. */
    let drawn = "";
    /** Follows every answer of the server. The blocks stay, because somebody may be typing in them. */
    function actions() {
        const {rule} = w, on = !!rule?.enabled, changed = edited(w) || !!rule?.draft, {type} = d().trigger, byHand = type === "manual" || type === "schedule";
        const applyBlocked = !d().steps.length ? "먼저 블록을 추가하세요." : pendingEnv && !choicesReady() ? "프로젝트 설정을 불러오는 중입니다." : missingPlace() ? "프로젝트를 고르세요." : "";
        const tryBlocked = applyBlocked || (type === "manual" && !w.project && needsPlace()
            ? "프로젝트가 정해지지 않아 여기서 바로 실행할 수 없습니다. 프로젝트를 고르거나 고급의 ‘직접 시작’에서 시작할 프로젝트를 골라 실행하세요." : "");
        const state = JSON.stringify([on,changed,byHand,ports.ran(),applyBlocked,tryBlocked]);
        if (drawn === state) return;
        drawn = state;
        const back = [keepPlace(bar,() => bar.closest("header")),keepPlace(foot,() => root)];
        // What is typed in an open block counts, so it is closed first.
        const press = (act: (w: Work) => Promise<unknown>) => () => { pendingOpen = undefined; open = undefined; draw(); return act(w); };
        bar.replaceChildren(...[byHand && button("한 번 실행해 보기",press(ports.attempt),{blocked:tryBlocked}),!byHand && button("미리보기",() => { turn(undefined); ports.preview(); }),
            !on ? button("켜기",press(ports.apply),{kind:"main",blocked:applyBlocked}) : changed && button("변경 적용",press(ports.apply),{kind:"main",blocked:applyBlocked})].filter(n => !!n));
        foot.replaceChildren(...[ports.ran() && button("실행 기록",ports.history,{kind:"quiet"}),button("고급",() => { turn(undefined); ports.advanced(); },{kind:"quiet"})].filter(n => !!n));
        for (const put of back) put();
    }
    draw();
    // The names of the skills are nicer than their folders. Nobody waits for them.
    syncSkills();
    return {
        root:h("div",{class:"auto-simple"},w.said && h("p",{class:"ui-quiet"},"“" + w.said + "”로 만들었습니다. 확인하고 켜세요."),root,foot),
        show(next: Problem[]) { problems = next; tell(); },
        follow:actions,
        /** For new values to choose from. */
        renew() {
            syncSkills();
            let envUpdated = false, envSettled = false;
            if (pendingEnv && choicesReady()) {
                pendingEnv = false;
                envSettled = true;
                const current = blocks.crew(d()), wanted = ports.crew().environment;
                if (current && current.environment !== wanted) {
                    blocks.setCrew(d(),{environment:wanted});
                    if (wanted !== "docker") delete d().profile;
                    envUpdated = true;
                    pendingKeep = true;
                }
                if (pendingKeep) kept();
            }
            if (pendingOpen && choicesReady()) {
                const next = pendingOpen;
                pendingOpen = undefined;
                if (next === "when" || [...d().steps,...d().failed ?? []].some(s => s.id === next)) {
                    const at = document.activeElement;
                    return turn(next,!at || at === document.body || root.contains(at) ? next : undefined);
                }
            }
            // The card with the project offers what belongs to it. Nothing is typed there.
            if (!open || open === "crew" && !root.querySelector(".ui-menu:popover-open")) draw();
            else if (envSettled) {
                if (envUpdated) {
                    const crewFace = root.querySelector<HTMLElement>('[data-block="crew"] .auto-face');
                    if (crewFace) {
                        const {said,lack} = crewSummary();
                        crewFace.setAttribute("aria-label","맡길 AI와 프로젝트: " + said);
                        crewFace.replaceChildren(h("span",{class:lack ? "auto-lack" : "ui-quiet"},said));
                    }
                }
                actions();
            }
        },
        dispose() { gone = true; skillsTurn++; waiting = undefined; life.abort(); form?.dispose(); },
    };
}
