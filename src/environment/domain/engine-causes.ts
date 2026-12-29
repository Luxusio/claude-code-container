import type { EngineProblem } from "./environment.js";

/** Docker is there but cannot be reached, and CCC knows why. For every other reason there is `engine-unavailable`. */
export type EngineCause = Exclude<EngineProblem,"engine-missing" | "engine-unavailable" | "engine-unsupported">;
interface Cause { /** What is wrong. */ text: string; /** What the user does about it. */ way: string; /** The first half of a sentence. */ since: string }
export const engineCauses: Record<EngineCause,Cause> = {
    "engine-forbidden":{text:"이 컴퓨터의 내 계정에 Docker를 쓸 권한이 없습니다.",since:"내 계정에 Docker를 쓸 권한이 없어",
        way:"Linux에서는 터미널에서 sudo usermod -aG docker $USER를 실행하고, Windows에서는 내 계정을 docker-users 그룹에 넣으세요. 그런 다음 컴퓨터에 다시 로그인하고 CCC를 다시 시작하세요. Mac에서는 다른 사용자가 켠 Docker를 끄고 내 계정으로 다시 켜세요. 이 권한이 있으면 컴퓨터의 모든 파일을 바꿀 수 있습니다."},
    "engine-context-missing":{text:"Docker가 쓰도록 정해 둔 연결 설정(context)이 없어졌습니다.",since:"Docker의 연결 설정이 없어져",
        way:"터미널에서 docker context use default를 실행하세요. DOCKER_CONTEXT 환경 변수로 정했다면 그 변수를 지우고 CCC를 다시 시작하세요."},
    "engine-remote":{text:"Docker가 다른 컴퓨터에 연결하도록 설정되어 있는데, 그 컴퓨터의 Docker에 연결하지 못했습니다.",since:"다른 컴퓨터의 Docker에 연결하지 못해",
        way:"그 컴퓨터가 켜져 있고 연결되는지, 터미널에서 ssh로 비밀번호 없이 로그인되는지, 거기서 Docker를 쓸 권한이 있는지 확인하세요. 이 컴퓨터의 Docker를 쓰려면 터미널에서 docker context use default를 실행하세요. DOCKER_HOST나 DOCKER_CONTEXT 환경 변수로 정했다면 그 변수를 지우고 CCC를 다시 시작하세요."},
    "engine-colima":{text:"Docker가 Colima를 쓰도록 설정되어 있는데, Colima가 꺼져 있거나 응답하지 않습니다.",since:"Colima가 꺼져 있거나 응답하지 않아",
        way:"터미널에서 colima start를 실행하세요. 다른 프로필을 쓴다면 그 이름을 뒤에 붙이세요."},
};
export const engineCauseCodes = Object.keys(engineCauses) as EngineCause[];
/** One text for each cause. */
export const forCauses = <T>(make: (cause: Cause) => T) =>
    Object.fromEntries(engineCauseCodes.map(code => [code,make(engineCauses[code])])) as Record<EngineCause,T>;
/** What an agent on this computer can look into. A choice of Podman is one of the server itself, so it is not among them. */
export const isRepairable = (code: string | undefined): code is Exclude<EngineProblem,"engine-unsupported"> =>
    code === "engine-missing" || code === "engine-unavailable" || code !== undefined && Object.hasOwn(engineCauses,code);
