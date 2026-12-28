import type { Option } from "../ui";

type Projects = {id: string; name: string}[];
const every = "모든 프로젝트", gone = "보관했거나 없는 프로젝트";
/** Where an automation works. One whose project is not listed is not one for all of them. */
export const placeName = (projects: Projects, id: string | undefined) => !id ? every : projects.find(p => p.id === id)?.name ?? gone;
export const placeOptions = (projects: Projects, id: string | undefined): Option[] => [{value:"",label:every},
    ...(id && !projects.some(p => p.id === id) ? [{value:id,label:gone}] : []),...projects.map(p => ({value:p.id,label:p.name}))];
