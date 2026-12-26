import { chromium } from "@playwright/test"; import { chromiumArgs } from "../../../tools/chromium.ts"; import { mkdirSync } from "node:fs";
mkdirSync("art/workbench/icons",{recursive:true}); const b=await chromium.launch({args:chromiumArgs}); const p=await b.newPage({viewport:{width:900,height:600}}); p.on("pageerror",e=>console.log("ERR",e.message));
await p.goto("http://localhost:5392/prototypes/game-ux/art/icons.html"); await p.waitForFunction(()=>window.ready);
for (const [k,y,t] of [["behemoth",.75,.32],["hornet",.75,.35],["ghostrunner",.45,.12],["scout-drone",.7,.3],["turret",.7,.35],["command-center",.7,.42]]) { console.log(k, await p.evaluate(a=>window.shot(...a),[k,y,t])); await p.locator("canvas").screenshot({path:`art/workbench/icons/${k}.png`,omitBackground:true}); }
await b.close();
