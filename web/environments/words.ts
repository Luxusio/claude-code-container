import { forCauses } from "../../src/environment/domain/engine-causes.js";
import { kindOf } from "../../src/failure/domain/index.js";
import { RequestError } from "../app/contract";
import { explain, register } from "../app/errors";

import { phases } from "./parts/container";
export { phases };
/** Also for the dialog for a new session, and for codes that a finished operation left. */
export const problems: Record<string,string> = register("environment",{
    "engine-missing":"Docker가 설치되어 있지 않습니다. Docker를 설치하고 실행한 뒤 다시 확인하세요.",
    "engine-unavailable":"Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행한 뒤 다시 확인하세요.",
    ...forCauses(({text,way}) => text + " " + way),
    "engine-unsupported":"웹에서는 Docker 컨테이너만 쓸 수 있습니다. 지금은 Podman이 선택돼 있습니다. Docker가 없으면 먼저 설치하고, CCC_RUNTIME=docker로 CCC 서버를 다시 시작하세요.",
    "replace-needed":"기존 컨테이너가 현재 CCC 설정과 맞지 않아 시작하지 않았습니다. 그대로 두었습니다. 계속하려면 교체하세요.",
    "container-restart":"컨테이너에 연결된 폴더가 이 컴퓨터에서 다른 폴더로 바뀌었습니다. 컨테이너를 중지한 뒤 다시 시작하세요. 컨테이너 안의 파일은 남습니다.",
    container:"컨테이너를 쓸 수 없어 작업을 멈췄습니다. 기존 컨테이너의 파일은 지우지 않았습니다. 이유를 확인해 고친 뒤 다시 시도하세요.",
    "container-unverified":"이 프로젝트의 컨테이너인지 확인하지 못해 그대로 두었습니다. Docker가 응답하는지 확인한 뒤 다시 시도하세요.",
    changed:"확인하는 사이에 컨테이너나 세션이 바뀌었습니다. 영향받는 항목을 다시 확인하세요.",
    busy:"이 컨테이너의 다른 작업이 진행 중입니다. 끝난 뒤 다시 시도하세요.",
    "not-recreated":"기존 컨테이너는 제거했지만 새 컨테이너를 준비하지 못했습니다. 다시 준비하세요.",
    interrupted:"작업이 끝났는지 알 수 없습니다. 아래 현재 상태를 확인하세요.",
    unconfirmed:"작업이 끝났는지 알 수 없습니다. 아래 현재 상태를 확인하세요.",
    "prepare-failed":"컨테이너를 준비하지 못했습니다. 다시 준비하고, 계속되면 Docker가 응답하는지 확인하세요.",
    "folder-deep":"폴더가 드라이브에서 16단계보다 깊이 있어 Docker 컨테이너가 읽지 못합니다. 더 짧은 경로로 옮기거나, 컨테이너 대신 이 컴퓨터에서 작업하세요.",
    "folder-too-wide":"홈 폴더나 CCC 설정이 들어 있는 폴더는 프로젝트로 쓸 수 없습니다. 컨테이너가 로그인 정보까지 바꿀 수 있기 때문입니다. 프로젝트용 폴더를 만들거나 골라서 연결하세요.",
    "no-agent":"맡길 AI가 이 컴퓨터에 없습니다. Claude나 Codex를 먼저 설치하세요.",
    "unknown-profile":"이 프로필이 없습니다. 다른 프로필을 고르세요.",
});
export const engines = problems;
/** Codes that only say which work failed. The reason stands in the message of the operation, and the user needs it to go on. */
const open = new Set(["prepare-failed","not-recreated","container","replace-needed"]);
export const whyFailed = ({code = "prepare-failed",phase,message}: {code?: string; phase: string; message?: string}) =>
    open.has(code) && message ? "멈춘 단계: " + (phases[phase] ?? phase).split(".")[0] + ". 이유: " + message : undefined;
/** A failure that was not thrown here but is part of an answer. */
export const explainCode = (code: string) => explain(new RequestError(code,"",undefined,{kind:kindOf(code) ?? "outside",action:"environmentState"}))!;
