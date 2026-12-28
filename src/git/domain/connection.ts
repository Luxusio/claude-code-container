/** Why a remote was not reached, as far as Git's words tell it: what the user does next is another thing for each of them.
 *  Git repeats the address, which can contain any word and number, and a folder of this computer can refuse access as well. */
export function connectionProblem(words: string): "login-required" | "host-unknown" | undefined {
    if (/authentication failed for|could not read (username|password) for|terminal prompts disabled|the requested url returned error: 40[13]\b|permission denied \([a-z,-]+\)|^remote: .*access denied/im.test(words)) return "login-required";
    return /host key verification failed/i.test(words) ? "host-unknown" : undefined;
}
