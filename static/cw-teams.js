let state = {};
let requests = [];
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const names = {EU:'Europe',NA:'North America',ASIA:'Asia'};
const regions = Object.entries(names).map(([v,n])=>`<option value="${v}">${n}</option>`).join('');
const dm = uid => uid ? `<a class="contact" href="https://discord.com/users/${encodeURIComponent(uid)}" target="_blank" rel="noreferrer">Contact on Discord ↗</a>` : '';
const action = (name,label,id,code='')=>`<button data-action="${name}" data-id="${esc(id)}" data-code="${esc(code)}">${label}</button>`;
const statusLabel = s => `<small class="badge ${s}">${esc(s)}</small>`;
const owned = ()=>state.teams.filter(t=>t.mine && t.status==='verified');
const options = squads => squads.map(t=>`<option value="${esc(t.code)}">${esc(t.code)} · ${esc(t.name)}</option>`).join('');
const signIn = ()=>`<section><h2>Join Clan Wars</h2><p>${loginHelp}</p>${state.oauth?'<a class="contact" href="/api/clan-wars/discord">Sign in with Discord ↗</a>':''}</section>`;

function squadForm(t) {
  const [tag='',squad='MAIN'] = t ? t.code.split('.') : [];
  return `<details><summary>${t?'Edit roster':'Register a squad'}</summary>
    <form data-task="save">
    <input type="hidden" name="revision" value="${t?.revision||''}">
    <label>Clan tag<input name="tag" maxlength="5" required value="${tag}" ${t?'readonly':''}></label>
    <label>Squad<input name="squad" maxlength="12" required value="${squad}" ${t?'readonly':''}></label>
    <label>Team name<input name="name" maxlength="50" required value="${esc(t?.name)}"></label>
    <label>Level<input name="level" maxlength="30" required placeholder="Top 16" value="${esc(t?.level)}"></label>
    <label class="full">Game account IDs · 7 starters, then up to 5 substitutes
      <textarea name="accounts" required rows="3" maxlength="200">${(t?.accounts||[state.me.account]).join(', ')}</textarea></label>
    <div class="full"><p>Include your own account. Saving a roster requires all players to confirm again.</p>
    <button class="primary">Submit for approval</button></div></form></details>`;
}

function roster(t, manage=false) {
  const pos = state.me && state.me.region===t.region ? t.accounts.indexOf(state.me.account) : -1;
  const waiting = t.status==='pending';
  const list = t.accounts.map((id,i)=>`<span class="player ${t.confirmations[i]?'ready':''}">${i>=7?'Sub · ':''}${id}${t.confirmations[i]?' ✓':''}</span>`).join('');
  return `<section><div class="line"><div><b>${clan(t.code)} ${esc(t.name)}</b> ${statusLabel(t.status)}
    <p>${esc(t.level)} · ${names[t.region]} · ${t.confirmations.filter(Boolean).length}/${t.accounts.length} confirmed</p></div>
    ${!t.mine?dm(t.captain):''}</div><div class="players">${list}</div>
    ${t.reason?empty(esc(t.reason)):''}
    <div class="actions">
    ${waiting && pos>=0 && !t.confirmations[pos]?action('join','Confirm my place',t.code)+action('decline','Decline',t.code):''}
    ${manage && waiting?action('approve','Approve',t.code)+action('rejectTeam','Reject',t.code):''}
    ${manage && t.status==='verified'?action('inactive','Deactivate',t.code):''}
    </div>${t.mine && !manage && page==='my'?squadForm(t):''}</section>`;
}

