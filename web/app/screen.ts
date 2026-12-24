import "./screen.css";

/** What only the screen of a project or session needs, as one part of the page. */
export { watchChanges } from "../git/count";
export { pluginPanels } from "./plugins";
export { mountDock, type Dock } from "./dock";
export { followMarked } from "./follow";
export { createToolbar, type Toolbar } from "./toolbar";
export { projectMenu, sessionMenu } from "../sessions/menu";
export { createUsage, type Usage } from "./usage";
export { createTalkToggle } from "../talk/choice";
export { createTaskPlace } from "../tasks/place";
