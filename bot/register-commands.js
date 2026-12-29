// One-off: registers /submit-training as a GLOBAL command that works in the bot's
// DMs and in server channels. Uses POST so it never touches any other command.
require('dotenv').config();

const body = {
  name: 'submit-training',
  description: 'Submit a clan training result by sending your replays',
  type: 1,
  integration_types: [0],
  contexts: [0, 1],
};

(async () => {
  for (const command of [body, { ...body, name: 'blitzscrim', description: 'Get a private BlitzScrim sign-in link' }]) {
  const res = await fetch(`https://discord.com/api/v10/applications/${process.env.CLIENT_ID}/commands`, {
    method: 'POST',
    headers: { Authorization: `Bot ${process.env.TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  console.log(res.status, res.ok ? 'registered /' + command.name : await res.text());
  if (!res.ok) process.exit(1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
