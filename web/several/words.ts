import { register } from "../app/errors";

register("several",{
    "not-found":"이 물음은 이미 지워졌습니다. 메인 대화에서 다시 물으세요.",
    busy:"아직 앞 물음에 답하는 중입니다. 모두 답한 뒤에 물으세요.",
    "no-answer":"이 AI가 답하지 못했습니다. 로그인이 풀렸거나 사용량을 다 썼을 수 있습니다. 다시 묻거나 터미널에서 여세요.",
    "run-lost":"CCC가 답을 받기 전에 프로그램이 끊겼습니다. 다시 물으세요.",
    "folder-untrusted":"Claude가 이 폴더를 믿어도 되는지 아직 모릅니다. 터미널에서 열어 Claude의 물음에 답한 뒤 다시 물으세요.",
    unsupported:{text:"이 실행 환경에서는 여러 AI에게 함께 물을 수 없습니다. 실행 환경을 이 컴퓨터나 Docker로 바꾸세요.",next:{label:"실행 환경 열기",panel:"environments"}},
});
