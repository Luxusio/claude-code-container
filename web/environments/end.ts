import "./end.css";
import { createIntent } from "../app/change";
import { RequestError, type App } from "../app/contract";
import { explain } from "../app/errors";
import { form, h, notice } from "../ui";
import { containerActions, type ContainerState } from "./parts/container";

export interface Container { state: ContainerState; reason?: string; id?: string; empty?: boolean; outdated?: boolean; socket?: boolean; kept?: boolean }
interface Affected { key: string; title?: string; tool?: string; from: "page" | "terminal"; conversation: "kept" | "lost" | "unknown" }
export interface Review { container: Container; sessions: Affected[]; files?: {total: number; moved: boolean; groups: {path: string; count: number}[]} | null }
export interface Consent { container?: string; accepted: string[]; requestId: string }
export type Ending = "stop" | "replace";

const tools: Record<string,string> = {shell:"터미널",claude:"Claude",codex:"Codex",agy:"Antigravity",antigravity:"Antigravity",opencode:"OpenCode",command:"명령"};
const conversations = {kept:"진행 중인 작업은 끊기고 대화 기록은 남습니다",lost:"다시 이어서 열 수 없습니다",unknown:"이어서 열 수 있는지 알 수 없습니다"};
const unsure = (error: unknown) => error instanceof RequestError && ["unsure","defect"].includes(error.kind);

export const named = (place: string, profile = "default") => place + " · 프로필 " + profile;
/** What stopping or replacing ends. Names and paths come from outside and are only ever set as text. */
function reviewed(purpose: Ending, {container,sessions,files}: Review): HTMLElement[] {
    const lines = (items: string[]) => h("ul",{},...items.map(text => h("li",{},text)));
    const ends = sessions.map(s => [s.title ?? tools[s.tool ?? ""] ?? (s.tool ? "플러그인" : "알 수 없는 세션"),s.from === "page" ? "웹" : "터미널",
        conversations[s.conversation]].join(" · "));
    const about = purpose === "stop" ? [h("p",{},"컨테이너 안의 파일은 남습니다. 다시 시작하면 그대로 쓸 수 있습니다.")] : [
        ...(!files ? [notice({kind:"state",text:"사라질 파일을 확인하지 못했습니다. 프로젝트 폴더와 프로필 밖에 둔 파일은 모두 사라집니다."})]
            : files.total ? [h("div",{},h("strong",{},"사라지는 파일 " + files.total + "개"),
                lines(files.groups.map(g => g.path + " · " + g.count + "개")))]
                : files.moved ? [] : [h("p",{},"사라지는 파일이 없습니다.")]),
        ...(files?.moved ? [h("p",{},"Antigravity 대화 기록과 작업 파일은 먼저 이 프로필의 컨테이너가 함께 쓰는 ~/.gemini/ccc-kept로 옮깁니다. "
            + "파일은 남지만 새 컨테이너에서 대화를 이어가거나 그대로 쓸 수는 없습니다. "
            + "세션의 홈 폴더(~)와 ~/.gemini에 있는 로그인과 숨김 파일, 옮기지 못한 파일은 컨테이너와 함께 사라집니다.")] : []),
        ...(container.id && (!files || files.total) ? [h("p",{},"필요한 파일은 먼저 이 컴퓨터의 터미널에서 꺼내세요: ",
            h("code",{},"docker cp " + container.id.slice(0,12) + ":/컨테이너/안의/경로 ."))] : []),
        h("p",{},"프로젝트 폴더, 프로필, mise로 설치한 도구는 남습니다.")];
    return [ends.length ? h("div",{},h("strong",{},"끝나는 세션 " + ends.length + "개"),lines(ends)) : h("p",{},"실행 중인 CCC 세션이 없습니다."),
        ...about,h("p",{class:"ui-quiet"},"CCC가 이 프로젝트에 띄운 테스트 기기도 함께 중지됩니다.")];
}

/** Shows what ends and carries it out. If something changed meanwhile, the user sees that and decides again.
 *  After a lost answer nobody knows whether it happened, so nothing here repeats it: `check` looks. Tells whether the user agreed. */
export function confirmEnd(app: App, {signal,purpose,name,shown,send,look,check}: {signal: AbortSignal; purpose: Ending; name: string; shown: Review;
    send(consent: Consent): Promise<unknown>; look(): Promise<Review | undefined>; check(): Promise<void>}): Promise<boolean> {
    const box = h("div",{class:"env-review"}), ending = createIntent();
    const label = () => (shown.sessions.length ? "세션을 끝내고 " : "") + containerActions[purpose];
    let main: (state: {label: string}) => void = () => undefined;
    const show = () => { box.replaceChildren(...reviewed(purpose,shown)); main({label:label()}); };
    show();
    // What the user is reading stays. The server compares again before it acts.
    return form({signal,title:purpose === "stop" ? "컨테이너를 중지할까요?" : "컨테이너를 교체할까요?",about:"",action:label(),danger:true,
        body:[h("p",{},h("strong",{},name)),box],
        opened(set) { main = set; },
        failed(error) { const about = explain(error); return about && notice(about); },
        async submit() {
            const agreed = {container:shown.container.id,accepted:shown.sessions.map(s => s.key)};
            try { await ending.run(agreed,requestId => send({...agreed,requestId})); }
            catch (error) {
                if (unsure(error)) return app.failed(error,{check});
                const now = !signal.aborted && error instanceof RequestError && error.code === "changed" ? await look() : undefined;
                // Without a container (or a running one, for stop) there is nothing to decide again, and the server says so once more.
                if (now?.container.id && (purpose !== "stop" || now.container.state === "running")) { shown = now; show(); }
                throw error;
            }
        }});
}
