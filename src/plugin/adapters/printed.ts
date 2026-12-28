const limit = 8000;
/** The last lines that a program of a plugin printed, without the secrets of the user. */
export function printed(secrets: () => readonly string[]) {
    // Also earlier values: the code may still print a secret that was replaced meanwhile.
    const known = new Set<string>();
    const remember = () => { for (const secret of secrets()) if (secret.length >= 4) known.add(secret); };
    remember();
    const mask = (text: string) => [...known].sort((a,b) => b.length - a.length).reduce((result,secret) => result.replaceAll(secret,"***"),text);
    let output = "";
    return {
        remember,mask,
        add(text: string) { output = mask(output + text).slice(-limit); },
        text:() => mask(output),
    };
}
