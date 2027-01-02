import { runtimes } from "../app/labels";
import { badge, button, details, field, h, input, lateDrawing, restFocus, select, type Option } from "../ui";
import { fieldsOf, withValue, type Decision, type Found, type Mapping, type Place, type Project,
    type Repositories, type RepositoryRule, type Solution, type State } from "./model";
import { controlOf, drawAround, keyed, resting } from "./focus";
import type { Host, View } from "./panel";

const clis = ["claude","codex","antigravity","shell"].map(value => ({value,label:runtimes[value]}));
const places: Record<Place,string> = {local:"이 컴퓨터",docker:"Docker 컨테이너"};
const modes = [{value:"fork",label:"이슈마다 따로 만들기"},{value:"shared",label:"연결된 폴더 그대로 사용"}];
const nothing = {value:"",label:"선택"}, most = 50;
const split = (text: string) => text.split(",").map(v => v.trim()).filter(Boolean);
interface Sample { solution: string; cycle: string }
type Choices = Partial<Pick<Mapping,"runtime" | "profile" | "environment" | "prompt">>;

export function mappingView(host: Host): View & {sample(solution: string[], cycle: string[]): void; invalidateRepositories(): void} {
    const element = resting("mapping",h("section")), result = h("div"), sampleList = resting("samples",h("div"));
    const problem = h("div",{class:"ig-problem"}), previewProblem = h("div",{class:"ig-problem"});
    const connected = new Map<string,Repositories>(), asked = new Map<string,number>(), failed = new Set<string>();
    const expanded = new Map<string,boolean>(), customBoxes = new Map<string,HTMLDetailsElement>();
    const samples: Sample[] = [{solution:"",cycle:""}];
    let draft: Mapping | undefined, saved = "", revision = 0, state: State | undefined, projectNames = "", behind = false, previewTurn = 0, repoEpoch = 0, reposInvalidated = false, replaceWhenDrawn = false;
    const {now,late:drawLater} = lateDrawing(element,() => drawAround(element,make));
    /** `to`: the control that takes the focus, in what was added. */
    function draw(to?: string) {
        now();
        if (to !== undefined) controlOf(element,to)?.focus();
    }
    /** Repositories and bases have no ID of their own. */
    const tags = new WeakMap<object,string>();
    let tagged = 0;
    function tagOf(thing: object) {
        const tag = tags.get(thing) ?? String(++tagged);
        tags.set(thing,tag);
        return tag;
    }
    const dirty = () => draft !== undefined && JSON.stringify(draft) !== saved;

    function clearRepositories() {
        connected.clear();
        asked.clear();
        failed.clear();
        repoEpoch++;
    }
    async function repositories(project: string, retry = false) {
        if (!project || connected.has(project) || asked.has(project) || (!retry && failed.has(project))) return;
        if (!host.projects().some(p => p.id === project)) return;
        const epoch = repoEpoch;
        asked.set(project,epoch);
        const found = await host.act(() => host.request<Repositories>("integrationRepositories",{project}),{again:() => repositories(project,true),current:() => epoch === repoEpoch});
        if (asked.get(project) === epoch) asked.delete(project);
        if (!host.alive() || epoch !== repoEpoch) return;
        // Drawing asks again for what is missing, so after a failure that waits for the user.
        if (found) { failed.delete(project); connected.set(project,found); drawLater(); }
        else failed.add(project);
    }
    const project = (id: string): Project | undefined => host.projects().find(p => p.id === id);
    const repositoryName = (projectId: string, id: string) => connected.get(projectId)?.repositories.find(r => r.id === id)?.name ?? "알 수 없는 저장소";

    function choices(target: Choices, inherit: boolean) {
        const at = tagOf(target);
        const none: Option[] = inherit ? [{value:"",label:"기본값 사용"}] : [], usual = inherit ? "기본값 사용" : "";
        const put = (key: keyof Choices) => (value: string) => { if (value === "" && inherit) delete target[key]; else Object.assign(target,{[key]:value}); };
        const runtime = target.runtime ?? "", environment = target.environment ?? "";
        const where = Object.entries(places).map(([value,label]) => ({value,label}));
        return h("div",{class:"ig-grid"},
            field("AI 도구",keyed("runtime:" + at,select([...none,...clis],{value:runtime,onchange:put("runtime")}))).root,
            field("실행 위치",keyed("environment:" + at,select([...none,...where],{value:environment,onchange:put("environment")})),
                {hint:"이 컴퓨터에서 실행하면 CCC가 격리하지 않습니다. AI 도구가 내 파일과 로그인을 그대로 사용합니다."}).root,
            field("프로필",input({code:true,max:64,value:target.profile,placeholder:usual || "default",oninput:v => put("profile")(v.trim())}),
                {hint:"이 컴퓨터에서 실행하면 default만 사용합니다."}).root,
            field("시작 명령 (선택)",input({code:true,max:2000,value:target.prompt,placeholder:usual || "예: /talos:develop {{issue.key}}",oninput:put("prompt")}),
                {hint:"{{issue.key}}와 {{issue.url}}을 쓸 수 있습니다. Claude와 Codex에 첫 입력으로 전달합니다."}).root);
    }
    /** `around`: what it stood in. */
    const removal = (label: string, run: () => void, around: string) => button(label,() => { run(); now(); restFocus(controlOf(element,around) ?? element); },{kind:"quiet"});
    const without = (list: unknown[], item: unknown) => () => { list.splice(list.indexOf(item),1); };
    function baseRow(rule: RepositoryRule, base: RepositoryRule["bases"][number]) {
        const cycle = input({value:base.cycle,max:200,placeholder:"값 (예: 정기)",label:"주기 값",
            oninput(v) { if (v.trim()) base.cycle = v; else delete base.cycle; }});
        const branch = input({code:true,value:base.branch,max:200,placeholder:"브랜치 (예: develop)",label:"기준 브랜치",oninput(v) { base.branch = v.trim(); }});
        return h("div",{class:"ig-base"},cycle,keyed("branch:" + tagOf(base),branch),removal("삭제",without(rule.bases,base),"card:" + tagOf(rule)));
    }
    function repositoryCard(solution: Solution, rule: RepositoryRule) {
        const at = tagOf(rule), known = connected.get(solution.project), all = (known?.repositories ?? []).map(r => ({value:r.id,label:r.name}));
        const explained = (draft!.cycleField || "주기") + " 값별 기준 브랜치. 값을 비우면 나머지 모든 값에 적용합니다."
            + (rule.mode === "shared" ? " 연결된 폴더의 브랜치는 바꾸지 않고 병합 대상으로만 씁니다." : "");
        const hint = known && !known.fork ? "이 CCC에서는 폴더를 따로 만들 수 없어 연결된 폴더를 그대로 사용합니다." : undefined;
        return resting("card:" + at,h("div",{class:"ig-card"},h("div",{class:"ig-grid"},
            field("저장소",keyed("repository:" + at,select(withValue([nothing,...all],rule.repository),{value:rule.repository,onchange(v) { rule.repository = v; }}))).root,
            field("작업 폴더",keyed("mode:" + at,select(modes,{value:rule.mode,onchange(v) { rule.mode = v as RepositoryRule["mode"]; draw(); }})),{hint}).root),
        h("small",{class:"ui-quiet"},explained),...rule.bases.map(base => baseRow(rule,base)),
        h("div",{class:"ig-row"},button("기준 브랜치 추가",() => { const base = {branch:""}; rule.bases.push(base); draw("branch:" + tagOf(base)); },{data:{key:"add-base:" + at}}),
            removal("저장소 삭제",without(solution.repositories,rule),"card:" + solution.id))));
    }
    function solutionCard(solution: Solution) {
        void repositories(solution.project);
        const projects = withValue([nothing,...host.projects().map(p => ({value:p.id,label:p.name}))],solution.project);
        function add() {
            const rule: RepositoryRule = {repository:"",mode:connected.get(solution.project)?.fork === false ? "shared" : "fork",bases:[{branch:""}]};
            solution.repositories.push(rule);
            draw("repository:" + tagOf(rule));
        }
        const hasOverride = [solution.runtime,solution.profile,solution.environment,solution.prompt].some(v => v !== undefined);
        const custom = details("이 솔루션만 다르게 실행",[choices(solution,true)],expanded.get(solution.id) ?? hasOverride);
        custom.querySelector("summary")!.dataset.key = "custom:" + solution.id;
        customBoxes.set(solution.id,custom);
        return resting("card:" + solution.id,h("div",{class:"ig-card"},h("div",{class:"ig-grid"},
            field("솔루션",keyed("solution:" + solution.id,input({value:solution.name,max:200,oninput(v) { solution.name = v; }}))).root,
            field(draft!.solutionField + " 값",input({value:solution.match.join(", "),placeholder:"예: TMF 5.*, TMF-LTS",
                oninput(v) { solution.match = split(v); }}),
                {hint:"쉼표로 구분합니다. *는 모든 글자입니다."}).root,
            field("프로젝트",keyed("project:" + solution.id,select(projects,{value:solution.project,onchange(v) { failed.delete(v); Object.assign(solution,{project:v,repositories:[]}); draw(); }}))).root),
        ...solution.repositories.map(r => repositoryCard(solution,r)),
        solution.repositories.length > 1 && h("small",{class:"ui-quiet"},"메인 세션은 첫 번째 저장소에서 엽니다."),
        custom,
        h("div",{class:"ig-row"},button("저장소 추가",add,{blocked:solution.project ? "" : "프로젝트를 먼저 고르세요.",data:{key:"add-repository:" + solution.id}}),
            removal("솔루션 삭제",without(draft!.solutions,solution),"solutions"))));
    }
    /** Says what is unfinished in the user's words, before the server refuses it. */
    function unfinished(m: Mapping) {
        if ([m,...m.fields ?? []].some(f => !f.solutionField.trim() || !f.cycleField.trim()) || !m.profile) return "필드 이름과 기본 프로필을 입력하세요.";
        for (const s of m.solutions) {
            if (!s.name.trim() || !s.match.length || !s.project) return "솔루션마다 이름, 값, 프로젝트를 정하세요.";
            if (s.match.length > most || s.repositories.some(r => r.bases.length > most)) return s.name + "의 값과 기준 브랜치는 " + most + "개까지 정할 수 있습니다.";
            if (s.repositories.some(r => !r.repository || r.bases.some(b => !b.branch))) return s.name + "의 저장소와 기준 브랜치를 모두 정하세요.";
        }
    }
    function outcome(decision: Decision) {
        if (decision.state === "waiting") return h("div",{class:"ig-wide"},badge("대기","wait")," ",decision.explanation.join(" / "));
        const {plan,prompt,explanation} = decision;
        const solution = draft!.solutions.find(s => s.id === plan.solution)?.name ?? "";
        const based = ({base,mode}: typeof plan.repositories[number]) => {
            if (!base) return mode === "shared" ? " (연결된 폴더)" : "";
            return (mode === "fork" ? " ← " : " (연결된 폴더) → ") + base;
        };
        const repositories = plan.repositories.map(r => repositoryName(plan.project,r.repository) + based(r)).join(", ");
        const rest = [repositories,runtimes[plan.runtime],places[plan.environment],prompt].filter(Boolean).join(" · ");
        const target = solution + " · " + (project(plan.project)?.name ?? "없어진 프로젝트");
        return h("div",{class:"ig-wide"},h("b",{},target)," · " + rest,h("p",{class:"ui-quiet"},explanation.join(" / ")));
    }
    async function preview(real: boolean) {
        const mine = ++previewTurn;
        const wrong = unfinished(draft!);
        if (wrong) { result.replaceChildren(); return host.wrong(previewProblem,wrong); }
        const [watch] = state!.watches;
        if (real && !watch) { result.replaceChildren(); return host.wrong(previewProblem,"이슈 탭에서 조건을 먼저 저장하세요."); }
        const given = samples.filter(s => s.solution || s.cycle).map(s => ({solution:split(s.solution),cycle:split(s.cycle)}));
        type Answer = Found & {samples: {solution: string[]; cycle: string[]; decision: Decision}[]};
        const answer = await host.act(() => host.request<Answer>("integrationPreview",{mapping:draft,
            ...(real ? {issues:{connection:watch.connection,query:watch.query}} : {samples:given})}),{place:previewProblem,again:() => preview(real),current:() => mine === previewTurn});
        if (!answer || mine !== previewTurn || !host.alive()) return;
        const rows = [...answer.samples.map(s => ({title:s.solution.join(", ") + " · " + (s.cycle.join(", ") || "주기 없음"),decision:s.decision})),
            ...answer.issues.map(i => ({title:i.key + " " + i.title,decision:i.decision}))];
        const none = h("p",{class:"ui-quiet"},real ? "조건에 맞는 이슈가 없습니다." : "확인할 값을 입력하세요.");
        result.replaceChildren(...rows.length ? rows.map(r => h("div",{class:"ig-item"},h("div",{class:"ig-title"},r.title),outcome(r.decision))) : [none]);
    }
    /** Jira and Git services name their fields differently, so each connection may have its own. */
    function connectionFields(m: Mapping) {
        const all = state?.connections ?? [], known = new Map(all.map(c => [c.id,c]));
        const own = (m.fields ?? []).map(fields => ({c:known.get(fields.connection),fields}));
        const rest = all.filter(c => !m.fields?.some(f => f.connection === c.id));
        function remove(connection: string) {
            m.fields = m.fields!.filter(f => f.connection !== connection);
            if (!m.fields.length) delete m.fields;
        }
        function add(c: State["connections"][number]) {
            const git = c.kind === "github" || c.kind === "gitlab";
            const {solutionField,cycleField} = git ? {solutionField:"milestone",cycleField:"labels"} : fieldsOf(m,c.id);
            (m.fields ??= []).push({connection:c.id,solutionField,cycleField});
            draw("fields:" + c.id);
        }
        const rows = own.map(({c,fields}) => {
            const name = c?.name ?? "없어진 연결";
            return h("div",{class:"ig-base"},
                keyed("fields:" + fields.connection,input({value:fields.solutionField,max:200,label:name + " 솔루션 필드",oninput(v) { fields.solutionField = v; }})),
                input({value:fields.cycleField,max:200,label:name + " 기준 브랜치 필드",oninput(v) { fields.cycleField = v; }}),
                removal(c ? c.name + "만의 필드 삭제" : "없어진 연결 필드 삭제",() => remove(fields.connection),"mapping"));
        });
        if (!rest.length || all.length < 2 && !own.length) return rows;
        return [...rows,h("div",{class:"ig-row"},h("small",{class:"ui-quiet"},"필드 이름이 다른 연결:"),...rest.map(c => button(c.name + " 따로 정하기",() => add(c),{data:{key:"add-fields:" + c.id}})))];
    }
    function drawSamples() {
        sampleList.replaceChildren(...samples.map(s => h("div",{class:"ig-base"},
            keyed("sample:" + tagOf(s),input({value:s.solution,max:200,placeholder:draft?.solutionField,label:"솔루션 필드 값",oninput(v) { s.solution = v; }})),
            input({value:s.cycle,max:200,placeholder:draft?.cycleField,label:"주기 필드 값",oninput(v) { s.cycle = v; }}),
            button("삭제",() => { samples.splice(samples.indexOf(s),1); drawSamples(); restFocus(sampleList); },{kind:"quiet"}))));
    }
    /** What the server has now, also if somebody else changed it meanwhile. */
    function takeOver() {
        replaceWhenDrawn = false;
        previewTurn++;
        expanded.clear();
        customBoxes.clear();
        problem.replaceChildren();
        previewProblem.replaceChildren();
        result.replaceChildren();
        saved = JSON.stringify(state!.mapping);
        draft = JSON.parse(saved) as Mapping;
        ({revision} = state!);
    }
    async function save() {
        const wrong = unfinished(draft!);
        if (wrong) return host.wrong(problem,wrong);
        // The server would refuse it, and reading again alone keeps what is written here.
        if (state!.revision > revision) return host.wrong(problem,"다른 화면에서 매핑을 바꿨습니다. ‘되돌리기’를 눌러 바뀐 매핑을 불러온 뒤 다시 고치세요. 여기서 고친 내용은 사라집니다.");
        const own = draft!, text = JSON.stringify(own);
        const request = () => host.carryOut("솔루션 매핑","매핑을 저장했습니다. 대기 중인 이슈를 다시 확인합니다.",
            send => send<{revision: number}>("integrationMappingSave",{mapping:JSON.parse(text) as Mapping,revision}));
        const answer = await host.act(request,{place:problem,about:() => draft});
        if (!answer || !host.alive()) return;
        if (draft === own) {
            saved = text;
            revision = answer.revision;
        }
        await host.reload();
    }
    function make() {
        if (replaceWhenDrawn) {
            replaceWhenDrawn = false;
            if (!dirty() && state && state.revision !== revision) takeOver();
        }
        if (!draft) return;
        behind = false;
        const m = draft, noWatch = state?.watches.length ? "" : "이슈 탭에서 조건을 먼저 저장하세요.";
        for (const [id,box] of customBoxes) if (element.contains(box)) expanded.set(id,box.open);
        customBoxes.clear();
        const liveIds = new Set(m.solutions.map(s => s.id));
        for (const id of expanded.keys()) if (!liveIds.has(id)) expanded.delete(id);
        drawSamples();
        const scroller = element.closest(".section-panel"), top = scroller?.scrollTop ?? 0;
        element.replaceChildren(h("p",{class:"ui-quiet"},"이슈의 값으로 프로젝트, 저장소, 기준 브랜치를 정합니다. 직접 시작과 자동 시작이 같은 매핑을 씁니다. 하나로 정할 수 없으면 시작하지 않고 기다립니다."),
            h("div",{class:"ig-grid"},field("솔루션을 정하는 필드",input({value:m.solutionField,max:200,oninput(v) { m.solutionField = v; }}),
                {hint:"Jira 수정 버전은 fixVersions, GitHub와 GitLab은 milestone, labels, repository"}).root,
            field("기준 브랜치를 정하는 필드",input({value:m.cycleField,max:200,oninput(v) { m.cycleField = v; }}),{hint:"Jira 화면에 보이는 필드 이름"}).root),
            ...connectionFields(m),
            h("h3",{},"기본 실행 방법"),choices(m,false),
            resting("solutions",h("h3",{},"솔루션")),...m.solutions.map(solutionCard),
            h("div",{class:"ig-row"},button("솔루션 추가",() => { const id = crypto.randomUUID(); m.solutions.push({id,name:"",match:[],project:"",repositories:[]}); draw("solution:" + id); },{data:{key:"add-solution"}}),
                button("매핑 저장",save,{kind:"main",data:{key:"save-mapping"}}),button("되돌리기",() => { takeOver(); draw(); },{kind:"quiet",data:{key:"undo-mapping"}})),problem,
            h("h3",{},"미리보기"),h("p",{class:"ui-quiet"},"저장하기 전의 내용으로 확인합니다. 아무것도 시작하지 않습니다."),sampleList,
            h("div",{class:"ig-row"},button("값 추가",() => { const s = {solution:"",cycle:""}; samples.push(s); drawSamples(); controlOf(element,"sample:" + tagOf(s))?.focus(); },{data:{key:"add-sample"}}),button("미리보기",() => preview(false),{data:{key:"preview-values"}}),
                button("실제 이슈로 확인",() => preview(true),{blocked:noWatch,data:{key:"preview-issues"}})),previewProblem,result);
        if (scroller) scroller.scrollTop = top;
    }
    return {
        element,dirty,
        update(next,reconnected) {
            const names = JSON.stringify([host.projects().map(p => [p.id,p.name,(p.checkouts ?? []).map(c => [c.id,c.path])]),next.connections.map(c => [c.id,c.name])]);
            const watched = !!state?.watches.length !== !!next.watches.length;
            const first = !draft, keep = dirty(), reset = reposInvalidated || names !== projectNames || !!reconnected;
            if ((names !== projectNames || reconnected) && !reposInvalidated) clearRepositories();
            reposInvalidated = false;
            state = next;
            behind ||= reset || watched;
            projectNames = names;
            // Unsaved input stays. Saving it then reports that another page was faster.
            const replaced = !keep && next.revision !== revision;
            if (first) takeOver();
            else if (replaced) replaceWhenDrawn = true;
            if (first || replaced || behind) drawLater();
            if (reset && draft) for (const s of draft.solutions) if (s.project) void repositories(s.project);
        },
        invalidateRepositories() {
            clearRepositories();
            reposInvalidated = true;
            behind = true;
        },
        sample(solution,cycle) {
            previewTurn++;
            samples.splice(0,samples.length,{solution:solution.join(", "),cycle:cycle.join(", ")});
            previewProblem.replaceChildren();
            result.replaceChildren();
            const isInside = element.contains(document.activeElement);
            draw();
            sampleList.scrollIntoView({block:"center"});
            if (isInside) restFocus(sampleList);
        },
    };
}
