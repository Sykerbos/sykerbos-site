const number=v=>v==null||String(v).trim()===''?null:Number.isFinite(Number(v))?Number(v):null;
const time=r=>Date.parse(r.measured_at||r.created_at);
export function measurementContext(value){
  if(!value||value.version!==1||!['repotted','moved','references'].includes(value.reason))return null;
  const start=Date.parse(value.started_at),full=number(value.full_weight_g),low=number(value.low_weight_g);
  if(!Number.isFinite(start)||full!==null&&full<=0||low!==null&&(low<=0||full!==null&&low>=full))return null;
  return {...value,started_at:new Date(start).toISOString(),start,full_weight_g:full,low_weight_g:low};
}
export function contextReadings(plant,rows){
  const context=measurementContext(plant.measurement_context);
  return context?rows.filter(r=>time(r)>=context.start):rows;
}
export function contextReferences(plant){
  const context=measurementContext(plant.measurement_context);
  if(!context)return {...plant};
  const reset=context.reason==='repotted'||context.references_reset===true;
  return {...plant,
    learned_saturated_g:context.full_weight_g??(reset?null:plant.learned_saturated_g),
    provisional_saturated_g:context.full_weight_g??(reset?null:plant.provisional_saturated_g),
    learned_dry_g:context.low_weight_g??(reset?null:plant.learned_dry_g),
    provisional_dry_g:context.low_weight_g??null};
}
export function reviewReadings(rows,reviews=[]){
  const excluded=reviews.filter(r=>r.classification==='disturbance').map(r=>[Date.parse(r.event_at),Date.parse(r.through_at||r.event_at)]);
  return rows.map(r=>excluded.some(([a,b])=>time(r)>=a&&time(r)<=b)?{...r,excluded:true}:r);
}
export async function saveMeasurementContext(client,plant,value,{now=Date.now()}={}){
  const context=measurementContext(value);
  if(!context||context.start>now+60000||!plant.id||!plant.user_id||!plant.device_id)throw Error('Choose a valid measurement start and full weight.');
  const previous=plant.measurement_context;
  const history=[...(previous?.history||[])];
  if(previous){const {history:ignored,...record}=previous;history.push(record);}
  const {start,...saved}=context;
  const prior=contextReferences(plant);
  const carriesReset=previous&&(previous.reason==='repotted'||previous.references_reset===true);
  if(context.reason!=='repotted'&&carriesReset){
    saved.references_reset=true;
    saved.full_weight_g=context.full_weight_g??number(prior.learned_saturated_g);
    saved.low_weight_g=context.low_weight_g??number(prior.learned_dry_g);
  }
  let q=client.from('plants').update({measurement_context:{...saved,history}}).eq('id',plant.id).eq('user_id',plant.user_id).eq('device_id',plant.device_id);
  q=previous?q.eq('measurement_context',JSON.stringify(previous)):q.is('measurement_context',null);
  const {data,error}=await q.select('*').maybeSingle();
  if(error||!data)throw Error('Could not save. Refresh the plant before trying again.');
  return data;
}
