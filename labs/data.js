const fields = 'id,weight_g,temperature_c,measured_at,created_at,run_id';
const pageSize = 500;
const maxRows = 30000;

export async function readTelemetry(client, deviceId, {start, end}, {after = null} = {}) {
  const from = new Date(start).toISOString();
  const to = new Date(end).toISOString();
  const snapshot = new Date().toISOString();
  const rows = [];
  let cursor = after;
  while (rows.length < maxRows) {
    let query = client.from('readings').select(fields).eq('device_id', deviceId).lte('created_at', snapshot)
      .or('and(measured_at.gte.' + from + ',measured_at.lt.' + to + '),and(measured_at.is.null,created_at.gte.' + from + ',created_at.lt.' + to + ')')
      .order('id', {ascending: true}).limit(pageSize);
    if (cursor !== null) query = query.gt('id', cursor);
    const {data, error} = await query;
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return {rows, cursor: data.at(-1)?.id ?? cursor};
    cursor = data.at(-1).id;
  }
  throw Error('This range contains too many readings. Choose a shorter range.');
}

export async function readEntries(client, deviceId) {
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const {data, error} = await client.from('lab_entries').select('*').eq('device_id', deviceId)
      .order('created_at', {ascending: false}).order('id').range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export async function readEventReviews(client, deviceId) {
  const reviews = [];
  for (let offset = 0; ; offset += pageSize) {
    const {data, error} = await client.from('lab_event_reviews')
      .select('event_at,through_at,classification').eq('device_id', deviceId)
      .order('event_at').range(offset, offset + pageSize - 1);
    if (error) throw error;
    reviews.push(...data);
    if (data.length < pageSize) return reviews;
  }
}

export async function readDailyForecasts(client, deviceIds) {
  const entries = [];
  for (let offset = 0; ; offset += pageSize) {
    const {data, error} = await client.from('lab_daily_forecasts').select('*').in('device_id', deviceIds)
      .order('issued_at', {ascending: false}).order('device_id').range(offset, offset + pageSize - 1);
    if (error) throw error;
    entries.push(...data);
    if (data.length < pageSize) return entries;
  }
}
