import { forCauses } from "../../environment/domain/index.js";
import { blockedText, type BlockedReason } from "../../account/domain/index.js";

/** What a refused start means for whoever wanted it.
 *  `event`: it waits for something that CCC announces, such as the end of a session.
 *  `again`: it passes by itself, so the same request is tried again.
 *  `user`: only the user can change it. Then the same request works.
 *  `final`: the same request never works. Only another choice helps. */
export type Meaning = "event" | "again" | "user" | "final";
export interface Refusal {
    means: Meaning;
    /** `container` and `environment`: something outside CCC is not ready. `input`: the choice itself does not fit. */
    about: "room" | "account" | "container" | "environment" | "input";
    /** What is missing and what to do. Whoever waits adds what happens afterwards. */
    text: string;
    /** The session may have been opened all the same, by this attempt or, if the owner did not even take this one, by an earlier
     *  attempt under the same ID. The same request finds it. */
    unclear?: true;
    /** Each attempt is expensive, so it is tried less often. */
    slow?: true;
}
const environment = (means: Meaning, text: string): Refusal => ({means,about:"environment",text});
/** Whoever has the details of the refusal says more with `blockedText`. */
const account = (means: Meaning, reason: BlockedReason): Refusal => ({means,about:"account",text:blockedText({reason})});
const container = (text: string): Refusal => ({means:"user",about:"container",text});
const input = (text: string): Refusal => ({means:"final",about:"input",text});
const noAnswer: Refusal = {...environment("again","터미널을 여는 프로그램이 응답하지 않습니다."),unclear:true};

/** Every code with which the start of a session, or the preparation of its folder, can be refused.
 *  `unconfirmed` is missing: it is no refusal, and each feature first looks for what was started. */
const table = {
    limit:{means:"event",about:"room",text:"동시에 열 수 있는 터미널이나 작업이 가득 찼습니다."},
    "history-full":environment("user","세션 기록이 가득 찼습니다. 확인되지 않았거나 보관한 세션 중 필요 없는 세션을 제거하세요."),
    busy:environment("again","다른 작업이 이 저장소를 사용 중입니다."),
    "owner-not-started":environment("again","터미널을 여는 프로그램이 시작되지 않았습니다."),
    "owner-library-missing":environment("user","터미널 라이브러리 node-pty를 불러올 수 없습니다. 터미널 화면에서 세션을 열면 다시 설치하는 방법이 나옵니다."),
    "terminals-exhausted":environment("again","이 컴퓨터에 남은 터미널이 없습니다. 다른 프로그램의 터미널이나 쓰지 않는 세션을 닫으세요."),
    undelivered:environment("again","터미널을 여는 프로그램에 연결할 수 없습니다."),
    "owner-unresponsive":noAnswer,
    closing:noAnswer,
    "owner-incompatible":environment("user","열려 있는 터미널이 이 서버와 연결할 수 없는 다른 버전의 CCC에 속합니다. 그 세션을 끝내세요."),
    "older-server":environment("user","이전 버전의 CCC 서버가 이 프로젝트를 쓰고 있습니다. 그 서버를 끝내세요."),
    "restart-needed":environment("user","새로 설치한 CCC를 쓰려면 설정의 서버에서 서버를 다시 시작하세요."),
    "runtime-missing":environment("user","선택한 AI 도구가 이 컴퓨터에 없습니다. 설치하세요."),
    "account-limit":account("event","limit"),
    "account-login":account("user","login"),
    "account-changed":account("user","changed"),
    "environment-not-ready":container("작업 폴더의 Docker 컨테이너가 준비되지 않았습니다. 실행 환경 화면에서 준비하세요."),
    "replace-needed":container("작업 폴더의 기존 Docker 컨테이너가 현재 CCC 설정과 맞지 않습니다. 실행 환경 화면에서 교체하세요."),
    "engine-missing":container("Docker가 설치되어 있지 않습니다. 설치하고 실행하세요."),
    "engine-unavailable":container("Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행하세요."),
    "engine-unsupported":container("웹에서는 Docker 컨테이너만 쓸 수 있습니다. 지금은 Podman이 선택돼 있습니다. CCC_RUNTIME=docker로 CCC 서버를 다시 시작하세요."),
    ...forCauses(({text,way}) => container(text + " " + way)),
    "git-missing":environment("user","Git을 실행할 수 없습니다. 설치와 작업 폴더를 확인하세요."),
    "filter-local":{...environment("user","이 저장소에만 정의된 Git 필터가 필요합니다. CCC는 저장소 설정의 프로그램을 실행하지 않습니다. 필터를 내 Git 전역 설정에 등록하세요."),slow:true},
    "remote-unreachable":environment("again","원격 저장소에 연결할 수 없습니다. 네트워크를 확인하세요."),
    "login-required":environment("user","원격 저장소의 Git 로그인이 필요합니다. 평소 쓰는 방법으로 로그인하세요."),
    "host-unknown":environment("user","원격 저장소의 SSH 서버를 아직 모릅니다. 터미널에서 한 번 연결해 서버 키를 확인하세요."),
    "folder-untrusted":environment("user","Claude가 이 폴더를 믿어도 되는지 아직 모릅니다. 그 폴더에서 새 스레드로 Claude를 열고 터미널에 나오는 물음에 답하세요."),
    "home-untrusted":input("Claude는 홈 폴더를 믿는다는 답을 기억하지 않습니다. 일할 폴더를 따로 만들어 프로젝트로 연결하세요."),
    "folder-missing":environment("user","연결된 폴더를 찾을 수 없습니다. 저장소 화면에서 새 위치를 연결하세요."),
    "folder-away":environment("again","작업 폴더가 있는 드라이브가 응답하지 않습니다. 드라이브나 네트워크 연결을 확인하세요."),
    "links-broken":environment("user","연결된 폴더의 Git 연결이 경로와 맞지 않습니다. 저장소 화면에서 확인하세요."),
    "source-missing":environment("user","CCC가 관리하는 원본 저장소가 없습니다. 저장소 화면에서 확인하세요."),
    "unknown-repository":input("선택한 저장소가 이 프로젝트에 연결되어 있지 않습니다."),
    "unknown-project":input("선택한 프로젝트가 없습니다."),
    archived:input("선택한 프로젝트를 보관했습니다."),
    unsupported:input("이 방법으로는 시작할 수 없습니다. AI 도구, 실행 위치, 프로필을 확인하세요."),
    "default-missing":input("원격 저장소의 기본 브랜치를 알 수 없습니다. 기준 브랜치를 정하세요."),
    "no-shared":input("저장소의 원래 폴더가 연결되어 있지 않습니다."),
    "base-missing":input("기준 브랜치를 저장소에서 찾을 수 없습니다."),
    "base-ambiguous":input("기준 브랜치가 서로 다른 커밋을 가리킵니다."),
    "branch-exists":input("같은 이름의 브랜치가 이미 있습니다."),
    "branch-in-use":input("이 브랜치의 작업 폴더가 이미 있습니다."),
    "folder-in-way":input("작업 폴더를 만들 위치를 이미 쓰고 있습니다."),
} satisfies Record<string,Refusal>;
export type RefusalCode = keyof typeof table;
/** Undefined for a code that nobody listed. Such an error is a failure and not a refusal. */
export const refusal = (code: unknown): Refusal | undefined => typeof code === "string" && Object.hasOwn(table,code) ? table[code as RefusalCode] : undefined;
/** Pause before a refused start is tried again without an event. */
export const retryPause = ({slow}: Pick<Refusal,"slow">) => slow ? 300000 : 60000;
