import {measurementContext,contextReadings,contextReferences,reviewReadings} from './plant-context.js?v=1';
import {drydownPrediction} from './plant-forecast.js?v=1';
import {transientWeightSpikes,grossWeightFault} from './reading-quality.js?v=3';
import {irrigationState} from './irrigation-state.js?v=5';
import {observedHighUse,numberOrNull,referenceReserve} from './watering-model.js?v=7';
import {crossedSetupWeight,previousDrydownLow} from './drydown-evidence.js?v=2';
export function plantState(plant,readings,{now=Date.now(),maintenance=false}={}){
  const context=measurementContext(plant.measurement_context);
  readings=reviewReadings(contextReadings(plant,readings||[]),plant.eventReviews||[]);
  plant=contextReferences(plant);
  const learnedDry=numberOrNull(plant.learned_dry_g),setupDry=numberOrNull(plant.provisional_dry_g),wet=numberOrNull(plant.learned_saturated_g??plant.provisional_saturated_g);
  let dry=learnedDry??setupDry;
  let cycle=irrigationState(readings,{dry,wet,now});
  const latest=cycle.latest;
  const fresh=Boolean(latest&&now-latest.t>=-60000&&now-latest.t<90*60000);
  const sensorFault=Boolean(latest&&grossWeightFault(latest.w,wet));
  let emptyFloor=Math.max(50,dry===null?0:dry*.5);
  const run=latest?.run_id??null;
  const rows=(readings||[]).filter(r=>(r.run_id??null)===run).sort((a,b)=>Date.parse(a.measured_at||a.created_at)-Date.parse(b.measured_at||b.created_at));
  const points=rows.map(r=>({...r,t:Date.parse(r.measured_at||r.created_at),w:numberOrNull(r.weight_g)})).filter(p=>Number.isFinite(p.t)&&p.t<=latest?.t&&p.w!==null);
  let spikes=transientWeightSpikes(points,{dry,wet,emptyFloor});
  const setupRetired=learnedDry===null&&setupDry!==null&&crossedSetupWeight(points,{dry:setupDry,emptyFloor,spikes});
  if(setupRetired){
    dry=null;emptyFloor=50;
    spikes=transientWeightSpikes(points,{dry,wet,emptyFloor});
    cycle=irrigationState(readings,{dry,wet,now});
  }
  const potRows=points.filter(p=>p.w>=emptyFloor&&!spikes.has(p));
  const recent=potRows.slice(-72).map(p=>p.w);
  const observedLow=cycle.refill?previousDrydownLow(points,{dry,wet,emptyFloor,refillAt:cycle.refill.at,spikes}):null;
  if(context?.low_weight_g!=null&&observedLow&&observedLow.weight<dry)dry=observedLow.weight;
  const known=dry!==null&&wet!==null&&wet>dry;
  const available=fresh&&!maintenance&&!sensorFault&&!cycle.potRemoved;
  const {reserve,referenceReached}=referenceReserve(available?latest.w:null,dry,wet);
  const previousLow=available&&(referenceReached||setupRetired)?observedLow:null;
  const abovePreviousLow=previousLow?latest.w-previousLow.weight:null;
  const percent=reserve===null?null:Math.max(0,Math.min(100,reserve/(wet-dry)*100));
  const usage=observedHighUse(rows,{now,dry});
  const prediction=drydownPrediction(cycle.segment,{available,target:context?.low_weight_g!=null?dry:observedLow?.weight??dry});
  const rate=available?(prediction.rate??cycle.twelve.rate??cycle.six.rate):null;
  const state=maintenance?'maintenance':!fresh?'stale':sensorFault?'sensor':cycle.potRemoved?'removed':referenceReached?'reference':percent!==null&&percent<=20?'low':cycle.recent?'refill':'drying';
  return {state,context,analysisRows:readings,prediction,dry,wet,known,referenceReached,setupRetired,observedLow,previousLow,abovePreviousLow,cycle,latest,fresh,maintenance,sensorFault,emptyFloor,potRows,low:recent.length?Math.min(...recent):null,high:recent.length?Math.max(...recent):null,reserve,percent,angle:percent===null?null:225+percent*2.7,usage,days:reserve!==null?(prediction.days??(usage.rate>0?reserve/usage.rate:null)):null,rate};
}

