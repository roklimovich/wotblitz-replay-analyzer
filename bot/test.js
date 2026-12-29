// Mock-based tests for the submit flow and event handling. Run: node test.js
const assert = require('node:assert/strict');
const { createSubmit, renderPreview } = require('./submit');
const createEvents = require('./events');

const calls = [];
const okPreview = (extra = {}) => ({
  teamA: { tag: 'ABC' }, teamB: { tag: 'XYZ' }, alreadyReported: [], invalidTokens: 0, repeatedTokens: 0, ok: true,
  analysis: { games: [{ gameNo: 1 }, { gameNo: 2 }], scoreA: 2, scoreB: 0, issues: [] }, ...extra,
});

function makeSite(over = {}) {
  return {
    whoami: async () => ({ success: true, open: true, linked: true }),
    replay: async (id, name) => { calls.push(['replay', name]); return name.startsWith('bad') ? { success: false, error: 'damaged' } : { success: true, token: `tok-${name}` }; },
    trainings: async () => ({ success: true, trainings: [] }),
    report: async (d) => { calls.push(['report', d.action, d.ownClan, d.opponentClan, d.tokens.length, d.firstGameTeamOfA, d.requestId, d.opponentTeamId]); return { success: true, preview: okPreview() }; },
    events: async () => ({ success: true, events: [] }),
    ack: async (id) => { calls.push(['ack', id]); return { success: true }; },
    ...over,
  };
}

const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });

function interaction(kind, extra = {}) {
  const out = { replies: [], edits: [], updates: [], user: { id: '111111111111111111', send: async (p) => { out.dm = p; } }, inGuild: () => false, ...extra };
  out.isChatInputCommand = () => kind === 'cmd';
  out.isModalSubmit = () => kind === 'modal';
  out.isButton = () => kind === 'button';
  out.isStringSelectMenu = () => kind === 'menu';
  out.reply = async (p) => { out.replies.push(p); };
  out.deferReply = async () => {};
  out.deferUpdate = async () => {};
  out.editReply = async (p) => { out.edits.push(p); };
  out.update = async (p) => { out.updates.push(p); };
  out.showModal = async (m) => { out.modal = m; };
  return out;
}

function message(files, extra = {}) {
  const m = { author: { id: '111111111111111111', bot: false }, guildId: null, attachments: new Map(files.map((f, i) => [String(i + Math.random()), { id: String(Math.random()), size: 100, url: 'http://x', ...f }])), replies: [], ...extra };
  m.reply = async (p) => { m.replies.push(p); };
  return m;
}

