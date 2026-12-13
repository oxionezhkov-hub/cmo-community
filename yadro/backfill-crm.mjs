/**
 * Historical CMO CRM migration. `runBackfill()` runs inside the Cloudflare
 * connector or with an API token. Both transports return aggregate metrics only.
 */
export async function runBackfill(request, account, namespace, database, apply = false) {
  const base = '/accounts/' + account;
  const kv = base + '/storage/kv/namespaces/' + namespace;
  const d1 = base + '/d1/database/' + database + '/query';
  const sql = (statement, params = []) => request({ method: 'POST', path: d1, body: { sql: statement, params } });
  const clean = (x, max = 1200) => typeof x === 'string' ? x.trim().slice(0, max) : '';
  const isId = x => /^[1-9]\d{0,15}$/.test(String(x ?? ''));
  const time = x => {
    const n = typeof x === 'number' ? (x < 100_000_000_000 ? x * 1000 : x) :
      typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x) ? Date.parse(x) : NaN;
    return n >= Date.UTC(2013, 0) && n <= Date.now() + 86400_000 ? new Date(n).toISOString() : '';
  };
  const kvValues = async keys => {
    const response = await request({ method: 'POST', path: kv + '/bulk/get', body: { keys, type: 'text' } });
    return Object.fromEntries(Object.entries(response.result.values).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value];
      try { return [key, JSON.parse(value)]; } catch { return [key, value]; }
    }));
  };
  const readPrefix = async prefix => {
    const keys = [];
    let cursor;
    do {
      const result = await request({ method: 'GET', path: kv + '/keys', query: { prefix, limit: 1000, cursor } });
      keys.push(...result.result.map(item => item.name));
      cursor = result.result_info?.cursor || undefined;
    } while (cursor);
    const batches = [];
    for (let i = 0; i < keys.length; i += 75) batches.push(keys.slice(i, i + 75));
    const values = {};
    for (const batch of batches) Object.assign(values, await kvValues(batch));
    return values;
  };

  const sources = ['botuser:', 'user:', 'chatuser:', 'mod:anketa:', 'networking:reg:', 'useractivity:', 'crm:'];
  const records = {};
  // Keep the bulk response size bounded and limit concurrent requests.
  for (let i = 0; i < sources.length; i += 3) {
    await Promise.all(sources.slice(i, i + 3).map(async p => { records[p] = await readPrefix(p); }));
  }
  const special = await kvValues(['questions:list', 'pending:list', 'users:stopped']);
  const people = new Map(), dialogs = new Map(), emailToId = new Map();
  const person = raw => {
    const id = String(raw);
    if (!isId(id)) return null;
    if (!people.has(id)) people.set(id, {
      id, name: '', username: '', answers: {}, last: '', group: 0, form: 0, interest: 0, confirmed: 0,
      core: 0, joined: 0, nameRank: 0, userRank: 0, profileDates: {},
    });
    return people.get(id);
  };
  const ownRecord = (key, entry, field = 'tgId') => {
    if (!entry || typeof entry !== 'object') return null;
    const id = key.split(':').at(-1);
    return String(entry[field]) === id ? person(id) : null;
  };
  const identity = (p, entry, rank) => {
    const first = clean(entry.firstName || entry.name, 120), last = clean(entry.lastName, 120);
    const name = [first, last && !first.toLowerCase().endsWith(last.toLowerCase()) ? last : ''].filter(Boolean).join(' ');
    const username = clean(entry.username || entry.telegram, 40).replace(/^@/, '');
    if (name && !name.includes('@') && rank >= p.nameRank) { p.name = name; p.nameRank = rank; }
    if (/^[A-Za-z0-9_]{3,32}$/.test(username) && rank >= p.userRank) { p.username = username; p.userRank = rank; }
  };
  const seen = (p, ...times) => { p.last = [p.last, ...times.map(time)].sort().at(-1); };
  const profile = (p, fields, recordedAt) => {
    const at = time(recordedAt);
    for (const [field, raw] of Object.entries(fields)) {
      const value = clean(raw);
      if (value && (!p.answers[field] || at >= (p.profileDates[field] || ''))) {
        p.answers[field] = value;
        p.profileDates[field] = at;
      }
    }
  };
  for (const [key, row] of Object.entries(records['botuser:'])) {
    const p = ownRecord(key, row);
    if (p) { identity(p, row, 5); seen(p, row.startedAt); }
  }
  const stopped = new Set((Array.isArray(special['users:stopped']) ? special['users:stopped'] : []).map(x => clean(x).toLowerCase()));
  for (const [key, row] of Object.entries(records['user:'])) {
    const p = ownRecord(key, row);
    if (!p) continue;
    identity(p, row, 4);
    seen(p, row.enrolledAt, row.stoppedAt);
    const email = clean(row.email).toLowerCase();
    if (email) emailToId.set(email, emailToId.has(email) && emailToId.get(email) !== p.id ? null : p.id);
    if (row.approved === true || time(row.enrolledAt)) p.core = 1;
    if (row.approved === true && !stopped.has(email)) p.joined = 1;
  }
  for (const [key, row] of Object.entries(records['chatuser:'])) {
    const p = ownRecord(key, row, 'userId');
    if (!p) continue;
    p.group = 1;
    identity(p, row, 1);
    seen(p, row.firstSeenAt, row.lastMessageAt);
  }
  for (const [key, row] of Object.entries(records['mod:anketa:'])) {
    const p = ownRecord(key, row);
    if (!p || !row.answers || !time(row.filledAt)) continue;
    p.form = 1;
    identity(p, row, 3);
    seen(p, row.filledAt);
    profile(p, { project: row.answers.product || row.answers.background, issue: row.answers.pain, help: row.answers.questions }, row.filledAt);
  }
  for (const [key, row] of Object.entries(records['networking:reg:'])) {
    const p = ownRecord(key, row);
    if (!p || String(row.eventId) !== key.split(':')[2]) continue;
    p.interest = 1;
    identity(p, row, 2);
    seen(p, row.startedAt, row.answeredAt);
    if (!time(row.answeredAt)) continue;
    p.form = p.confirmed = 1;
    profile(p, { project: row.answers?.[1]?.answer, help: row.answers?.[2]?.answer }, row.answeredAt);
  }
  for (const [key, row] of Object.entries(records['crm:'])) {
    if (!row || typeof row !== 'object') continue;
    const email = clean(row.email).toLowerCase();
    const id = isId(row.tgId) ? String(row.tgId) : /^crm:tg_[1-9]\d{0,15}$/.test(key) ? key.slice(7) : emailToId.get(email);
    const p = person(id);
    if (!p) continue;
    identity(p, row, 0);
  }
  for (const row of Array.isArray(special['pending:list']) ? special['pending:list'] : []) {
    const p = person(row?.tgId || emailToId.get(clean(row?.email).toLowerCase()));
    if (p) { p.core = 1; seen(p, row.requestedAt, row.createdAt, row.date); }
  }
  // apiTrack in the old Worker was client-writable. Its activity is descriptive
  // only and cannot introduce a person, a funnel-stage flag or a block.
  const activityTypes = new Set(['bot_start', 'miniapp_open', 'chat_message', 'networking_start', 'networking_answered', 'networking_edited']);
  for (const [key, list] of Object.entries(records['useractivity:'])) {
    const p = people.get(key.split(':').at(-1));
    if (p && Array.isArray(list)) seen(p, ...list.filter(r => activityTypes.has(r?.type)).map(r => r.ts));
  }
  const questions = Array.isArray(special['questions:list']) ? special['questions:list'] : [];
  let botQuestionsWithoutText = 0, botQuestionsWithoutIdentity = 0;
  for (const row of questions) {
    if (row?.source !== 'bot') continue;
    const ts = time(row.date), body = clean(row.text, 4096);
    if (!isId(row.userId) || !ts || !/^\d{10,16}$/.test(String(row.id))) { botQuestionsWithoutIdentity++; continue; }
    if (!body) { botQuestionsWithoutText++; continue; }
    const p = person(row.userId);
    identity(p, row, 0);
    seen(p, row.date);
    const ref = 'legacy:cmo:question:' + row.id;
    dialogs.set(p.id + ':' + ref, [p.id, 'in', ref, body, ts]);
  }

  const coverage = {
    totalPeople: people.size, totalDialogs: dialogs.size, group: 0, form: 0, interest: 0, confirmed: 0, core: 0,
    joined: 0, withName: 0, withUsername: 0, withAnswers: 0, withActivity: 0, blockedEvidence: 0,
  };
  const users = [];
  for (const p of people.values()) {
    for (const field of ['group', 'form', 'interest', 'confirmed', 'core', 'joined']) coverage[field] += p[field];
    coverage.withName += Number(Boolean(p.name));
    coverage.withUsername += Number(Boolean(p.username));
    coverage.withAnswers += Number(Object.keys(p.answers).length > 0);
    coverage.withActivity += Number(Boolean(p.last));
    const stage = p.joined ? 6 : p.core ? 5 : p.confirmed ? 4 : p.interest ? 3 : p.form ? 2 : p.group ? 1 : 0;
    users.push([p.id, p.name, p.username, JSON.stringify(p.answers), stage, p.last, p.group, p.form, p.interest, p.confirmed, p.core, p.joined]);
  }
  const batches = (all, size) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
  if (apply) {
    let written = 0;
    try {
      // D1 permits 100 bindings per statement. Existing rows preserve their
      // stage and blocked status, including manual edits made after migration.
      for (const rows of batches(users, 8)) {
        await sql('INSERT INTO crm_people(id,name,username,answers,stage,last_active,group_seen,form_done,event_interest,event_confirmed,core_interest,core_joined) VALUES ' +
          rows.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?)').join(',') + ' ON CONFLICT(id) DO UPDATE SET ' +
          "name=coalesce(nullif(crm_people.name,''),excluded.name),username=coalesce(nullif(crm_people.username,''),excluded.username)," +
          "answers=CASE WHEN json_valid(crm_people.answers) THEN json_patch(excluded.answers,crm_people.answers) ELSE crm_people.answers END," +
          'last_active=max(crm_people.last_active,excluded.last_active), group_seen=max(crm_people.group_seen,excluded.group_seen),' +
          'form_done=max(crm_people.form_done,excluded.form_done),event_interest=max(crm_people.event_interest,excluded.event_interest),' +
          'event_confirmed=max(crm_people.event_confirmed,excluded.event_confirmed),core_interest=max(crm_people.core_interest,excluded.core_interest),' +
          'core_joined=max(crm_people.core_joined,excluded.core_joined)', rows.flat());
        written += rows.length;
      }
      for (const rows of batches([...dialogs.values()].sort((a, b) => a[4].localeCompare(b[4])), 20)) {
        await sql('INSERT INTO crm_dialog(id,direction,ref,body,ts) VALUES ' +
          rows.map(() => '(?,?,?,?,?)').join(',') + ' ON CONFLICT(id,direction,ref) DO NOTHING', rows.flat());
      }
    } catch {
      return { applied: false, error: 'D1 batch rejected; retry is safe.', completedPersonRows: written, coverage };
    }
  }
  const verification = (await sql(`SELECT
    (SELECT count(*) FROM crm_people) AS people,
    (SELECT count(*) FROM crm_people WHERE blocked=1) AS blocked,
    (SELECT count(*) FROM crm_people WHERE blocked IS NULL) AS unknown_block_status,
    (SELECT count(*) FROM crm_dialog WHERE direction='in' AND ref LIKE 'legacy:cmo:question:%') AS legacy_inbound,
    (SELECT count(*) FROM crm_dialog WHERE ref LIKE 'legacy:cmo:question:%' AND id NOT IN (SELECT id FROM crm_people)) AS legacy_orphans`))
    .result?.[0]?.results?.[0];
  return { applied: apply, sourceCounts: Object.fromEntries(sources.map(p => [p, Object.keys(records[p]).length])),
    coverage, questions: { stored: questions.length, fromBot: questions.filter(r => r?.source === 'bot').length, withoutText: botQuestionsWithoutText, withoutIdentity: botQuestionsWithoutIdentity },
    verification };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const { CLOUDFLARE_API_TOKEN: token, CMO_CF_ACCOUNT: account, CMO_CF_KV: namespace, CMO_CF_D1: database } = process.env;
  if (!token || !account || !namespace || !database) {
    console.error('Укажи CLOUDFLARE_API_TOKEN, CMO_CF_ACCOUNT, CMO_CF_KV и CMO_CF_D1.');
    process.exitCode = 1;
  } else {
    try {
      const request = async ({ method, path, query = {}, body }) => {
        const url = new URL('https://api.cloudflare.com/client/v4' + path);
        for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, value);
        const res = await fetch(url, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error('Cloudflare API request failed (' + res.status + ')');
        return data;
      };
      const result = await runBackfill(request, account, namespace, database, process.argv.includes('--apply'));
      console.log(JSON.stringify(result, null, 2));
      if (result.error) process.exitCode = 1;
    } catch {
      console.error('CRM backfill did not complete. Verify Cloudflare credentials and bindings before retrying.');
      process.exitCode = 1;
    }
  }
}
