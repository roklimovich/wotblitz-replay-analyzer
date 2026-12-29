const translate = require('./locale');
require('dotenv').config();
const { Client, GatewayIntentBits, Partials, Events } = require('discord.js');
const createSite = require('./site');
const createEvents = require('./events');
const { createSubmit } = require('./submit');

const need = ['TOKEN', 'CLIENT_ID', 'SITE_URL', 'CW_BOT_SECRET', 'CW_REQUESTS_CHANNEL_ID'];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing env: ${missing.join(', ')}`);
  process.exit(1);
}

const siteUrl = process.env.SITE_URL.replace(/\/$/, '');
const site = createSite({ siteUrl, secret: process.env.CW_BOT_SECRET });

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel, Partials.Message],
});

const submit = createSubmit({ site });
const events = createEvents({ client, site, siteUrl });

client.once(Events.ClientReady, () => {
  console.log(`CW Trainings Bot logged in as ${client.user.tag}`);
  setInterval(() => events.poll(), 5000);
  setInterval(() => submit.sweep(), 10 * 60 * 1000);
});

client.on(Events.InteractionCreate, async (interaction) => {
  const t = translate(interaction.locale);
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'blitzscrim') {
      await interaction.deferReply({ ephemeral: true });
      const result = await site.code(interaction.user.id, interaction.user.username);
      return await interaction.editReply(result.success
        ? `[${t('Sign in to BlitzScrim')}](${siteUrl}/clan-wars/training#code=${result.code}) · ${t('One use, valid for five minutes. Keep this link private.')}`
        : t('Sign-in unavailable. Try again later.'));
    }
    await submit.handleInteraction(interaction);
  } catch (e) {
    console.error('[interaction] failed:', e);
    const msg = { content: t('Something went wrong. Try again.'), ephemeral: true };
    try {
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg);
      else await interaction.reply(msg);
    } catch {
      /* nothing more to do */
    }
  }
});

client.on(Events.MessageCreate, async (message) => {
  try {
    await submit.handleMessage(message);
  } catch (e) {
    console.error('[message] failed:', e);
  }
});

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
async function start() {
  if (process.env.WAIT_FOR_BLITZSCRIM === '1') {
    if (siteUrl !== 'https://blitzscrim.sneeko.fr') throw new Error('Invalid production origin');
    let previous;
    for (;;) {
      const check = await site.whoami(process.env.CLIENT_ID).catch(() => ({status: 'unreachable'}));
      if (check.status === 200 && check.success && check.open) break;
      if (previous !== check.status) console.log('[startup] waiting for site API:', check.status);
      previous = check.status;
      await new Promise(resolve => setTimeout(resolve, 60000));
    }
  }
  await client.login(process.env.TOKEN);
}

start().catch(e => {
  console.error('[startup] failed:', e.code || e.name);
  process.exit(1);
});
