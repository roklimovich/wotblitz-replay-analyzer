// The /submit-training flow: collect replays sent in a DM, ask which training it
// was (the clans come from the training request, so nobody retypes tags), show the
// checked result, send it. Typing the tags is the fallback for a training that was
// not arranged through Find training. State is in memory (3 hours, the same
// life as the site's replay tokens); a restart just means starting again.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');

const PICK_TIMEOUT_MS = 2000;
const SESSION_MS = 3 * 60 * 60 * 1000;
const MAX_REPLAYS = 40;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const NO_PING = { parse: [] };

const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...b) => new ActionRowBuilder().addComponents(...b);
const CANCEL = () => button('cw:cancel', 'Cancel');

const START_TEXT =
  '**Submit a training**\n' +
  '1. Send me every `.wotbreplay` file from the training in this chat. As many messages as you need, up to 10 files each.\n' +
  '2. When they are all sent, press **Continue** and tell me which training it was.\n' +
  '3. Check the result, then press **Send result**.\n' +
  'Replays must be from the last 48 hours.';

function startPayload() {
  return { content: START_TEXT, components: [row(button('cw:continue', 'Continue', ButtonStyle.Primary), CANCEL())], allowedMentions: NO_PING };
}

/** How a side is shown: the site's label when it sends one ("[ABC]", or a plain name), else the tag in brackets. */
const labelOf = (team) => team.label || `[${team.tag}]`;

/** Pure: text and buttons for a checked result. */
function renderPreview(session, preview) {
  const a = preview.analysis;
  const lines = [];
  const A = labelOf(preview.teamA);
  const B = labelOf(preview.teamB);
  if (a.games.length) lines.push(`**${A} ${a.scoreA} : ${a.scoreB} ${B}**  ·  ${a.games.length} games`);
  else lines.push(`**${A} vs ${B}**  ·  no games counted`);

  if (preview.invalidTokens > 0) lines.push(`❌ ${preview.invalidTokens} file(s) expired or weren't read properly. Send them again.`);
  if (preview.alreadyReported.length > 0) lines.push(`❌ ${preview.alreadyReported.length} game(s) were already reported in another result.`);
  // One line per distinct problem. The side question is shown below instead of as an error.
  const seen = new Set();
  const issues = a.issues.filter((i) => {
    if (i.code === 'duplicate_ignored' || i.code === 'guests_present' || i.code === 'side_unknown') return false;
    if (seen.has(i.detail)) return false;
    seen.add(i.detail);
    return true;
  });
  for (const i of issues.slice(0, 8)) lines.push(`${i.blocking ? '❌' : '⚠️'} ${i.detail}`);

  const sideUnknown = a.issues.some((i) => i.code === 'side_unknown');
  if (sideUnknown) {
    const sc = preview.sideChoice;
    const names = (list) => {
      const text = list.slice(0, 8).join(', ');
      return text.length > 350 ? `${text.slice(0, 347)}...` : text;
    };
    if (sc && sc.unavailable) {
      lines.push("\nI couldn't look up the player names just now. Press **Check again** in a minute.");
      return { content: lines.join('\n'), components: [row(button('cw:continue', 'Check again', ButtonStyle.Primary), CANCEL())], allowedMentions: NO_PING };
    }
    if (sc && sc.team1) {
      lines.push("\n**Which side is your clan?** These were the players in the first game:");
      lines.push(`**Side 1:** ${names(sc.team1)}`);
      lines.push(`**Side 2:** ${names(sc.team2)}`);
      return { content: lines.join('\n'), components: [row(button('cw:side:1', 'Side 1 is my clan'), button('cw:side:2', 'Side 2 is my clan'), CANCEL())], allowedMentions: NO_PING };
    }
    lines.push("\nI can't tell which side your clan was on in the first game. Which replay team were you in?");
    return { content: lines.join('\n'), components: [row(button('cw:side:1', 'Team 1'), button('cw:side:2', 'Team 2'), CANCEL())], allowedMentions: NO_PING };
  }
  if (preview.review) lines.push('Manual review required: ' + preview.review);
  if (preview.ok) {
    lines.push('\n✅ Looks good.');
    return { content: lines.join('\n'), components: [row(button('cw:send', 'Send result', ButtonStyle.Success), button('cw:continue', 'Change clans'), CANCEL())], allowedMentions: NO_PING };
  }
  lines.push('\nFix the problems (send other replays if needed), then press **Check again**.');
  return { content: lines.join('\n'), components: [row(button('cw:continue', 'Check again', ButtonStyle.Primary), CANCEL())], allowedMentions: NO_PING };
}

