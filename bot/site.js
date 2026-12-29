// Thin client for the Blitz League site's /api/cw-bot/* endpoints. All logic
// (parsing, checks, saving) lives on the site; this bot only relays.
function createSite({ siteUrl, secret, fetchImpl = fetch }) {
  const headers = { 'x-cw-bot-secret': secret };

  async function json(path, options = {}) {
    const res = await fetchImpl(`${siteUrl}${path}`, { redirect: 'error', signal: AbortSignal.timeout(90000), ...options, headers: { ...headers, ...(options.headers || {}) } });
    const body = await res.json().catch(() => ({ success: false, error: 'Bad response from the site.' }));
    return { status: res.status, ...body };
  }

  const post = (path, data) => json(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  return {
    code: (discordId, username) => post('/api/cw-bot/code', { discordId, username }),
    whoami: (discordId) => post('/api/cw-bot/whoami', { discordId }),
    trainings: (discordId) => post('/api/cw-bot/trainings', { discordId }),
    report: (data) => post('/api/cw-bot/report', data),
    async replay(discordId, name, buffer) {
      const form = new FormData();
      form.append('discordId', discordId);
      form.append('replay', new Blob([buffer]), name);
      return json('/api/cw-bot/replay', { method: 'POST', body: form });
    },
    events: () => json('/api/cw-bot/events'),
    ack: (id, receipt = {}) => post(`/api/cw-bot/events/${id}/ack`, receipt),
  };
}

module.exports = createSite;
