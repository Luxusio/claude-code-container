import { engineCauses } from "./engine-causes.js";
import type { EngineProblem } from "./environment.js";

/** The first message of an agent that gets Docker to work on this computer. The user sees its session and allows each of its commands there. */
export const repairText = (problem: Exclude<EngineProblem,"engine-unsupported">) => `이 컴퓨터에서 Docker를 쓸 수 있게 해 주세요. CCC라는 프로그램이 프로젝트별 컨테이너를 만들 때 씁니다.
CCC가 확인한 상태: ${problem === "engine-missing" ? "docker 명령을 찾지 못했습니다." : problem === "engine-unavailable" ? "docker 명령은 있지만 Docker가 응답하지 않습니다." : engineCauses[problem].text}

- 먼저 아무것도 바꾸지 말고 원인을 찾으세요. 이미 설치되어 있는데 꺼져 있거나 PATH에 없을 수도 있습니다.
- 새로 설치해야 하면 이 컴퓨터에 맞는 방법을 두세 가지만 쉬운 말로 알려 주고, 추천을 하나 하고, 내가 고른 뒤에 설치하세요. Docker Desktop은 규모가 큰 회사에서 쓰려면 유료 구독이 필요하다는 점도 알려 주세요.
- 공식 배포처나 이미 있는 패키지 관리자만 쓰세요. 비밀번호 입력과 약관 동의는 내가 직접 합니다. 비밀번호를 대화에 적어 달라고 하지 마세요.
- 이미 있는 컨테이너, 이미지, 볼륨과 Docker 설정은 지우거나 초기화하지 마세요. 그래야만 고칠 수 있으면 무엇이 사라지는지 말하고 먼저 물어보세요.
- 이 프로젝트의 파일은 고치지 마세요.
- 새 터미널에서 "docker info"가 성공하면 끝입니다. 끝나면 CCC에서 "다시 시도"나 "다시 확인"을 누르라고 알려 주세요.`;