const cut = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** Pure: "Which training was this?" with one option per request the player posted or showed interest in. */
function renderTrainingChoice(trainings) {
  const options = trainings.slice(0, 24).map((t) => ({
    label: cut(t.role === 'poster' ? `Your request: ${t.availability}` : `You were interested: ${t.availability}`, 100),
    description: cut(t.role === 'poster' ? `${t.own.label} · ${t.opponents.length} interested` : `${t.own.label} vs ${t.opponents[0] ? t.opponents[0].label : 'the poster'}`, 100),
    value: t.requestId,
  }));
  options.push({ label: 'Something else (type the clan tags)', description: 'A training that was not arranged on the site.', value: 'other' });
  const menu = new StringSelectMenuBuilder().setCustomId('cw:pick').setPlaceholder('Choose the training').addOptions(options);
  return {
    content: '**Which training was this?**\nPick it and I will use the clans from the request, so there is nothing to type.',
    components: [row(menu), row(CANCEL())],
    allowedMentions: NO_PING,
  };
}

/** Pure: poster picks which interested clan they played, or someone else. */
function renderOpponentChoice(training) {
  const options = training.opponents.slice(0, 24).map((o) => ({ label: cut(o.label, 100), value: o.teamId }));
  options.push({ label: 'Someone else (type their tag)', description: "A clan that didn't click Interested.", value: 'other' });
  const menu = new StringSelectMenuBuilder().setCustomId('cw:opp').setPlaceholder('Who did you play?').addOptions(options);
  return {
    content: `**Who did you play?**\nThese clans showed interest in your request (${cut(training.availability, 80)}).`,
    components: [row(menu), row(CANCEL())],
    allowedMentions: NO_PING,
  };
}

function opponentModal() {
  const t = new TextInputBuilder().setCustomId('opp').setLabel('Opponent clan tag').setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(7).setRequired(true).setPlaceholder('e.g. ABC');
  return new ModalBuilder().setCustomId('cw:opponent').setTitle('Opponent').addComponents(new ActionRowBuilder().addComponents(t));
}

function clansModal(session) {
  const input = (id, label, value) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(7).setRequired(true).setPlaceholder('e.g. ABC');
    if (value) t.setValue(value);
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder().setCustomId('cw:clans').setTitle('Clan tags').addComponents(input('own', 'Your clan tag', session.ownClan), input('opp', 'Opponent clan tag', session.opponentClan));
}

