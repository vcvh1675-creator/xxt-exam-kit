const BASE = 'http://127.0.0.1:9222';
(async () => {
  const url = process.argv[2];
  const r = await fetch(`${BASE}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const j = await r.json();
  console.log(j.id, '|', j.url, '|', j.title);
})().catch(e => console.log('ERR', e.message));
