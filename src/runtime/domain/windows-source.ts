/** The names that the engines give a folder of a Windows drive: Docker Desktop has two, the machine of Podman has the one of WSL. */
const drive = /^\/(?:run\/desktop\/mnt\/host|host_mnt|mnt)\/([a-z])\/(.+)$/i;
/** `C:/rest` for a mount source as an engine on Windows names it. Ask only on Windows: elsewhere `/mnt/c` can be any folder. */
export function windowsDriveSource(source: string): string | undefined {
    const [,letter,rest] = drive.exec(source) ?? [];
    return letter && `${letter}:/${rest}`;
}
