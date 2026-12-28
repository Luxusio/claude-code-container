/** What CCC says about a job that left no answer of its own. An agent reads it in its result. */
export const jobWords = {
    none:"No confirmed final provider output. Check the CLI login and project setup.",
    uncertain:"CCC cannot tell whether this job was started. Check for changes before you run it again.",
    unended:"CCC could not confirm that this job ended. Check its session.",
    lost:"CCC lost track of this job. Check its changes before running it again.",
    unread:"This job ended without an error, but CCC could not read its answer. Check its changes before running it again.",
};
const forUser = new Map<string,string>([
    [jobWords.none,"답을 남기지 않고 끝났습니다. 취소한 일이 아니면 그 도구의 로그인과 프로젝트 설정을 확인하세요."],
    [jobWords.uncertain,"작업이 시작됐는지 알 수 없습니다. 다시 맡기기 전에 바뀐 파일이 있는지 확인하세요."],
    [jobWords.unended,"작업이 끝났는지 확인하지 못했습니다. 세션을 열어 확인하세요."],
    [jobWords.lost,"작업이 어떻게 됐는지 알 수 없습니다. 다시 맡기기 전에 바뀐 파일을 확인하세요."],
    [jobWords.unread,"작업은 오류 없이 끝났지만 답을 읽지 못했습니다. 다시 맡기기 전에 바뀐 파일을 확인하세요."],
]);
/** The same for the user. An answer of the agent stays as it is. */
export const resultForUser = (result: string) => forUser.get(result) ?? result;
