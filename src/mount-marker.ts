/** A file of CCC that shows whether two paths lead to the same folder. It lies in a folder of the user for a moment, while its container is checked. */
const prefix = ".ccc-mount-identity-";
export const mountMarker = (id: string) => prefix + id;
export const isMountMarker = (path: string) => new RegExp("(?:^|/)" + prefix.replaceAll(".","\\.") + "[a-f0-9]{32}$").test(path);
