// Slack as far as the page needs it: two channels, two people and one app that writes alerts. It is no proof about the real one.
const { createServer } = require("node:http");
const { join } = require("node:path");
const { turnOn } = require("./plugin-kit.cjs");

const people = [{id:"U0123456",name:"minsu",profile:{display_name:"민수"}},{id:"U0123457",name:"jiyoung",profile:{display_name:"지영"}}];
/** Turns the Slack plugin on, with a service of this computer behind it. `names` can be changed while it runs. */
async function connectSlack(t, api) {
    const names = {C0ALERTS1:"alerts",C0RELEASE:"release"};
    const answers = {
        "auth.test":() => ({url:"https://shop.slack.com/",user_id:"UBOT00001",bot_id:"BBOT00001"}),
        "users.conversations":() => ({channels:Object.entries(names).map(([id,name]) => ({id,name}))}),
        "users.list":() => ({members:people}),
        "conversations.history":() => ({messages:[{ts:"1700000001.000100",app_id:"A0GRAFANA",bot_id:"B0GRAFANA",username:"Grafana",text:"ERROR shop-api"},{ts:"1700000000.000100",user:"U0123456",text:"안녕하세요"}]}),
        "conversations.replies":() => ({messages:[]}),
    };
    const http = createServer((request,response) => {
        request.resume().on("end",() => {
            const answer = answers[request.url.slice("/api/".length)];
            response.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(answer ? {ok:true,...answer()} : {ok:false,error:"unknown_method"}));
        });
    });
    await new Promise(done => http.listen(0,"127.0.0.1",done));
    http.unref();
    const plugin = await turnOn(api,join(__dirname,"../../plugins/slack"));
    await api("pluginSettings",{plugin,values:{url:"http://127.0.0.1:" + http.address().port},secrets:{token:"stand-in"}});
    return {names,close:() => http.close()};
}
module.exports = {connectSlack};
