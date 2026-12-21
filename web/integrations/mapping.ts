import { button, field, h, input, select } from "./dom";
import { fieldsOf, type Decision, Found, Mapping, Place, Project, Repositories, RepositoryRule, Runtime, Solution, State } from "./model";
import type { Host, View } from "./panel";

const runtimes: [Runtime,string][] = [["claude","Claude"],["codex","Codex"],["antigravity","Antigravity"],["shell","셸"]];
const places: [Place,string][] = [["local","이 컴퓨터"],["docker","Docker"]];
const split = (text: string) => text.split(",").map(v => v.trim()).filter(Boolean);
interface Sample { solution: string; cycle: string }

export function mappingView(host: Host): View & {sample(solution: string[], cycle: string[]): void} {
    const element = h("section"), result = h("div"), sampleList = h("div");
    const connected = new Map<string,Repositories>();
    const samples: Sample[] = [{solution:"",cycle:""}];
    let draft: Mapping | undefined, saved = "", revision = 0, state: State | undefined, projectNames = "";
    const dirty = () => draft !== undefined && JSON.stringify(draft) !== saved;

    async function repositories(project: string) {
        if (!project || connected.has(project)) return;
        connected.set(project,{fork:true,repositories:[]});
        const found = await host.act(() => host.request<Repositories>("integrationRepositories",{project}));
        if (!host.alive()) return;
        if (found) connected.set(project,found); else connected.delete(project);
        draw();
    }
    const project = (id: string): Project | undefined => host.projects().find(p => p.id === id);
    const repositoryName = (projectId: string, id: string) => connected.get(projectId)?.repositories.find(r => r.id === id)?.name ?? "알 수 없는 저장소";

    function choices(target: Partial<Pick<Mapping,"runtime" | "profile" | "environment" | "prompt">>, inherit: boolean) {
        const none: ["",string][] = inherit ? [["","기본값 사용"]] : [];
        const set = <K extends "runtime" | "profile" | "environment" | "prompt">(key: K, value: Mapping[K] | "") => { if (value === "" && inherit) delete target[key]; else target[key] = value as Mapping[K]; };
        return h("div",{className:"ig-grid"},
            field("CLI",select<Runtime>(target.runtime ?? "",[...none,...runtimes],v => set("runtime",v))),
            field("실행 위치",select<Place>(target.environment ?? "",[...none,...places],v => set("environment",v)),"이 컴퓨터에서 실행하면 CCC가 격리하지 않습니다. CLI가 내 파일과 로그인을 그대로 사용합니다."),
            field("프로필",input(target.profile ?? "",v => set("profile",v.trim()),{placeholder:inherit ? "기본값 사용" : "default"}),"이 컴퓨터에서 실행하면 default만 사용합니다."),
            field("시작 명령 (선택)",input(target.prompt ?? "",v => set("prompt",v),{placeholder:inherit ? "기본값 사용" : "예: /talos:develop {{issue.key}}"}),"{{issue.key}}와 {{issue.url}}을 쓸 수 있습니다. Claude와 Codex에 첫 입력으로 전달합니다."));
    }
    function repositoryCard(solution: Solution, rule: RepositoryRule) {
        const known = connected.get(solution.project);
        const remove = (list: unknown[], item: unknown) => { list.splice(list.indexOf(item),1); draw(); };
        return h("div",{className:"ig-card"},h("div",{className:"ig-grid"},
            field("저장소",select(rule.repository,[["","선택"],...(known?.repositories ?? []).map((r): [string,string] => [r.id,r.name])],v => { rule.repository = v; })),
            field("작업 폴더",select(rule.mode,[["fork","이슈마다 따로 만들기"],["shared","연결된 폴더 그대로 사용"]],v => { rule.mode = v as RepositoryRule["mode"]; draw(); }),
                known && !known.fork ? "이 CCC에서는 폴더를 따로 만들 수 없어 연결된 폴더를 그대로 사용합니다." : undefined)),
        h("small",{},(draft!.cycleField || "주기") + " 값별 기준 브랜치. 값을 비우면 나머지 모든 값에 적용합니다." + (rule.mode === "shared" ? " 연결된 폴더의 브랜치는 바꾸지 않고 병합 대상으로만 씁니다." : "")),
        ...rule.bases.map(base => h("div",{className:"ig-base"},
            input(base.cycle ?? "",v => { if (v.trim()) base.cycle = v; else delete base.cycle; },{placeholder:"값 (예: 정기)",ariaLabel:"주기 값"}),
            input(base.branch,v => { base.branch = v.trim(); },{placeholder:"브랜치 (예: develop)",ariaLabel:"기준 브랜치"}),
            button("삭제",() => remove(rule.bases,base),"ig-quiet"))),
        h("div",{className:"ig-row"},button("기준 브랜치 추가",() => { rule.bases.push({branch:""}); draw(); }),button("저장소 삭제",() => remove(solution.repositories,rule),"ig-quiet")));
    }
    function solutionCard(solution: Solution) {
        void repositories(solution.project);
        return h("div",{className:"ig-card"},h("div",{className:"ig-grid"},
            field("솔루션",input(solution.name,v => { solution.name = v; })),
            field(draft!.solutionField + " 값",input(solution.match.join(", "),v => { solution.match = split(v); },{placeholder:"예: TMF 5.*, TMF-LTS"}),"쉼표로 구분합니다. *는 모든 글자입니다."),
            field("프로젝트",select(solution.project,[["","선택"],...host.projects().map((p): [string,string] => [p.id,p.name])],v => { solution.project = v; solution.repositories = []; draw(); }))),
        ...solution.repositories.map(r => repositoryCard(solution,r)),
        solution.repositories.length > 1 && h("small",{},"메인 세션은 첫 번째 저장소에서 엽니다."),
        h("details",{open:[solution.runtime,solution.profile,solution.environment,solution.prompt].some(v => v !== undefined)},h("summary",{},"이 솔루션만 다르게 실행"),choices(solution,true)),
        h("div",{className:"ig-row"},Object.assign(button("저장소 추가",() => { solution.repositories.push({repository:"",mode:connected.get(solution.project)?.fork ? "fork" : "shared",bases:[{branch:""}]}); draw(); }),{disabled:!solution.project}),
            button("솔루션 삭제",() => { draft!.solutions.splice(draft!.solutions.indexOf(solution),1); draw(); },"ig-quiet")));
    }
    /** Says what is unfinished in the user's words, before the server refuses it. */
    function unfinished(m: Mapping) {
        if ([m,...m.fields ?? []].some(f => !f.solutionField.trim() || !f.cycleField.trim()) || !m.profile) return "필드 이름과 기본 프로필을 입력하세요.";
        for (const s of m.solutions) {
            if (!s.name.trim() || !s.match.length || !s.project) return "솔루션마다 이름, 값, 프로젝트를 정하세요.";
            if (s.repositories.some(r => !r.repository || r.bases.some(b => !b.branch))) return s.name + "의 저장소와 기준 브랜치를 모두 정하세요.";
        }
    }
    function outcome(decision: Decision) {
        if (decision.state === "waiting") return h("div",{className:"ig-wide"},h("b",{className:"ig-wait"},"대기 · "),decision.explanation.join(" / "));
        const {plan,prompt,explanation} = decision;
        return h("div",{className:"ig-wide"},h("b",{className:"ig-good"},(draft!.solutions.find(s => s.id === plan.solution)?.name ?? "") + " · " + (project(plan.project)?.name ?? "없어진 프로젝트")),
            " · " + plan.repositories.map(r => repositoryName(plan.project,r.repository) + (r.base ? (r.mode === "fork" ? " ← " : " (연결된 폴더) → ") + r.base : r.mode === "shared" ? " (연결된 폴더)" : "")).join(", ") + " · " + runtimes.find(([id]) => id === plan.runtime)![1]
            + " · " + places.find(([id]) => id === plan.environment)![1] + (prompt ? " · " + prompt : ""),h("p",{},explanation.join(" / ")));
    }
    async function preview(source: HTMLButtonElement, real: boolean) {
        const problem = unfinished(draft!);
        if (problem) return host.say(problem,"error");
        const watch = state!.watches[0];
        const answer = await host.act(() => host.request<Found & {samples: {solution: string[]; cycle: string[]; decision: Decision}[]}>("integrationPreview",{mapping:draft,
            ...(real ? {issues:{connection:watch.connection,query:watch.query}} : {samples:samples.filter(s => s.solution || s.cycle).map(s => ({solution:split(s.solution),cycle:split(s.cycle)}))})}),source);
        if (!answer || !host.alive()) return;
        const rows = [...answer.samples.map(s => ({title:s.solution.join(", ") + " · " + (s.cycle.join(", ") || "주기 없음"),decision:s.decision})),
            ...answer.issues.map(i => ({title:i.key + " " + i.title,decision:i.decision}))];
        result.replaceChildren(...rows.length ? rows.map(r => h("div",{className:"ig-item"},h("div",{className:"ig-title"},r.title),outcome(r.decision))) : [h("p",{},real ? "조건에 맞는 이슈가 없습니다." : "확인할 값을 입력하세요.")]);
    }
    /** Jira and Git services name their fields differently, so each connection may have its own. */
    function connectionFields(m: Mapping) {
        const all = state?.connections ?? [];
        const own = all.flatMap(c => { const fields = m.fields?.find(f => f.connection === c.id); return fields ? [{c,fields}] : []; }), rest = all.filter(c => !own.some(o => o.c === c));
        const remove = (connection: string) => { m.fields = m.fields!.filter(f => f.connection !== connection); if (!m.fields.length) delete m.fields; draw(); };
        return [...own.map(({c,fields}) => h("div",{className:"ig-base"},
            input(fields.solutionField,v => { fields.solutionField = v; },{ariaLabel:c.name + " 솔루션 필드",title:c.name + "의 솔루션을 정하는 필드"}),
            input(fields.cycleField,v => { fields.cycleField = v; },{ariaLabel:c.name + " 기준 브랜치 필드",title:c.name + "의 기준 브랜치를 정하는 필드"}),
            button(c.name + "만의 필드 삭제",() => remove(c.id),"ig-quiet"))),
        ...(own.length || all.length > 1) && rest.length ? [h("div",{className:"ig-row"},h("small",{},"필드 이름이 다른 연결:"),...rest.map(c => button(c.name + " 따로 정하기",() => {
            (m.fields ??= []).push(c.kind === "github" || c.kind === "gitlab" ? {connection:c.id,solutionField:"milestone",cycleField:"labels"} : {connection:c.id,...fieldsOf(m,c.id)});
            draw();
        })))] : []];
    }
    function drawSamples() {
        sampleList.replaceChildren(...samples.map(s => h("div",{className:"ig-base"},
            input(s.solution,v => { s.solution = v; },{placeholder:draft?.solutionField ?? "",ariaLabel:"솔루션 필드 값"}),
            input(s.cycle,v => { s.cycle = v; },{placeholder:draft?.cycleField ?? "",ariaLabel:"주기 필드 값"}),
            button("삭제",() => { samples.splice(samples.indexOf(s),1); drawSamples(); },"ig-quiet"))));
    }
    async function save(source: HTMLButtonElement) {
        const problem = unfinished(draft!);
        if (problem) return host.say(problem,"error");
        const text = JSON.stringify(draft);
        const answer = await host.act(() => host.request<{revision: number}>("integrationMappingSave",{mapping:JSON.parse(text) as Mapping,revision}),source);
        if (!answer || !host.alive()) return;
        saved = text; revision = answer.revision;
        host.say("매핑을 저장했습니다. 대기 중인 이슈를 다시 확인합니다.");
        await host.reload();
    }
    function draw() {
        if (!draft) return;
        const m = draft;
        const saveButton = button("매핑 저장",() => void save(saveButton),"ig-main");
        const sampleButton = button("미리보기",() => void preview(sampleButton,false)), realButton = button("실제 이슈로 확인",() => void preview(realButton,true));
        realButton.disabled = !state?.watches.length;
        realButton.title = realButton.disabled ? "이슈 탭에서 조건을 먼저 저장하세요." : "";
        drawSamples();
        const top = element.parentElement?.scrollTop ?? 0;
        element.replaceChildren(h("p",{},"이슈의 값으로 프로젝트, 저장소, 기준 브랜치를 정합니다. 직접 시작과 자동 시작이 같은 매핑을 씁니다. 하나로 정할 수 없으면 시작하지 않고 기다립니다."),
            h("div",{className:"ig-grid"},field("솔루션을 정하는 필드",input(m.solutionField,v => { m.solutionField = v; }),"Jira 수정 버전은 fixVersions, GitHub와 GitLab은 milestone, labels, repository"),
                field("기준 브랜치를 정하는 필드",input(m.cycleField,v => { m.cycleField = v; }),"Jira 화면에 보이는 필드 이름")),
            ...connectionFields(m),
            h("h3",{},"기본 실행 방법"),choices(m,false),
            h("h3",{},"솔루션"),...m.solutions.map(solutionCard),
            h("div",{className:"ig-row"},button("솔루션 추가",() => { m.solutions.push({id:crypto.randomUUID(),name:"",match:[],project:"",repositories:[]}); draw(); }),saveButton,
                button("되돌리기",() => { draft = JSON.parse(saved) as Mapping; draw(); },"ig-quiet")),
            h("h3",{},"미리보기"),h("p",{},"저장하기 전의 내용으로 확인합니다. 아무것도 시작하지 않습니다."),sampleList,
            h("div",{className:"ig-row"},button("값 추가",() => { samples.push({solution:"",cycle:""}); drawSamples(); }),sampleButton,realButton),result);
        if (element.parentElement) element.parentElement.scrollTop = top;
    }
    return {
        element,dirty,
        update(next) {
            const names = JSON.stringify([host.projects().map(p => [p.id,p.name]),next.connections.map(c => [c.id,c.name])]), watched = !!state?.watches.length !== !!next.watches.length;
            const first = !draft, keep = dirty();
            state = next;
            if (names !== projectNames) connected.clear();
            // Unsaved input stays. Saving it then reports that another page was faster.
            const replaced = !keep && next.revision !== revision;
            if (first || replaced) { saved = JSON.stringify(next.mapping); draft = JSON.parse(saved) as Mapping; revision = next.revision; }
            if (first || replaced || (names !== projectNames || watched) && !keep) { projectNames = names; draw(); }
        },
        sample(solution,cycle) {
            samples.splice(0,samples.length,{solution:solution.join(", "),cycle:cycle.join(", ")});
            draw();
            sampleList.scrollIntoView({block:"center"});
        },
    };
}
