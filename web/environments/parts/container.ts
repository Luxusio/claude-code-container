import "./container.css";
import { dot, h, type Tone } from "../../ui";

export type ContainerState = "none" | "stopped" | "running" | "unavailable" | "unverified";
export type ContainerAction = "prepare" | "stop" | "replace";
export interface ContainerWork { action: ContainerAction; phase: string; /** When it began. */ at: number }

export const containerStates: Record<ContainerState,[text: string, tone: Tone]> = {none:["컨테이너 없음","off"],stopped:["중지됨","off"],running:["실행 중","good"],
    unavailable:["Docker 사용 불가","wait"],unverified:["확인 불가","wait"]};
export const containerActions: Record<ContainerAction,string> = {prepare:"준비",stop:"중지",replace:"교체"};
export const phases: Record<string,string> = {waiting:"시작하는 중",checking:"컨테이너 확인 중",image:"이미지 준비 중. 처음에는 몇 분 걸릴 수 있습니다",
    starting:"컨테이너 시작 중",setup:"컨테이너 설정 중",stopping:"중지하는 중",removing:"기존 컨테이너 제거 중"};

/** The line that tells how a container is. It is one element for its whole life, because screen readers announce only changes
 *  of an element they know. `text` can take the focus when the button that was pressed is gone. */
export function containerStatus() {
    const mark = dot("off"), text = h("span",{tabIndex:-1,data:{key:"status"},attrs:{role:"status"}}), elapsed = h("span",{class:"ui-quiet"});
    const say = (item: HTMLElement, value: string) => { if (item.textContent !== value) item.textContent = value; };
    function draw(words: string, tone: Tone, seconds?: number) {
        mark.className = "ui-dot " + tone;
        say(text,words);
        // Outside of the status, or every second would be read aloud.
        say(elapsed,seconds === undefined ? "" : seconds + "초");
    }
    return {root:h("div",{class:"container-status"},mark,text,elapsed),text,
        /** A text instead of a state is for a container that nobody knows yet. */
        show(state: ContainerState | {text: string}, work?: ContainerWork, now = 0) {
            const seconds = work && Math.max(0,Math.round((now - work.at) / 1000));
            if (work) draw(containerActions[work.action] + " 중 · " + (phases[work.phase] ?? work.phase),"wait",seconds);
            else if (typeof state === "string") draw(...containerStates[state]);
            else draw(state.text,"off");
        }};
}
