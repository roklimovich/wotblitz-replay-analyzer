const syncRoom = require('./rooms');
// Handles the events the site queues for this bot, and polls for them.
const NO_PING = { parse: [] };
const DROP_AFTER_MS = 5 * 60 * 1000;

function createEvents({ client, site, siteUrl, env = process.env }) {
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
      cw_trial: `Trial invitation for **${p.team}** · ${p.availability}. Accept or decline: ${siteUrl}/clan-wars/training`,
      cw_invite: `Confirm your place on **${p.team}**: ${siteUrl}/clan-wars/my`,
      cw_status: `**${p.team}** is now ${p.status}. ${siteUrl}/clan-wars/my`,
      cw_booked: `Training confirmed for ${p.availability}. Contact: https://discord.com/users/${p.contact}`,
      cw_reminder: `Your training starts ${p.availability}. ${siteUrl}/clan-wars/training`,
      cw_cancel: `Training cancelled: ${p.availability}.`,
      cw_rejected: `Offer declined for ${p.availability}.`,
    };
    if (Object.hasOwn(messages, event)) return dm(p.user, messages[event]);
    if (event === 'cw_request_posted') {
      const roleId = env.CW_ROLE_ID;
      const extra = [p.level, p.format].filter(Boolean).join(' · ');
      const ping = Boolean(roleId && p.ping);
      await post(
        'CW_REQUESTS_CHANNEL_ID',
        `${ping ? `<@&${roleId}> ` : ''}📣 **${p.clan}** is looking for training: ${p.availability}${extra ? ` (${extra})` : ''}\nInterested? ${siteUrl}/clan-wars/training`,
        ping ? { roles: [roleId] } : NO_PING,
      );
      return;
    }
    if (event === 'cw_interest') {
      await dm(p.requesterDiscordId, `👋 **${p.interestedTeam}** is interested in your training request (${p.availability}). Message them: https://discord.com/users/${p.interestedCaptainDiscordId}\nAll requests: ${siteUrl}/clan-wars/training`);
      return;
    }
    if (event === 'cw_result_posted') {
      await post('CW_FEED_CHANNEL_ID', `⚔️ ${p.pending ? "[Under review] " : ""}**${p.teamA}** ${p.scoreA}–${p.scoreB} **${p.teamB}** · ${p.games} games · ${siteUrl}/clan-wars/leaderboard`);
      return;
    }
    console.warn(`[events] unknown event ${event}, dropping`);
  }

  let running = false;
  async function poll(nowMs = Date.now()) {
    if (running) return; // never overlap polls: that is how events get handled twice
    running = true;
    try {
      const r = await site.events();
      if (!r.success) return;
      for (const e of r.events || []) {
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
