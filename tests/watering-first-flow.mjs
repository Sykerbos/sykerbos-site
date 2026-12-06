import vm from 'node:vm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import * as model from '../watering-model.js';
const elements=new Map(),timers=new Map(),intervals=[],requests=[];
let now=0,timerId=0;
function el(id){if(!elements.has(id))elements.set(id,{value:'',textContent:'',hidden:false,disabled:false,className:'',classList:{toggle(){}},setAttribute(){},removeAttribute(){},handlers:{},addEventListener(k,f){this.handlers[k]=f;}});return elements.get(id);}
const context=vm.createContext({...model,URL,URLSearchParams,AbortController,TypeError,SyntaxError,Error,Number,Math,Date:class extends Date{static now(){return now;}},performance:{now:()=>now},location:{search:''},localStorage:{getItem:()=>null,setItem(){}},window:{addEventListener(){}},document:{querySelector:el,querySelectorAll:()=>[]},setInterval:f=>intervals.push(f),setTimeout:(f,delay)=>{const id=++timerId;timers.set(id,{f,delay});return id;},clearTimeout:id=>timers.delete(id),fetch:(url,options)=>new Promise(resolve=>requests.push({url,options,resolve})),console});
let src=fs.readFileSync(new URL('../watering.js',import.meta.url),'utf8');
src=src.replace(/^import[^\n]+\n/,'').replace(/init\(\)\.catch\([\s\S]*$/,'');
vm.runInContext(src,context);

const run=s=>vm.runInContext(s,context);
run("setContext({nickname:'Pot A',code:'Mini01',mass:534,low:525,high:null,dailyLoss:7.3});receive(534);");
assert.equal(el('#start-watering').disabled,false);assert.equal(el('#watering-target-controls').hidden,true);assert.equal(el('#first-watering').hidden,false);
el('#start-watering').handlers.click();assert.equal(run('running'),true);assert.equal(el('#save-full-controls').hidden,true);
now+=500;run('receive(600)');assert.equal(el('#added-weight').textContent,'66.0 g');assert.equal(el('#remaining-metric').hidden,true);
el('#end-watering').handlers.click();assert.equal(run('running'),false);assert.equal(el('#save-full-weight').disabled,true);
for(let i=0;i<8;i++){now+=500;run('receive(640)');}
assert.equal(run('stableFullWeight()'),640);assert.equal(el('#save-full-weight').disabled,true);
el('#drained-confirm').checked=true;el('#drained-confirm').handlers.change();assert.equal(el('#save-full-weight').disabled,false);
run("connectionStore={plantId:'pot-a',userId:'owner',deviceId:'mini01',client:{from(table){return {update(payload){saveWrites.push({table,payload,filters:[]});return this;},eq(k,v){saveWrites.at(-1).filters.push([k,v]);return this;},select(){return this;},maybeSingle:async()=>({data:{id:'pot-a'}})}}}};");
context.saveWrites=[];
await el('#save-full-weight').handlers.click();assert.equal(context.saveWrites.length,1);assert.deepEqual(JSON.parse(JSON.stringify(context.saveWrites[0])),{table:'plants',payload:{learned_saturated_g:640,provisional_saturated_g:640},filters:[['id','pot-a'],['user_id','owner'],['device_id','mini01']]});
assert.equal(run('wet'),640);assert.equal(el('#first-watering').hidden,true);assert.equal(el('#start-watering').disabled,true);
// Stale and moving weights cannot be saved, even if a click is invoked directly.
run("setContext({nickname:'Unknown',code:'Mini01',mass:534,low:525,high:null});");el('#drained-confirm').checked=true;
for(let i=0;i<8;i++){now+=500;run('receive(640)');}
now+=4000;assert.equal(run('stableFullWeight()'),null);await el('#save-full-weight').handlers.click();assert.equal(context.saveWrites.length,1);
for(let i=0;i<8;i++){now+=500;run('receive('+(600+i*10)+')');}assert.equal(run('stableFullWeight()'),null);
// Already poured without Start: an oversized old target must not trap the user.
run("setContext({nickname:'Pot A',code:'Mini01',mass:620.3,low:525,high:640});receive(620.3);");
el('#back-plant').href='plant.html?plant=pot-a';
el('#target-amount').value='113.4';run('updatePlan()');
assert.equal(el('#start-watering').disabled,true);
assert.equal(el('#end-watering').hidden,false);
assert.equal(el('#end-watering').disabled,false);
el('#end-watering').handlers.click();
assert.equal(run('finished'),true);assert.equal(run('running'),false);
assert.equal(el('#done-watering').href,'plant.html?plant=pot-a');
assert.equal(el('#done-watering').hidden,false);
assert.equal(el('#watering-target-controls').hidden,true);assert.equal(el('#watering-result').hidden,false);assert.equal(el('#watering-heading').textContent,'Watering finished.');
assert.match(el('#pour-message').textContent,/Let excess water drain/);
assert.equal(el('#added-weight').textContent,'—');
run('receive(620.1)');assert.match(el('#pour-message').textContent,/Let excess water drain/);
now+=4000;intervals.forEach(f=>f());
assert.match(el('#pour-message').textContent,/Let excess water drain/);
assert.equal(context.saveWrites.length,1);
// A started session can also finish after losing its live feed.
run("setContext({nickname:'Pot A',code:'Mini01',mass:540,low:525,high:640});receive(540);");
el('#target-amount').value='50';el('#start-watering').handlers.click();
run('receive(560);disconnect()');
assert.equal(el('#end-watering').disabled,false);
el('#end-watering').handlers.click();
assert.equal(run('running'),false);assert.equal(el('#added-weight').textContent,'20.0 g');
assert.equal(el('#start-watering').hidden,true);assert.equal(el('#done-watering').hidden,false);
context.snapshots=[];
context.captureSnapshot=(...args)=>context.snapshots.push(args);
run("setContext({nickname:'Pot A',code:'Mini01',mass:620,low:525,high:640});persistLiveWeight=captureSnapshot;handoffContext={userId:'owner',plantId:'pot-a',deviceId:'mini01',deviceCode:'Mini01',runId:'run-a'};receive(620);");
el('#end-watering').handlers.click();
assert.equal(context.snapshots.length,1);assert.equal(context.snapshots[0][1].weight,620);
now+=500;run('receive(619.7)');assert.equal(context.snapshots.length,2);assert.equal(context.snapshots[1][1].weight,619.7);
now+=500;run('receive(0)');assert.equal(context.snapshots.length,2);
run("setContext({nickname:'Pot A',code:'Mini01',mass:620,low:525,high:640});receive(620);");now+=4000;
el('#end-watering').handlers.click();assert.equal(context.snapshots.length,2);
// A removed pot or gross live fault cannot become a watering target, gain or
// dashboard handoff. Finishing remains available, including after recovery.
run("setContext({nickname:'Pot B',code:'Mini02',mass:490.1,high:629});receive(490.1);");
el('#target-amount').value='100';el('#start-watering').handlers.click();
assert.equal(run('running'),true);
run('receive(5891.5)');
assert.equal(el('#scale-warning').hidden,false);assert.match(el('#pour-message').textContent,/Stop pouring/);
assert.equal(el('#projected-days').textContent,'—');assert.equal(el('#added-weight').textContent,'—');
assert.equal(el('#end-watering').disabled,false);
run('receive(610)');assert.match(el('#pour-message').textContent,/Finish this session/);
el('#end-watering').handlers.click();assert.equal(run('finishedGain'),null);
run("setContext({nickname:'Pot B',code:'Mini02',mass:490.1,high:629});receive(0);");
el('#target-amount').value='100';el('#start-watering').handlers.click();
assert.equal(run('running'),false);assert.equal(el('#start-watering').disabled,true);
console.log('Passed: watering completion, gross fault interruption, empty-tile start rejection, and conservative finish recovery.');
