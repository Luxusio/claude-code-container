import { select, setOptions, type Option, type Select } from "../../ui";

export interface ProfileChoice {
    name: string;
    /** Nobody is signed in there for the tool that is to run. Only where that is known. */
    login?: boolean;
}
export const profileName = (name: string) => name === "default" ? "default (기본)" : name;
const missing = "사용할 수 없음";
const options = (profiles: ProfileChoice[]): Option[] => profiles.map(({name,login}) => ({value:name,label:profileName(name) + (login ? " · 로그인 필요" : "")}));

/** Chooses a profile. A saved one that was deleted stays visible, because another one in its place would be another login. */
export const profilePicker = (profiles: ProfileChoice[], {value = "default",label,
    onchange,onclose}: {value?: string; label?: string; onchange?(name: string): void; onclose?(): void} = {}) =>
    select(options(profiles),{value,missing,label,onchange,onclose});
/** `open`: names the way back from a picked profile. It is the first entry and has the value "". */
export const setProfiles = (picker: Select, profiles: ProfileChoice[], value = picker.value, open?: string) =>
    setOptions(picker,[...(open === undefined ? [] : [{value:"",label:open}]),...options(profiles)],value,missing);
