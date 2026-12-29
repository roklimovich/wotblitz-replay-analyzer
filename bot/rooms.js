const translate = require('./locale');
// Single polling bot. A stable topic allows recovery after a restart before acknowledgement.
const MEMBER = 1;
const ROLE = 0;
const ACTIVE_SCRIM_CATEGORY_ID = '1587611354267918377';

function permissions(guildId, botId, members, final) {
  return [
    { id: guildId, type: ROLE, deny: ['ViewChannel'] },
    { id: botId, type: MEMBER, allow: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'] },
    ...members.map(id => ({
      id, type: MEMBER,
      allow: ['ViewChannel', 'ReadMessageHistory', ...(final ? [] : ['SendMessages'])],
      deny: final ? ['SendMessages'] : [],
    })),
  ];
}

async function syncRoom(client, env, siteUrl, p, eventId) {
  const t = translate(env.BOT_LANG);
  const requests = await client.channels.fetch(env.CW_REQUESTS_CHANNEL_ID);
  const guild = requests.guild;
  if (!guild || (p.serverId && p.serverId !== guild.id)) throw new Error('Training server mismatch');
  const topic = 'BlitzScrim training ' + p.requestId;
  const channels = await guild.channels.fetch();
  let room = p.roomId ? channels.get(p.roomId) : channels.find(ch => ch?.topic === topic && ch.type === 0);
  if (room && (room.topic !== topic || room.type !== 0)) throw new Error('Training channel marker changed');
  if (!room && p.final && !p.awaitingResult) return {};
  if (!room && channels.get(ACTIVE_SCRIM_CATEGORY_ID)?.type !== 4) {
    throw new Error('ACTIVE SCRIM category unavailable on the training server');
  }
  const members = [];
  const missing = [];
  for (const id of new Set(p.members)) {
    try {
      await guild.members.fetch(id);
      members.push(id);
    } catch (e) {
      if (e.code !== 10007) throw e;
      missing.push(id);
    }
  }
  const overwrites = permissions(guild.id, client.user.id, members, p.final);
  const created = !room;
  if (created) {
    room = await guild.channels.create({
      type: 0, parent: ACTIVE_SCRIM_CATEGORY_ID, topic,
      name: ('cw-' + p.home + '-vs-' + p.away + '-' + p.requestId.slice(-6)).toLowerCase().replaceAll('.', '-'),
      permissionOverwrites: overwrites,
    });
  } else {
    await room.permissionOverwrites.set(overwrites, 'Sync training participants');
  }
  const labels = {
    booked: t('Training confirmed'), reminder: t('Training starts soon'),
    rescheduled: t('New time confirmed'), declined: t('Time change declined or withdrawn'),
    lineup: t('Trial lineup updated'), proposal: t('Time change proposed'), finished: t('Training closed')
  };
  const lines = [
    '**' + (p.final ? labels.finished : labels[p.change]) + ' · ' + p.home + ' vs ' + p.away + '**',
    t('Scheduled for') + ' <t:' + p.start + ':F> – <t:' + p.end + ':t>',
  ];
  if (!p.final) {
    if (p.proposal) lines.push(t('Proposed') + ': <t:' + p.proposal.start + ':F> – <t:' + p.proposal.end + ':t>. ' + t('Waiting for the other captain.'));
    lines.push(t('Schedule and trial invites')+': ' + siteUrl + '/clan-wars/training');
    if (missing.length) lines.push(t('Not on this Discord server: ') + missing.join(', '));
    lines.push(members.map(id => '<@' + id + '>').join(' '));
  }
  await room.send({
    content: lines.join('\n'), allowedMentions: {parse: [], users: p.final ? [] : members},
    nonce: 'cw-' + eventId, enforceNonce: true,
  });
  return {roomId: room.id, serverId: guild.id};
}

module.exports = syncRoom;
