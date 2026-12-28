/** For an agent, which tells it to the user: the time on their computer, to the minute, and how far that is from UTC. */
export function localTime(at: number) {
    const off = -new Date(at).getTimezoneOffset(), two = (n: number) => String(Math.floor(n)).padStart(2,"0");
    return new Date(at + off * 60_000).toISOString().slice(0,16) + (off < 0 ? "-" : "+") + two(Math.abs(off) / 60) + ":" + two(Math.abs(off) % 60);
}
