/** Why a remote was not reached, as far as Git's words tell it: what the user does next is another thing for each of them.
 *  Git repeats the address, which can contain any word and number, and a folder of this computer can refuse access as well. */
export function connectionProblem(words: string): "login-required" | "host-unknown" | undefined {
    if (/authentication failed for|could not read (username|password) for|terminal prompts disabled|the requested url returned error: 40[13]\b|permission denied \([a-z,-]+\)|^remote: .*access denied/im.test(words)) return "login-required";
    return /host key verification failed/i.test(words) ? "host-unknown" : undefined;
}

/** What a network between here and the remote needs, such as that of a company. Undefined: Git does not say it. */
export function passageProblem(words: string): string | undefined {
    // Git repeats the address before the reason.
    const why = /unable to access '[^\n]*': ([^\n]+)/i.exec(words)?.[1] ?? "", answer = /(?:CONNECT tunnel failed, response|Received HTTP code) (\d+)|returned error: (407)/i.exec(why), status = answer?.[1] ?? answer?.[2];
    if (status === "407") return "프록시가 로그인을 요구합니다. HTTPS_PROXY나 Git의 http.proxy에 http://사용자:비밀번호@프록시주소:포트 형식으로 넣고, HTTPS_PROXY를 바꿨다면 CCC를 다시 시작하세요.";
    if (status && status >= "500") return "프록시가 이 원격에 연결하지 못했습니다. 원격의 주소를 확인하고, 맞다면 잠시 뒤 다시 시도하세요.";
    if (status) return "프록시가 이 원격으로 가는 연결을 막았습니다. 네트워크 관리자에게 원격의 주소를 열어 달라고 요청하세요.";
    if (/could not resolve proxy/i.test(why)) return "프록시에 연결하지 못했습니다. 네트워크 연결과, HTTPS_PROXY나 Git의 http.proxy에 있는 프록시 주소를 확인하세요. HTTPS_PROXY를 바꿨다면 CCC를 다시 시작하세요.";
    if (/ssl certificate problem|certificate verif|error setting certificate|schannel: .*(?:certificate|CERT_)/i.test(why))
        return "원격의 인증서를 확인할 수 없습니다. 회사 인증서가 필요하면 터미널에서 git config --global http.sslCAInfo 뒤에 인증서 파일의 경로를 붙여 실행하고 다시 시도하세요.";
    return undefined;
}