function createSubmit({ site, fetchImpl = fetch, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const sessions = new Map();

  function getSession(userId) {
    const s = sessions.get(userId);
    if (!s) return null;
    if (now() - s.startedAt > SESSION_MS) {
      sessions.delete(userId);
      return null;
    }
    return s;
  }

  function sweep() {
    for (const id of [...sessions.keys()]) getSession(id);
  }

  const EXPIRED = 'This session has expired. Run `/submit-training` again.';

  async function start(interaction) {
    const userId = interaction.user.id;
    const who = await site.whoami(userId);
    if (!who.success) return interaction.reply({ content: 'Something went wrong. Try again in a minute.', ephemeral: true });
    if (!who.open) return interaction.reply({ content: "Clan Wars trainings aren't open yet.", ephemeral: true });
    if (!who.linked) return interaction.reply({ content: 'Ask a BlitzScrim admin to verify and link your game account first.', ephemeral: true });

    sessions.set(userId, { startedAt: now(), tokens: [], seen: new Set(), failed: 0, ownClan: '', opponentClan: '', requestId: undefined, opponentTeamId: undefined, trainings: [], firstGameTeamOfA: undefined, queue: Promise.resolve() });
    if (interaction.inGuild()) {
      try {
        await interaction.user.send(startPayload());
        return interaction.reply({ content: "I've sent you a DM. Continue there.", ephemeral: true });
      } catch {
        sessions.delete(userId);
        return interaction.reply({ content: "I couldn't DM you. Allow direct messages from server members in your Privacy settings, then run `/submit-training` again.", ephemeral: true });
      }
    }
    return interaction.reply(startPayload());
  }

  // Keep only one attachment in flight across all users on a shared VPS.
  let transfer = Promise.resolve();
  function readOne(userId, att) {
    const task = transfer.then(() => relay(userId, att));
    transfer = task.catch(() => {});
    return task;
  }

  async function relay(userId, att) {
    if (att.size > MAX_FILE_BYTES) return { ok: false, reason: 'file too large' };
    const res = await fetchImpl(att.url, {signal: AbortSignal.timeout(60000)});
    if (!res.ok) return { ok: false, reason: 'could not download it from Discord' };
    const buf = Buffer.from(await res.arrayBuffer());
    let r = await site.replay(userId, att.name, buf);
    if (r.status === 503) {
      await sleep(5000);
      r = await site.replay(userId, att.name, buf);
    }
    return r.success ? { ok: true, token: r.token } : { ok: false, reason: r.error || 'could not read it' };
  }

  async function handleMessage(message) {
    if (message.author.bot || message.guildId) return false;
    const files = [...message.attachments.values()];
    if (!files.length) return false;
    const replays = files.filter((f) => (f.name || '').toLowerCase().endsWith('.wotbreplay'));
    const session = getSession(message.author.id);
    if (!session) {
      await message.reply({ content: 'Run `/submit-training` first, then send your replays.', allowedMentions: NO_PING });
      return true;
    }
    if (!replays.length) {
      await message.reply({ content: 'Only `.wotbreplay` files, please.', allowedMentions: NO_PING });
      return true;
    }

    // One message at a time per player, so counts stay right.
    session.queue = session.queue.then(async () => {
      let read = 0;
      const problems = [];
      for (const att of replays) {
        if (session.seen.has(att.id)) continue;
        if (session.tokens.length >= MAX_REPLAYS) {
          problems.push(`${att.name}: the limit is ${MAX_REPLAYS} replays per result`);
          continue;
        }
        session.seen.add(att.id);
        let out;
        try {
          out = await readOne(message.author.id, att);
        } catch (e) {
          out = { ok: false, reason: 'something went wrong' };
          console.warn(`[submit] ${att.name}: ${e.message}`);
        }
        if (out.ok) {
          session.tokens.push(out.token);
          read += 1;
        } else {
          session.failed += 1;
          problems.push(`${att.name}: ${out.reason}`);
        }
      }
      const lines = [`✅ Read ${read} of ${replays.length} file(s). **${session.tokens.length} ready** in total.`];
      for (const p of problems.slice(0, 6)) lines.push(`❌ ${p}`);
      lines.push('Send more, or press **Continue** when you are done.');
      await message.reply({ content: lines.join('\n'), components: [row(button('cw:continue', 'Continue', ButtonStyle.Primary), CANCEL())], allowedMentions: NO_PING });
    });
    await session.queue;
    return true;
  }

  // What the site needs to know about who played: a training request (and the chosen opponent), or typed tags.
  const sides = (session) => ({ ownClan: session.ownClan, opponentClan: session.opponentClan, requestId: session.requestId, opponentTeamId: session.opponentTeamId });

  async function showPreview(interaction, session, userId) {
    session.reviewed = null;
    const tokens = session.tokens.slice();
    const r = await site.report({ action: 'preview', discordId: userId, ...sides(session), tokens, firstGameTeamOfA: session.firstGameTeamOfA });
    if (r.success && r.preview.ok) session.reviewed = tokens.length;
    if (!r.success) return interaction.editReply({ content: `❌ ${r.error || 'Could not check this.'}`, components: [row(button('cw:continue', 'Change clans'), CANCEL())], allowedMentions: NO_PING });
    return interaction.editReply(renderPreview(session, r.preview));
  }

  async function handleInteraction(interaction) {
    if (interaction.isChatInputCommand() && interaction.commandName === 'submit-training') {
      await start(interaction);
      return true;
    }

    const userId = interaction.user.id;

    if (interaction.isModalSubmit() && interaction.customId === 'cw:clans') {
      const session = getSession(userId);
      if (!session) return interaction.reply({ content: EXPIRED, ephemeral: true }).then(() => true);
      session.requestId = undefined;
      session.opponentTeamId = undefined;
      session.ownClan = interaction.fields.getTextInputValue('own').trim();
      session.opponentClan = interaction.fields.getTextInputValue('opp').trim();
      session.firstGameTeamOfA = undefined;
      await interaction.deferReply();
      await showPreview(interaction, session, userId);
      return true;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'cw:opponent') {
      const session = getSession(userId);
      if (!session) return interaction.reply({ content: EXPIRED, ephemeral: true }).then(() => true);
      session.opponentTeamId = undefined;
      session.opponentClan = interaction.fields.getTextInputValue('opp').trim();
      session.firstGameTeamOfA = undefined;
      await interaction.deferReply();
      await showPreview(interaction, session, userId);
      return true;
    }

    const isMenu = typeof interaction.isStringSelectMenu === 'function' && interaction.isStringSelectMenu();
    if (isMenu && (interaction.customId === 'cw:pick' || interaction.customId === 'cw:opp')) {
      const session = getSession(userId);
      if (!session) {
        await interaction.reply({ content: EXPIRED, ephemeral: true });
        return true;
      }
      const value = interaction.values[0];
      if (interaction.customId === 'cw:pick') {
        if (value === 'other') {
          session.requestId = undefined;
          session.opponentTeamId = undefined;
          await interaction.showModal(clansModal(session));
          return true;
        }
        const training = session.trainings.find((t) => t.requestId === value);
        if (!training) {
          await interaction.reply({ content: 'I lost track of that training. Press **Continue** again.', ephemeral: true });
          return true;
        }
        session.requestId = training.requestId;
        session.opponentTeamId = undefined;
        session.opponentClan = '';
        session.firstGameTeamOfA = undefined;
        if (training.role === 'interested') {
          // Your side and the opponent (the poster) are both known.
          await interaction.deferUpdate();
          await showPreview(interaction, session, userId);
          return true;
        }
        if (training.opponents.length === 0) {
          // Nobody clicked Interested: the opponent has to be typed.
          await interaction.showModal(opponentModal());
          return true;
        }
        await interaction.update(renderOpponentChoice(training));
        return true;
      }
      // cw:opp
      if (value === 'other') {
        session.opponentTeamId = undefined;
        await interaction.showModal(opponentModal());
        return true;
      }
      session.opponentTeamId = value;
      session.opponentClan = '';
      session.firstGameTeamOfA = undefined;
      await interaction.deferUpdate();
      await showPreview(interaction, session, userId);
      return true;
    }

    if (!interaction.isButton() || !interaction.customId.startsWith('cw:')) return false;
    const id = interaction.customId;
    const session = getSession(userId);
    if (!session) {
      await interaction.reply({ content: EXPIRED, ephemeral: true });
      return true;
    }

    if (id === 'cw:cancel') {
      sessions.delete(userId);
      await interaction.update({ content: 'Cancelled. Nothing was recorded.', components: [] });
      return true;
    }
    if (id === 'cw:continue') {
      session.reviewed = null;
      if (!session.tokens.length) {
        await interaction.reply({ content: "I haven't read any replays yet. Send the `.wotbreplay` files first.", ephemeral: true });
        return true;
      }
      // Ask the site which trainings this player posted or joined. If there are none (or the
      // site is slow), fall back to typing the tags: the modal must open within Discord's 3 seconds.
      let trainings = [];
      try {
        const got = await Promise.race([site.trainings(userId), new Promise((resolve) => setTimeout(() => resolve(null), PICK_TIMEOUT_MS))]);
        if (got && got.success && Array.isArray(got.trainings)) trainings = got.trainings;
      } catch {
        /* fall back to typing */
      }
      session.trainings = trainings;
      if (!trainings.length) {
        await interaction.showModal(clansModal(session));
        return true;
      }
      await interaction.update(renderTrainingChoice(trainings));
      return true;
    }
    if (id === 'cw:side:1' || id === 'cw:side:2') {
      session.firstGameTeamOfA = id === 'cw:side:1' ? 1 : 2;
      await interaction.deferUpdate();
      await showPreview(interaction, session, userId);
      return true;
    }
    if (id === 'cw:send') {
      await interaction.deferUpdate();
      await session.queue;
      if (session.reviewed !== session.tokens.length) {
        await showPreview(interaction, session, userId);
        return true;
      }
      const r = await site.report({ action: 'submit', discordId: userId, ...sides(session), tokens: session.tokens, firstGameTeamOfA: session.firstGameTeamOfA });
      if (r.success) {
        sessions.delete(userId);
        const a = r.preview.analysis;
        await interaction.editReply({ content: `✅ **Recorded:** ${labelOf(r.preview.teamA)} ${a.scoreA} : ${a.scoreB} ${labelOf(r.preview.teamB)} · ${a.games.length} games\n${r.preview.review ? 'Waiting for administrator review.' : 'It is on the leaderboard now.'} You can withdraw it within 24 hours on the website (Clan Wars → Submit training).`, components: [], allowedMentions: NO_PING });
      } else if (r.preview) {
        await interaction.editReply(renderPreview(session, r.preview));
      } else {
        await interaction.editReply({ content: `❌ ${r.error || 'Could not send the result.'}`, components: [row(button('cw:continue', 'Check again', ButtonStyle.Primary), CANCEL())], allowedMentions: NO_PING });
      }
      return true;
    }
    return false;
  }

  return { handleInteraction, handleMessage, sweep, _sessions: sessions };
}

module.exports = { createSubmit, renderPreview, renderTrainingChoice, renderOpponentChoice, startPayload };
