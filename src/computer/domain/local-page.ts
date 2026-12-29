/** The place of a web page that only the computer itself reaches. */
export function localPage(address: string) {
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (!url || !/^https?:$/.test(url.protocol) || !/^(localhost|.*\.localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0)$/.test(url.hostname)) return undefined;
    const port = url.port === "" ? url.protocol === "https:" ? 443 : 80 : Number(url.port);
    return port ? {port,/** The same page at another place. */ at(host: string, port: number) {
        const here = new URL(url);
        here.hostname = host;
        here.port = String(port);
        return here.href;
    }} : undefined;
}
/** The name under which this computer opens the programs of another one. A browser keeps cookies, storage and workers for each name, so a program there
 *  gets nothing of the programs here, whatever port it has. Every such name leads to the computer of the browser itself. */
export const nameOfPrograms = (computer: string) => "ccc-" + computer.slice(0,16) + ".localhost";
/** The name of its CCC here. Another one, because its programs are not its CCC either. */
export const nameOfPage = (computer: string) => "ccc-page-" + computer.slice(0,16) + ".localhost";
