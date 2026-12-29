const translate = require('./locale');
const syncRoom = require('./rooms');
// Handles the events the site queues for this bot, and polls for them.
const NO_PING = { parse: [] };
const DROP_AFTER_MS = 5 * 60 * 1000;

function createEvents({ client, site, siteUrl, env = process.env }) {
  const t = translate(env.BOT_LANG);
  async function dm(userId, content) {
    try {
      const user = await client.users.fetch(userId);
      await user.send({ content, allowedMentions: NO_PING });
    } catch (e) {
      console.warn(`[events] could not DM ${userId}: ${e.message}`);
    }
  }

  // A missing channel throws so the event is retried (and dropped after 5 minutes).
  async function post(channelEnv, content, allowedMentions = NO_PING) {
    const channelId = env[channelEnv];
    if (!channelId) {
      console.warn(`[events] ${channelEnv} is not set, skipping`);
      return;
    }
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel) throw new Error(`channel ${channelId} (${channelEnv}) not found`);
    await channel.send({ content, allowedMentions });
  }

  async function handle(event, p) {
    const messages = {
      cw_trial: `${t('Trial invitation for')} **${p.team}** · ${p.availability}. ${t('Accept or decline')}: ${siteUrl}/clan-wars/training`,
      cw_invite: `${t('Confirm your place on')} **${p.team}**: ${siteUrl}/clan-wars/my`,
      cw_status: `**${p.team}** ${t('is now')} ${t(p.status)}. ${siteUrl}/clan-wars/my`,
      cw_booked: `${t('Training confirmed for')} ${p.availability}. ${t('Contact')}: https://discord.com/users/${p.contact}`,
      cw_reminder: `${t('Your training starts')} ${p.availability}. ${siteUrl}/clan-wars/training`,
      cw_cancel: `${t('Training cancelled')}: ${p.availability}.`,
      cw_rejected: `${t('Offer declined for')} ${p.availability}.`,
    };
    if (Object.hasOwn(messages, event)) return dm(p.user, messages[event]);
    if (event === 'cw_request_posted') {
      const roleId = env.CW_ROLE_ID;
      const ping = Boolean(roleId && p.ping);
      const details = [p.region, p.level, p.format, p.games && `${p.games} ${t('games')}`].filter(Boolean);
      const lines = [
        `${ping ? `<@&${roleId}> ` : ''}📣 **${p.clan}** ${t('is looking for a training partner')}`,
        p.availability,
        details.join(' · '),
        `[${t('View training requests')}](${siteUrl}/clan-wars/training)`,
      ];
      await post(
        'CW_REQUESTS_CHANNEL_ID',
        lines.filter(Boolean).join('\n'),
        ping ? { roles: [roleId] } : NO_PING,
      );
      return;
    }
    if (event === 'cw_interest') {
      await dm(p.requesterDiscordId, `👋 **${p.interestedTeam}** ${t('is interested in your training request')} (${p.availability}). ${t('Message them')}: https://discord.com/users/${p.interestedCaptainDiscordId}\n${t('All requests')}: ${siteUrl}/clan-wars/training`);
      return;
    }
    console.warn(`[events] unknown event ${event}, dropping`);
  }

  async function deliverResult(event, p, nowMs) {
    const remove = event === 'cw_result_delete';
    if (!remove && nowMs >= p.expiresAt * 1000) return {};
    if (!p.roomId || !p.serverId) throw new Error('Training room is not ready');
    const room = await client.channels.fetch(p.roomId, {force:true});
    if (room?.guildId !== p.serverId || room.type !== 0 || room.topic !== 'BlitzScrim training ' + p.requestId)
      throw new Error('Training room mismatch');
    if (remove) {
      await room.messages.delete(p.messageId);
      return {};
    }
    const winner = p.scoreA === p.scoreB ? t('Draw') : (p.scoreA > p.scoreB ? p.teamA : p.teamB) + t(' wins');
    const lines = [
      `**${winner}**${p.pending ? t(' · Under review') : ''}`,
      `${p.teamA} **${p.scoreA} : ${p.scoreB}** ${p.teamB} · ${p.games} ${p.games === 1 ? t('battle') : t('battles')}`,
      `[${t('Detailed statistics')}](${siteUrl}/clan-wars/match/${p.matchId}) · ${t('Expires')} <t:${p.expiresAt}:R>`,
    ];
    const msg = await room.send({content:lines.join('\n'), allowedMentions:NO_PING,
      nonce:'result-'+p.matchId.slice(0,18), enforceNonce:true});
    return {roomId:p.roomId,serverId:p.serverId,messageId:msg.id};
  }

  let running = false;
  async function poll(nowMs = Date.now()) {
    if (running) return; // never overlap polls: that is how events get handled twice
    running = true;
    try {
      const r = await site.events();
      if (!r.success) return;
      for (const e of r.events || []) {
        if (['cw_training_result','cw_result_delete'].includes(e.event)) {
          try {
            const receipt = await deliverResult(e.event,e.payload,nowMs);
            await site.ack(e.id,receipt);
          } catch (err) {
            const gone = e.event === 'cw_result_delete' && [10003,10008].includes(err.code);
            if (!gone) console.warn('[result] delivery failed',e.id,err.code || err.name);
            await site.ack(e.id,gone ? {} : {retry:true});
          }
          continue;
        }
        if (e.event === 'cw_room') {
          try {
            const receipt = await syncRoom(client, env, siteUrl, e.payload, e.id);
            await site.ack(e.id, receipt);
          } catch (err) {
            console.warn('[room] sync failed', e.id, err.code || err.name);
            await site.ack(e.id, {retry: true});
          }
          continue;
        }
        try {
          await handle(e.event, e.payload || {});
        } catch (err) {
          const age = nowMs - new Date(e.created_at).getTime();
          console.warn(`[events] ${e.event} failed: ${err.message}`);
          if (age < DROP_AFTER_MS) continue; // retry on a later poll
        }
        await site.ack(e.id);
      }
    } catch (e) {
      console.warn(`[events] poll failed: ${e.message}`);
    } finally {
      running = false;
    }
  }

  return { poll, handle };
}

module.exports = createEvents;
