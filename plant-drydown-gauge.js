import {numberOrNull,reservePercentLabel} from './watering-model.js?v=7';

export function plantDrydownGauge(view,confirmedSaturation){
  const savedLow=numberOrNull(view.context?.low_weight_g),measuredLow=numberOrNull(view.observedLow?.weight);
  const observedLow=savedLow===null?measuredLow:measuredLow===null?savedLow:Math.min(savedLow,measuredLow);
  const confirmedFull=numberOrNull(view.context?view.wet:confirmedSaturation);
  const observedSpan=observedLow!==null&&confirmedFull!==null&&confirmedFull>observedLow?confirmedFull-observedLow:null;
  // Keep the plotted endpoints and the displayed endpoints from the same range.
  // An initial setup range is provisional; an observed low is a comparison
  // point, not evidence that all plant-available water has been exhausted.
  const setupRange=observedSpan===null&&view.percent!==null&&view.known;
  const low=setupRange?view.dry:observedLow;
  const full=setupRange?view.wet:confirmedFull;
  const title='Dry-down'+(observedSpan!==null||setupRange?' range':'');
  const lowLabel=setupRange?'Setup reference':'Observed low';
  const fullLabel=confirmedFull!==null?'Saturated weight':'Setup full weight';
  const base={low,full,title,lowLabel,fullLabel};
  const available=view.fresh&&!view.maintenance&&!view.sensorFault&&!view.cycle.potRemoved;
  const position=available&&observedSpan!==null?Math.max(0,Math.min(1,(view.latest.w-observedLow)/observedSpan)):null;
  const rate=view.rate;
  const falling=rate>0;
  const late=position!==null&&position<=.12&&falling;
  const slowed=late&&view.usage.rate>0&&rate<=view.usage.rate*.5;
  const tail=view.cycle.segment.filter(p=>p.t>=view.latest?.t-6*3600000);
  const newLow=late&&tail.length>=3&&tail.slice(-3).every(p=>p.w<=low-1)&&
    tail.slice(1).every((p,i)=>Math.abs(p.w-tail[i].w)<=5);
  if(view.sensorFault&&view.fresh&&!view.maintenance)return {...base,label:'Check tile',caption:'reading outside range',angle:null,late:false,slowed:false,newLow:false};
  if(view.cycle.potRemoved)return {...base,label:'Pot off',caption:'reading paused',angle:null,late:false,slowed:false,newLow:false};
  if(!available)return {...base,label:view.maintenance?'Paused':'Offline',caption:'reading paused',angle:null,late:false,slowed:false,newLow:false};
  if(setupRange)return {...base,label:reservePercentLabel(view.percent),caption:'setup range',angle:view.angle,late,slowed,newLow};
  if(position===null){
    const weight=numberOrNull(view.latest?.w);
    if(view.prediction?.rate!==null&&view.prediction?.rate!==undefined){
      const peak=view.prediction.peakRate,pace=view.prediction.rate;
      return {...base,mode:'pace',title:'Dry-down pace',lowLabel:'Slower loss',fullLabel:'Recent faster loss',lowText:'0 g/day',fullText:peak.toFixed(1)+' g/day',label:pace.toFixed(1)+' g/day',caption:'measured weight loss',angle:peak>.1?225+270*Math.min(1,pace/peak):null,late:false,slowed:false,newLow:false};
    }
    return {...base,title:rate!==null?'Dry-down pace':base.title,label:rate!==null?rate.toFixed(1)+' g/day':weight===null?'Waiting':Math.round(weight)+' g',caption:rate!==null?'measured weight loss':view.cycle.recent?'recently watered':'current weight',angle:null,late:false,slowed:false,newLow:false};
  }
  const label=!late&&view.context?.low_weight_g!=null?reservePercentLabel(position*100):falling?'Drying down':view.cycle.recent?'Refilled':view.referenceReached?'Check':'Tracking';
  return {...base,label,caption:late?(newLow?'new observed low':'near observed low'):'observed range',
    angle:position===null?null:225+270*position,late,slowed,newLow};
}

