const test = require('node:test');
const assert = require('node:assert/strict');
const createEvents = require('./events');
const createSite = require('./site');

test('multipart replay relay, private login, event delivery and acknowledgement', async () => {
  const calls = [];
  const sent = [];
  const siteUrl = 'https://example.test';
  const site = createSite({ siteUrl, secret: 'test-secret', fetchImpl: async (url, opts) => {
    assert.equal(opts.headers['x-cw-bot-secret'], 'test-secret');
    calls.push([url.slice(siteUrl.length), opts.body]);
    return Response.json({success: true, events: [true, false].map((ping, id) => ({
      id, event: 'cw_request_posted', payload: {clan: '[ABC]', availability:'Friday', level:'Top 16', region:'EU', format:'7v7', games:10, ping}
    }))});
  }});
  await site.code('123', 'captain');
  assert.equal(calls[0][0], '/api/cw-bot/code');
  assert.equal(JSON.parse(calls[0][1]).discordId, '123');
  assert.equal(JSON.parse(calls[0][1]).username, 'captain');
  await site.replay('123', 'x.wotbreplay', Buffer.from('replay'));
  assert.equal(calls[1][0], '/api/cw-bot/replay');
  assert.equal(calls[1][1].get('discordId'), '123');
  assert.equal(await calls[1][1].get('replay').text(), 'replay');
  const client = { channels: {fetch: async () => ({send: async msg => sent.push(msg)})} };
  await createEvents({site,siteUrl,client,env:{CW_REQUESTS_CHANNEL_ID:'1',CW_ROLE_ID:'77'}}).poll();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].content, '<@&77> 📣 **[ABC]** is looking for a training partner\nFriday\nEU · Top 16 · 7v7 · 10 games\n[View training requests](https://example.test/clan-wars/training)');
  assert.ok(!sent[1].content.includes('<@&'));
  assert.deepEqual(sent[0].allowedMentions, {roles:['77']});
  assert.deepEqual(sent[1].allowedMentions, {parse:[]});
  assert.deepEqual(calls.slice(2).map(c => c[0]), ['/api/cw-bot/events','/api/cw-bot/events/0/ack','/api/cw-bot/events/1/ack']);
});

test('booking chat is private, reuses its channel, mentions only members and locks on completion', async () => {
  const syncRoom = require('./rooms');
  const sent = [];
  let room;
  let perms;
  const guild = {
    id: 'guild', members: {fetch: async id => {
      if (id === 'missing') throw Object.assign(new Error('Unknown member'), {code:10007});
    }},
    channels: {
      fetch: async () => ({
        get: id => id === '1587611354267918377' ? category : room?.id === id ? room : null,
        find: predicate => room && predicate(room) ? room : null,
      }),
      create: async data => {
        assert.equal(room, undefined);
        assert.equal(data.parent, '1587611354267918377');
        perms = data.permissionOverwrites;
        room = {...data, id:'room',permissionOverwrites:{set: async rows=>{perms=rows;}},
                send: async msg=>sent.push(msg)};
        return room;
      }
    }
  };
  const client = {user:{id:'bot'},channels:{fetch:async()=>({guild,parentId:'category'})}};
  const p = {requestId:'abc123',members:['one','two','missing'],start:100,end:500,home:'AA',away:'BB',change:'booked'};
  const run = () => syncRoom(client,{CW_REQUESTS_CHANNEL_ID:'channel'},'https://example.test',p,'123');
  let category;
  await assert.rejects(run, /ACTIVE SCRIM category unavailable/);
  category = {type:0};
  await assert.rejects(run, /ACTIVE SCRIM category unavailable/);
  assert.equal(room, undefined);
  category = {type:4};
  const receipt = await run();
  assert.deepEqual(receipt,{roomId:'room',serverId:'guild'});
  assert.deepEqual(perms[0].deny,['ViewChannel']);
  assert.deepEqual(sent[0].allowedMentions,{parse:[],users:['one','two']});
  assert.ok(sent[0].content.includes('<@two>'));
  category = undefined; // Existing rooms can still be updated and locked.
  await run(); // restart before ack
  Object.assign(p,receipt,{change:'lineup',members:['one','trial']});
  await run();
  assert.deepEqual(perms.map(r=>r.id),['guild','bot','one','trial']);
  p.final = true;
  await run();
  assert.ok(perms[2].deny.includes('SendMessages'));
  assert.deepEqual(sent.at(-1).allowedMentions.users,[]);
});

test('results go only to the matching room, expire and are deleted', async () => {
  const sent = [], deleted = [], receipts = [];
  const room = {guildId:'guild',type:0,topic:'BlitzScrim training booking',
    send:async msg=>{sent.push(msg);return {id:'message'};},
    messages:{delete:async id=>deleted.push(id)}};
  const client = {channels:{fetch:async id=>{assert.equal(id,'private'); return room;}}};
  const payload = {requestId:'booking',roomId:'private',serverId:'guild',teamA:'[AA]',teamB:'[BB]',
    scoreA:2,scoreB:4,games:6,matchId:'abc123',expiresAt:86400};
  const e = {id:22,event:'cw_training_result',payload};
  const site = {events:async()=>({success:true,events:[e]}),ack:async (id,data)=>receipts.push(data)};
  const bot = createEvents({client,site,siteUrl:'https://example.test',env:{BOT_LANG:'en'}});
  await bot.poll(1);
  assert.match(sent[0].content,/\[BB\] wins/);
  assert.ok(sent[0].content.includes('2 : 4'));
  assert.ok(sent[0].content.includes('https://example.test/clan-wars/match/abc123'));
  assert.deepEqual(receipts[0],{roomId:'private',serverId:'guild',messageId:'message'});
  payload.scoreA=4;
  await bot.poll(2);
  assert.match(sent[1].content,/Draw/);
  room.topic='wrong';
  await bot.poll(3);
  assert.deepEqual(receipts.at(-1),{retry:true});
  room.topic='BlitzScrim training booking';
  await bot.poll(86400000);
  assert.equal(sent.length,2);
  e.event='cw_result_delete';
  payload.messageId='message';
  await bot.poll(86400001);
  assert.deepEqual(deleted,['message']);
});

test('Discord locales keep component IDs stable and use English as fallback', () => {
  const {startPayload,renderTrainingChoice} = require('./submit');
  const translate = require('./locale');
  for (const [locale, label] of [['fr','Continuer'],['ru','Продолжить'],['en-US','Continue']]) {
    const start = startPayload(locale);
    const button = start.components[0].toJSON().components[0];
    assert.equal(button.custom_id, 'cw:continue');
    assert.equal(button.label, label);
    assert.ok(start.content.includes(label));
    const choice = renderTrainingChoice([{role:'poster',availability:'Friday',own:{label:'[ABC]'},opponents:[],requestId:'abc'}],locale);
    assert.equal(choice.components[0].toJSON().components[0].options[0].value,'abc');
  }
  assert.equal(translate('ru')('Detailed statistics'),'Подробная статистика');
  assert.equal(translate('fr')('Draw'),'Égalité');
});