(async () => {
  // not linked
  let s = createSubmit({ site: makeSite({ whoami: async () => ({ success: true, open: true, linked: false }) }), fetchImpl });
  let i = interaction('cmd', { commandName: 'submit-training' });
  await s.handleInteraction(i);
  assert.match(i.replies[0].content, /verify/);

  // files without a session
  s = createSubmit({ site: makeSite(), fetchImpl });
  let m = message([{ name: 'a.wotbreplay' }]);
  await s.handleMessage(m);
  assert.match(m.replies[0].content, /submit-training/);

  // full happy path in a DM
  s = createSubmit({ site: makeSite(), fetchImpl });
  i = interaction('cmd', { commandName: 'submit-training' });
  await s.handleInteraction(i);
  assert.match(i.replies[0].content, /Submit a training/);
  m = message([{ name: 'a.wotbreplay' }, { name: 'b.wotbreplay' }, { name: 'bad.wotbreplay' }, { name: 'notes.txt' }]);
  await s.handleMessage(m);
  assert.match(m.replies[0].content, /Read 2 of 3/);
  assert.match(m.replies[0].content, /2 ready/);
  assert.match(m.replies[0].content, /bad.wotbreplay: damaged/);

  let b = interaction('button', { customId: 'cw:continue' });
  await s.handleInteraction(b);
  assert.ok(b.modal, 'modal shown');

  const md = interaction('modal', { customId: 'cw:clans', fields: { getTextInputValue: (k) => (k === 'own' ? 'abc' : 'xyz') } });
  await s.handleInteraction(md);
  assert.match(md.edits[0].content, /\[ABC\] 2 : 0 \[XYZ\]/);
  assert.ok(md.edits[0].components[0].components.some((c) => c.data.custom_id === 'cw:send'));

  b = interaction('button', { customId: 'cw:send' });
  await s.handleInteraction(b);
  assert.match(b.edits[0].content, /Recorded/);
  // session gone after sending
  b = interaction('button', { customId: 'cw:send' });
  await s.handleInteraction(b);
  assert.match(b.replies[0].content, /expired/);

  // side unknown asks, then re-previews with the answer
  const sideSite = makeSite({
    report: async (d) => {
      calls.push(['report', d.action, d.firstGameTeamOfA]);
      return d.firstGameTeamOfA ? { success: true, preview: okPreview() } : { success: true, preview: okPreview({ ok: false, analysis: { games: [], scoreA: 0, scoreB: 0, issues: [{ code: 'side_unknown', blocking: true, detail: 'x' }] } }) };
    },
  });
  s = createSubmit({ site: sideSite, fetchImpl });
  await s.handleInteraction(interaction('cmd', { commandName: 'submit-training' }));
  await s.handleMessage(message([{ name: 'a.wotbreplay' }]));
  const md2 = interaction('modal', { customId: 'cw:clans', fields: { getTextInputValue: (k) => (k === 'own' ? 'abc' : 'xyz') } });
  await s.handleInteraction(md2);
  assert.match(md2.edits[0].content, /Which replay team/);
  assert.equal((md2.edits[0].content.match(/Can't tell/g) || []).length, 0);
  b = interaction('button', { customId: 'cw:side:2' });
  await s.handleInteraction(b);
  assert.match(b.edits[0].content, /Looks good/);
  assert.equal(calls.filter((c) => c[0] === 'report').pop()[2], 2);

  // names shown when the site supplies them
  const sc = renderPreview({}, okPreview({ ok: false, sideChoice: { team1: ['Lucky', 'Raptor'], team2: ['Nomad'] }, analysis: { games: [], scoreA: 0, scoreB: 0, issues: [{ code: 'side_unknown', blocking: true, detail: 'x' }, { code: 'side_unknown', blocking: true, detail: 'x' }] } }));
  assert.match(sc.content, /Which side is your clan/);
  assert.match(sc.content, /Side 1:\*\* Lucky, Raptor/);
  assert.match(sc.content, /Side 2:\*\* Nomad/);
  assert.deepEqual(sc.components[0].components.map((c) => c.data.custom_id), ['cw:side:1', 'cw:side:2', 'cw:cancel']);
  const un = renderPreview({}, okPreview({ ok: false, sideChoice: { unavailable: true }, analysis: { games: [], scoreA: 0, scoreB: 0, issues: [{ code: 'side_unknown', blocking: true, detail: 'x' }] } }));
  assert.match(un.content, /couldn't look up/);
  assert.ok(!un.components[0].components.some((c) => c.data.custom_id.startsWith('cw:side')));
  // identical problem lines appear once
  const dup = renderPreview({}, okPreview({ ok: false, analysis: { games: [], scoreA: 0, scoreB: 0, issues: [{ code: 'no_games', blocking: true, detail: 'Same.' }, { code: 'no_games', blocking: true, detail: 'Same.' }] } }));
  assert.equal((dup.content.match(/Same\./g) || []).length, 1);


  // ---- training picker ----
  const trainings = [
    { requestId: 'R1', role: 'poster', availability: 'Wed 20:00', expiresAt: 'x', own: { teamId: 'T0', label: '[UNX]' }, opponents: [{ teamId: 'TA', label: '[AAA]' }, { teamId: 'TB', label: 'Solo Bob' }] },
    { requestId: 'R2', role: 'poster', availability: 'Thu 20:00', expiresAt: 'x', own: { teamId: 'T0', label: '[UNX]' }, opponents: [] },
    { requestId: 'R3', role: 'interested', availability: 'Fri 21:00', expiresAt: 'x', own: { teamId: 'TC', label: '[CCC]' }, opponents: [{ teamId: 'T9', label: '[ZZZ]' }] },
  ];
  const pickSite = makeSite({ trainings: async () => ({ success: true, trainings }) });
  const start = async (site) => {
    const ss = createSubmit({ site, fetchImpl });
    await ss.handleInteraction(interaction('cmd', { commandName: 'submit-training' }));
    await ss.handleMessage(message([{ name: 'a.wotbreplay' }]));
    return ss;
  };

  // continue lists the trainings instead of asking for tags
  s = await start(pickSite);
  b = interaction('button', { customId: 'cw:continue' });
  await s.handleInteraction(b);
  assert.ok(!b.modal, 'no modal when there are trainings');
  assert.match(b.updates[0].content, /Which training was this/);
  const menuOptions = b.updates[0].components[0].components[0].options.map((o) => o.data.value);
  assert.deepEqual(menuOptions, ['R1', 'R2', 'R3', 'other']);

  // interested player: both sides known, goes straight to the preview
  let pk = interaction('menu', { customId: 'cw:pick', values: ['R3'] });
  await s.handleInteraction(pk);
  assert.match(pk.edits[0].content, /\[ABC\] 2 : 0 \[XYZ\]/);
  let last = calls.filter((c) => c[0] === 'report').pop();
  assert.equal(last[6], 'R3');
  assert.equal(last[7], undefined);

  // poster with interested clans: asks who they played, then previews with that team
  s = await start(pickSite);
  await s.handleInteraction(interaction('button', { customId: 'cw:continue' }));
  pk = interaction('menu', { customId: 'cw:pick', values: ['R1'] });
  await s.handleInteraction(pk);
  assert.match(pk.updates[0].content, /Who did you play/);
  assert.deepEqual(pk.updates[0].components[0].components[0].options.map((o) => o.data.value), ['TA', 'TB', 'other']);
  pk = interaction('menu', { customId: 'cw:opp', values: ['TB'] });
  await s.handleInteraction(pk);
  last = calls.filter((c) => c[0] === 'report').pop();
  assert.equal(last[6], 'R1');
  assert.equal(last[7], 'TB');

  // "someone else" opens the opponent modal; the typed tag is sent with the request
  s = await start(pickSite);
  await s.handleInteraction(interaction('button', { customId: 'cw:continue' }));
  await s.handleInteraction(interaction('menu', { customId: 'cw:pick', values: ['R1'] }));
  pk = interaction('menu', { customId: 'cw:opp', values: ['other'] });
  await s.handleInteraction(pk);
  assert.ok(pk.modal, 'opponent modal');
  const om = interaction('modal', { customId: 'cw:opponent', fields: { getTextInputValue: () => 'qrs' } });
  await s.handleInteraction(om);
  last = calls.filter((c) => c[0] === 'report').pop();
  assert.equal(last[3], 'qrs');
  assert.equal(last[6], 'R1');
  assert.equal(last[7], undefined);

  // poster whose request nobody joined: straight to the opponent modal
  s = await start(pickSite);
  await s.handleInteraction(interaction('button', { customId: 'cw:continue' }));
  pk = interaction('menu', { customId: 'cw:pick', values: ['R2'] });
  await s.handleInteraction(pk);
  assert.ok(pk.modal, 'opponent modal for an empty request');

  // "something else" falls back to typed tags and drops the request link
  s = await start(pickSite);
  await s.handleInteraction(interaction('button', { customId: 'cw:continue' }));
  pk = interaction('menu', { customId: 'cw:pick', values: ['other'] });
  await s.handleInteraction(pk);
  assert.ok(pk.modal, 'tags modal');
  await s.handleInteraction(interaction('modal', { customId: 'cw:clans', fields: { getTextInputValue: (k) => (k === 'own' ? 'abc' : 'xyz') } }));
  last = calls.filter((c) => c[0] === 'report').pop();
  assert.equal(last[2], 'ABC'.toLowerCase());
  assert.equal(last[6], undefined);

  // a slow or failing site falls back to the tags modal
  s = await start(makeSite({ trainings: async () => { throw new Error('down'); } }));
  b = interaction('button', { customId: 'cw:continue' });
  await s.handleInteraction(b);
  assert.ok(b.modal, 'modal when the site fails');

  // continue with no replays
  s = createSubmit({ site: makeSite(), fetchImpl });
  await s.handleInteraction(interaction('cmd', { commandName: 'submit-training' }));
  b = interaction('button', { customId: 'cw:continue' });
  await s.handleInteraction(b);
  assert.match(b.replies[0].content, /haven't read any/);

  // command used in a server: DM sent; DMs closed handled
  s = createSubmit({ site: makeSite(), fetchImpl });
  i = interaction('cmd', { commandName: 'submit-training', inGuild: () => true });
  await s.handleInteraction(i);
  assert.ok(i.dm && /Submit a training/.test(i.dm.content));
  assert.match(i.replies[0].content, /DM/);
  s = createSubmit({ site: makeSite(), fetchImpl });
  i = interaction('cmd', { commandName: 'submit-training', inGuild: () => true });
  i.user.send = async () => { throw new Error('closed'); };
  await s.handleInteraction(i);
  assert.match(i.replies[0].content, /couldn't DM/);

  // cancel
  s = createSubmit({ site: makeSite(), fetchImpl });
  await s.handleInteraction(interaction('cmd', { commandName: 'submit-training' }));
  b = interaction('button', { customId: 'cw:cancel' });
  await s.handleInteraction(b);
  assert.match(b.updates[0].content, /Cancelled/);

  // session expiry
  let t = 0;
  s = createSubmit({ site: makeSite(), fetchImpl, now: () => t });
  await s.handleInteraction(interaction('cmd', { commandName: 'submit-training' }));
  t = 4 * 3600 * 1000;
  m = message([{ name: 'a.wotbreplay' }]);
  await s.handleMessage(m);
  assert.match(m.replies[0].content, /submit-training/);

  // render: problems block sending
  const r = renderPreview({}, okPreview({ ok: false, alreadyReported: ['1'], analysis: { games: [], scoreA: 0, scoreB: 0, issues: [{ code: 'no_games', blocking: true, detail: 'No games.' }] } }));
  assert.match(r.content, /already reported/);
  assert.ok(!r.components[0].components.some((c) => c.data.custom_id === 'cw:send'));

  // events
  const sent = [];
  const client = { users: { fetch: async (id) => ({ send: async (p) => sent.push(['dm', id, p.content]) }) }, channels: { fetch: async (id) => (id === 'CH' ? { send: async (p) => sent.push(['ch', p.content, p.allowedMentions]) } : null) } };
  const ev = createEvents({ client, site: makeSite({ events: async () => ({ success: true, events: [
    { id: 'e1', event: 'cw_request_posted', payload: { clan: '[ABC]', ping: true, availability: 'Fri 20:00', level: 'Top 16', format: null }, created_at: new Date().toISOString() },
    { id: 'e2', event: 'cw_interest', payload: { requesterDiscordId: '9', interestedTeam: '[XYZ]', interestedCaptainDiscordId: '8', availability: 'Fri' }, created_at: new Date().toISOString() },
    { id: 'e3', event: 'cw_result_posted', payload: { teamA: '[ABC]', teamB: '[XYZ]', scoreA: 10, scoreB: 6, games: 16 }, created_at: new Date().toISOString() },
    { id: 'e4', event: 'weird', payload: {}, created_at: new Date().toISOString() },
  ] }) }), siteUrl: 'https://s', env: { CW_REQUESTS_CHANNEL_ID: 'CH', CW_ROLE_ID: '77' } });
  await ev.poll();
  assert.match(sent[0][1], /<@&77> 📣 \*\*\[ABC\]\*\*/);
  assert.deepEqual(sent[0][2], { roles: ['77'] });
  assert.equal(sent[1][0], 'dm');
  assert.equal(sent.length, 2); // Legacy results must never reach the public channel.
  assert.equal(calls.filter((c) => c[0] === 'ack').length, 4);

  // failing event is retried (not acked) while young, dropped when old
  calls.length = 0;
  const bad = createEvents({ client, site: makeSite({ events: async () => ({ success: true, events: [{ id: 'n1', event: 'cw_request_posted', payload: {}, created_at: new Date().toISOString() }] }) }), siteUrl: 'https://s', env: { CW_REQUESTS_CHANNEL_ID: 'MISSING' } });
  await bad.poll();
  assert.equal(calls.filter((c) => c[0] === 'ack').length, 0);
  await bad.poll(Date.now() + 6 * 60 * 1000);
  assert.equal(calls.filter((c) => c[0] === 'ack').length, 1);

  console.log('ALL BOT TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
