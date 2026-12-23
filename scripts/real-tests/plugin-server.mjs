// `ccc agent serve` with the plugins of a file, because nothing installs plugins yet. Only for plugin-page.mjs.
import { readFileSync, readdirSync, watchFile } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePlugin } from "../../dist/plugin/domain/index.js";
import { createPluginFeature, pluginFeature } from "../../dist/plugin/presentation/feature.js";
import { features } from "../../dist/server/composition/features.js";
import { serveUser } from "../../dist/server/composition/user-server.js";

const list = process.env.CCC_TEST_PLUGINS;
const read = root => parsePlugin(readdirSync(root,{recursive:true,withFileTypes:true}).filter(e => e.isFile()).map(e => {
    const path = join(e.parentPath,e.name);
    return {path:path.slice(root.length + 1).split(sep).join("/"),bytes:readFileSync(path)};
}));
const load = () => JSON.parse(readFileSync(list,"utf8")).map(({root,revision}) => ({plugin:read(root),root,revision}));
let enabled = load();
features[features.indexOf(createPluginFeature)] = context => {
    watchFile(list,{interval:100},() => { enabled = load(); context.events.publish({type:"extension.changed"}); });
    return pluginFeature({enabled:() => enabled})(context);
};
await serveUser(fileURLToPath(new URL("../../dist/index.js",import.meta.url)),process.cwd());
