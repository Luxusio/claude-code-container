import "./screen.css";

/** What only the screen of a project or session needs, as one part of the page. */
export { watchChanges } from "../git/count";
export { extensionPanels } from "./extensions";
export { mountDock, type Dock } from "./dock";
export { createToolbar, type Toolbar } from "./toolbar";
export { createUsage, type Usage } from "./usage";
