/** Tells an absence that lasts from one that passes, such as a disk that was away for a moment. Each look says whether it is absent now. */
export function lastingAbsence(patienceMs: number) {
    let since: number | undefined;
    return (absent: boolean, now: number) => {
        if (!absent) since = undefined;
        else since ??= now;
        return since !== undefined && now - since >= patienceMs;
    };
}
