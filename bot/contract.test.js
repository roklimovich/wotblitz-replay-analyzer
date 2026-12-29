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
      id, event: 'cw_request_posted', payload: {clan: '[ABC]', availability:'Friday', ping}
    }))});
  }});
  await site.code('123');
  assert.equal(calls[0][0], '/api/cw-bot/code');
  assert.equal(JSON.parse(calls[0][1]).discordId, '123');
  await site.replay('123', 'x.wotbreplay', Buffer.from('replay'));
  assert.equal(calls[1][0], '/api/cw-bot/replay');
  assert.equal(calls[1][1].get('discordId'), '123');
  assert.equal(await calls[1][1].get('replay').text(), 'replay');
  const client = { channels: {fetch: async () => ({send: async msg => sent.push(msg)})} };
  await createEvents({site,siteUrl,client,env:{CW_REQUESTS_CHANNEL_ID:'1',CW_ROLE_ID:'77'}}).poll();
  assert.equal(sent.length, 2);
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
        get: id => room?.id === id ? room : null,
        find: predicate => room && predicate(room) ? room : null,
      }),
      create: async data => {
        assert.equal(room, undefined);
        assert.equal(data.parent, 'category');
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
  const receipt = await run();
  assert.deepEqual(receipt,{roomId:'room',serverId:'guild'});
  assert.deepEqual(perms[0].deny,['ViewChannel']);
  assert.deepEqual(sent[0].allowedMentions,{parse:[],users:['one','two']});
  assert.ok(sent[0].content.includes('<@two>'));
  await run(); // restart before ack
  Object.assign(p,receipt,{change:'lineup',members:['one','trial']});
  await run();
  assert.deepEqual(perms.map(r=>r.id),['guild','bot','one','trial']);
  p.final = true;
  await run();
  assert.ok(perms[2].deny.includes('SendMessages'));
  assert.deepEqual(sent.at(-1).allowedMentions.users,[]);
});
