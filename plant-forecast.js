const HOUR=3600000,DAY=24*HOUR;
const median=values=>{const a=[...values].sort((x,y)=>x-y),n=a.length;return n?n%2?a[n>>1]:(a[n/2-1]+a[n/2])/2:null;};
// Fit recent, uninterrupted measurements with half-hour medians and a
// Theil–Sen slope. No species constant or unvalidated climate multiplier.
function fit(points){
  const groups=new Map();
  for(const p of points){const k=Math.floor(p.t/(HOUR/2));if(!groups.has(k))groups.set(k,[]);groups.get(k).push(p);}
  const bins=[...groups.values()].map(a=>({t:median(a.map(p=>p.t)),w:median(a.map(p=>p.w))}));
  if(bins.length<8||points.at(-1).t-points[0].t<4*HOUR)return null;
  const slopes=[];
  for(let i=0;i<bins.length;i++)for(let j=i+1;j<bins.length;j++)if(bins[j].t-bins[i].t>=HOUR)slopes.push((bins[j].w-bins[i].w)/(bins[j].t-bins[i].t)*DAY);
  const slope=median(slopes);if(slope===null||slope>0)return null;
  const anchor=bins.at(-1),residual=median(bins.map(p=>Math.abs(p.w-(anchor.w+slope*(p.t-anchor.t)/DAY))));
  const spread=median(slopes.map(s=>Math.abs(s-slope)));
  return {rate:-slope,residual,spread,hours:(points.at(-1).t-points[0].t)/HOUR,bins:bins.length};
}
function candidate(points){
  const all=fit(points);if(!all)return null;
  const end=points.at(-1).t,recent=fit(points.filter(p=>p.t>=end-6*HOUR))??all;
  let decay=0;
  if(all.hours>=16){
    const first=fit(points.filter(p=>p.t<=points[0].t+6*HOUR));
    const centreGap=(all.hours-6)/24;
    if(first?.rate>recent.rate*1.2&&recent.rate>.1)decay=Math.max(0,Math.min(1.2,Math.log(first.rate/recent.rate)/centreGap));
  }
  return {...all,rate:recent.rate,residual:Math.max(recent.residual,all.residual),decay};
}
const lossAt=(rate,decay,days)=>decay>0?rate/decay*(1-Math.exp(-decay*days)):rate*days;
const daysTo=(grams,rate,decay)=>rate<=.1||grams<0?null:decay>0?grams*decay>=rate?null:-Math.log(1-grams*decay/rate)/decay:grams/rate;
export function drydownPrediction(segment,{available=true,target=null}={}){
  const empty={rate:null,points:[],hours:0,mae:null,checks:0,confidence:'waiting',days:null,dayRange:null};
  if(!available||!segment?.length)return empty;
  const end=segment.at(-1);
  let clean=segment.filter(p=>p.t>=end.t-DAY&&Number.isFinite(p.w));
  const split=clean.findLastIndex((p,i)=>i&&(p.t-clean[i-1].t>90*60000||Math.abs(p.w-clean[i-1].w)>5||p.excluded));
  if(split>0)clean=clean.slice(split+(clean[split].excluded?1:0));
  const fitted=candidate(clean);if(!fitted)return empty;
  let peakRate=fitted.rate;
  for(let i=8;i<clean.length;i+=3){const window=clean.slice(0,i+1).filter(p=>p.t>=clean[i].t-6*HOUR),local=fit(window);if(local)peakRate=Math.max(peakRate,local.rate);}
  const checks=[];
  for(let i=8;i<clean.length;i+=6){
    const before=clean.slice(0,i+1),base=before.at(-1),future=clean.find(p=>p.t>=base.t+3*HOUR),trained=candidate(before);
    if(trained&&future&&future.t-base.t<=3.5*HOUR){
      const days=(future.t-base.t)/DAY,actual=base.w-future.w;
      checks.push({linear:Math.abs(actual-trained.rate*days),damped:trained.decay>0?Math.abs(actual-lossAt(trained.rate*Math.exp(-trained.decay*3/24),trained.decay,days)):null});
    }
  }
  // Learn a slowing curve only when past-only checks beat the recent linear
  // baseline. No declining-rate assumption is imposed on a newly moved pot.
  const comparable=checks.filter(p=>p.damped!==null);
  const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
  const useDecay=fitted.decay>0&&comparable.length>=3&&mean(comparable.map(p=>p.damped))<mean(comparable.map(p=>p.linear))*.95;
  const decay=useDecay?fitted.decay:0,rate=fitted.rate*(useDecay?Math.exp(-decay*3/24):1);
  const errors=useDecay?comparable.map(p=>p.damped):checks.map(p=>p.linear),mae=errors.length?mean(errors):null;
  const horizon=fitted.hours<12?12:fitted.hours<22?24:72,points=[{t:end.t,w:end.w,low:end.w,high:end.w}];
  for(let h=horizon===72?6:3;h<=horizon;h+=horizon===72?6:3){
    const days=h/24,w=Math.max(0,end.w-lossAt(rate,decay,days));
    const spread=Math.max(.5,fitted.residual*2)+(fitted.spread+Math.max(.5,mae??rate*.25))*Math.sqrt(days)+rate*.15*days;
    points.push({t:end.t+h*HOUR,w,low:Math.max(0,w-spread),high:Math.max(w,Math.min(end.w,w+spread))});
  }
  const usableTarget=Number.isFinite(target)&&target<end.w&&rate>.1,uncertainty=Math.max(rate*.2,fitted.spread,mae??0);
  const days=usableTarget?daysTo(end.w-target,rate,decay):null;
  const fastest=usableTarget?daysTo(end.w-target,rate+uncertainty,decay):null,slowest=usableTarget?daysTo(end.w-target,Math.max(.1,rate-uncertainty),decay):null;
  const dayRange=fastest!==null&&slowest!==null?[fastest,slowest]:null;
  return {...fitted,rate,decay,model:useDecay?'learned slowdown':'recent trend',peakRate,points,horizon,mae,checks:errors.length,confidence:fitted.hours<22||errors.length<3?'provisional':'recently checked',days:days!==null&&days<=30?days:null,dayRange};
}