function myTeam() {
  if (!sessionStorage.cw) return signIn();
  const me=state.me;
  const claim=state.claim;
  const mine=state.teams.filter(t=>t.mine || (me && t.region===me.region && t.accounts.includes(me.account)));
  return `<section><h2>Game account</h2>
    ${me?`<p>Verified · ${me.region} · ${me.account}</p>`:claim?empty(`Awaiting verification · ${esc(claim.nickname)} · ${claim.account}`):''}
    <form data-task="lookup"><label>Region<select name="region">${regions}</select></label>
      <label>Player nickname<input name="nickname" minlength="3" maxlength="32" required></label>
      <div class="full"><button>Search Wargaming</button></div></form><div id="found" role="status"></div>
    ${me?'':`<form data-task="claim"><label>Region<select name="region">${regions}</select></label>
        <label>Nickname<input name="nickname" maxlength="32" required></label>
        <label>Account ID<input name="account" required inputmode="numeric" pattern="[0-9]{1,10}"></label>
        <div class="full"><p>An administrator will verify ownership before linking your account.</p><button class="primary">Request verification</button></div></form>`}
    </section>${me?squadForm():''}${mine.map(t=>roster(t)).join('')}`;
}

function adminPage() {
  if (!state.admin) return empty('Administrator access required.');
  return `<section><h2>Account verification</h2><p>Confirm ownership with the player before approving a link.</p>
    ${state.claims.map(c=>`<div class="line"><div>${esc(c.nickname)} · ${c.account} · ${c.region}<br>${dm(c.uid)}</div>
      <div class="actions">${action('link','Verify',c.uid)}${action('deny','Reject',c.uid)}</div></div>`).join('') || empty('No requests.')}</section>
    <section><h2>Results awaiting review</h2>${state.reviews.map(m=>`<div class="line"><div><a href="/clan-wars/match/${m.id}">${esc(m.a)} ${m.wins} : ${m.losses} ${esc(m.b)}</a><p>${esc(m.review)}</p></div>
      <div class="actions">${action('rate','Count in standings',m.id)}${action('void','Void',m.id)}</div></div>`).join('')||empty('No pending results.')}</section>
    <h2>Squads</h2>${state.teams.map(t=>roster(t,true)).join('')}`;
}

function requestCard(r) {
  const squads = owned().filter(t=>t.region===r.region);
  const contact = r.mine?r.opponent_uid:r.uid;
  const end = new Date(r.ends*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  return `<article><div class="line"><div><b>${clan(r.tag)} ${r.opponent?'vs '+clan(r.opponent):esc(r.name)}</b>
    <p class="when">${date(r.starts)} – ${end}</p>
    <small>${[r.region,r.level,r.format,r.games+' games'].map(esc).join(' · ')}</small>
    ${r.notes?empty(esc(r.notes)):''}</div>
    <div class="actions">${dm(contact)}
    ${r.opponent?statusLabel('booked'):r.mine?statusLabel('your request'):r.interested?statusLabel('interested'):
      squads.length?`<form data-task="interested" class="inline"><input type="hidden" name="requestId" value="${r.id}">
      <select aria-label="Your squad" name="code">${options(squads)}</select><button class="primary">Interested</button></form>`:''}
    ${r.captain && r.starts>Date.now()/1000?action('remove',r.opponent?'Cancel training':'Close',r.id):''}</div></div>
    ${bookingTools(r)}
    ${(r.offers||[]).map(o=>`<div class="actions offer">${clan(o.tag)} ${dm(o.uid)}
      ${action('accept','Accept',r.id,o.tag)}${action('reject','Decline',r.id,o.tag)}</div>`).join('')}</article>`;
}

function filterRequests() {
  const f = Object.fromEntries(new FormData(document.querySelector('#filters')));
  const filtered = requests.filter(r=>!r.opponent && r.starts>Date.now()/1000 &&
    (!f.region||f.region===r.region) && (!f.from||r.starts>=Date.parse(f.from)/1000) &&
    (!f.until||r.starts<=Date.parse(f.until)/1000) && (!f.games||Number(f.games)===r.games) &&
    [r.name,r.tag,r.level,r.format].join(' ').toLowerCase().includes(f.search.toLowerCase()));
  document.querySelector('#open').innerHTML = filtered.map(requestCard).join('') || empty('No open requests match these filters.');
}

async function training() {
  requests = (await api('training')).requests;
  const mine = requests.filter(r=>r.mine||r.opponent||r.interested);
  const form = `<details><summary>Post a training request</summary><form data-task="create">
    <label class="full">Squad<select name="code">${options(owned())}</select></label>
    <label>Start · ${tz}<input required type="datetime-local" name="starts"></label>
    <label>End · ${tz}<input required type="datetime-local" name="ends"></label>
    <label>Format<input name="format" required maxlength="40" value="7v7 · Tier X"></label>
    <label>Games<input name="games" type="number" min="1" max="40" value="10" required></label>
    <label class="full">Notes<input name="notes" maxlength="300" placeholder="Maps, rules or other preferences"></label>
    <div class="full"><button class="primary">Post request</button></div></form></details>`;
  return (!sessionStorage.cw?signIn():owned().length?form:empty('Only verified captains can post. <a class="contact" href="/clan-wars/my">Manage your squad</a>'))+
    (mine.length?`<section><h2>My trainings</h2>${mine.map(requestCard).join('')}</section>`:'')+
    `<section><h2>Open requests</h2><p>Verified squads · Times shown in ${tz}</p>
      <form id="filters"><label>Clan, level or format<input name="search" type="search" placeholder="Top 16, 7v7…"></label>
      <label>Server<select name="region"><option value="">All servers</option>${regions}</select></label>
      <label>Games<input type="number" name="games" min="1" max="40" placeholder="Any"></label>
      <label>From<input type="datetime-local" name="from"></label>
      <label>Until<input type="datetime-local" name="until"></label></form><div id="open"></div></section>`;
}


function bookingTools(r) {
  if (!r.opponent) return '';
  const now = Date.now()/1000;
  const code = r.mine ? r.tag : r.opponent;
  const p = r.proposal;
  const open = now < Math.min(r.starts + 900, r.ends);
  const ownTrials = r.trials.filter(t=>t.squad===code);
  const channel = r.room_id ? `<a class="contact" rel="noreferrer" target="_blank" href="https://discord.com/channels/${r.server_id}/${r.room_id}">Open training chat ↗</a>` : '';
  if (r.trial && !r.trial.confirmed) {
    return `<div class="actions"><strong>Trial invitation · ${esc(r.trial.squad)}</strong>
      ${open ? action('trialAccept','Accept invite',r.id)+action('trialLeave','Decline',r.id) : 'Invitation expired'}</div>`;
  }
  let schedule = '';
  if (p && now < r.starts) {
    const proposer = state.me?.uid===p.uid;
    schedule = `<div class="offer"><p>Proposed time · ${date(p.start)} — ${date(p.end)}</p>
      ${r.captain ? (proposer?'':action('acceptTime','Confirm new time',r.id,p.id))+
        action('declineTime',proposer?'Withdraw proposal':'Decline',r.id,p.id):'Awaiting captain approval'}</div>`;
  } else if (r.captain && now < r.starts) {
    schedule = `<details><summary>Propose a new time</summary>
      <form data-task="propose"><input type="hidden" name="requestId" value="${r.id}">
      <label>Start · ${tz}<input required type="datetime-local" name="starts"></label>
      <label>End · ${tz}<input required type="datetime-local" name="ends"></label>
      <div class="full"><button>Send proposal</button></div></form></details>`;
  }
  const slots = r.trials.map(t=>`<div class="actions">${esc(t.squad)} · ${t.account}
    ${statusLabel(t.confirmed?'confirmed':'pending')}
    ${open && r.captain && t.squad===code ? action('trialRemove','Remove',r.id,t.account):''}</div>`).join('');
  const invite = r.captain && open && ownTrials.length<2 ? `<details><summary>Invite a trial player · ${ownTrials.length}/2</summary>
    <p>One training only. Use a verified ${r.region} game ID. Invitations close 15 minutes after the start.</p>
    <form data-task="trialInvite"><input type="hidden" name="requestId" value="${r.id}">
    <label>Game account ID<input required inputmode="numeric" name="account" pattern="[0-9]{1,10}"></label>
    <div class="actions"><button>Invite via Discord</button></div></form></details>` : '';
  return `<div class="booking">${channel}${schedule}${slots}${invite}
      ${r.trial && open ? action('trialLeave','Leave trial',r.id):''}</div>`;
}
