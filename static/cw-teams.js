let state = {};
const discordLoginUrl = ['127.0.0.1', 'localhost'].includes(location.hostname)
  ? 'http://127.0.0.1:5000/api/clan-wars/discord/local'
  : '/api/clan-wars/discord';
let requests = [];
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const names = {EU:tr('Europe'),NA:tr('North America'),ASIA:tr('Asia')};
const regions = Object.entries(names).map(([v,n])=>`<option value="${v}">${n}</option>`).join('');
const dm = uid => uid ? `<a class="contact" href="https://discord.com/users/${encodeURIComponent(uid)}" target="_blank" rel="noreferrer">${tr('Contact on Discord')} ↗</a>` : '';
const action = (name,label,id,code='')=>`<button data-action="${name}" data-id="${esc(id)}" data-code="${esc(code)}">${label}</button>`;
const statusLabel = s => `<small class="badge ${s}">${esc(tr(s))}</small>`;
const owned = ()=>state.teams.filter(t=>t.mine && t.status==='verified');
const options = squads => squads.map(t=>`<option value="${esc(t.code)}">${esc(t.code)} · ${esc(t.name)}</option>`).join('');
const signIn = ()=>`<section><h2>${tr('Join Clan Wars')}</h2>
  ${state.oauth ? `<p>${tr('Sign in to manage your team and arrange training.')}</p><a class="contact" href="${discordLoginUrl}">${tr('Sign in with Discord')} ↗</a>` : empty(loginHelp)}</section>`;

function playerName(region,id) {
  return `<span class="wg-name" data-server="${esc(region)}" data-account="${id}">${tr('Loading…')}</span> <span class="game-id">#${id}</span>`;
}

function memberRow(id,trial=false) {
  const captain = id === state.me.account;
  return `<li data-id="${id}">
    ${captain?`<span class="captain-role">${tr('Captain')}</span>`:`<select class="member-role" aria-label="${tr('Role for')} #${id}">
      <option value="player">${tr('Player')}</option><option value="trial" ${trial?'selected':''}>${tr('Trial')}</option>
    </select>`}
    <div class="member-name">${playerName(state.me.region,id)}${captain?` <small>${tr('You')}</small>`:''}</div>
    <div class="member-tools">
      <button type="button" data-move="up" aria-label="${tr('Move')} #${id} ${tr('up')}">↑</button>
      <button type="button" data-move="down" aria-label="${tr('Move')} #${id} ${tr('down')}">↓</button>
      ${captain?'':`<button type="button" data-move="remove" aria-label="${tr('Remove')} #${id}">×</button>`}
    </div>
  </li>`;
}

function squadForm(t) {
  const [tag='',squad='MAIN'] = t ? t.code.split('.') : [];
  return `<details><summary>${t?tr('Edit roster'):tr('Register a squad')}</summary>
    <form data-task="save">
    <input type="hidden" name="revision" value="${t?.revision||''}">
    <label>${tr('Clan tag')}<input name="tag" maxlength="5" required value="${tag}" ${t?'readonly':''}></label>
    <label>${tr('Squad')}<input name="squad" maxlength="12" required value="${squad}" ${t?'readonly':''}></label>
    <label>${tr('Team name')}<input name="name" maxlength="50" required value="${esc(t?.name)}"></label>
    <label>${tr('Level')}<input name="level" maxlength="30" required placeholder="Top 16" value="${esc(t?.level)}"></label>
    <div class="full player-search">
      <label>${tr('Find a player')} · ${names[state.me.region]}
        <input type="search" autocomplete="off" maxlength="32" placeholder="${tr('Nickname or game ID')}">
      </label>
      <div class="found" role="status"></div>
      <div class="roster-head"><h3>${tr('Roster')}</h3><small aria-live="polite"></small></div>
      <ol class="members">${(t?.accounts||[state.me.account]).map(id=>memberRow(id,t?.trial_accounts?.includes(id))).join('')}</ol>
    </div>
    <div class="full"><p>${tr('Choose 7–12 members, including yourself. Players and trials must confirm their place.')}</p>
    ${t?`<p>${tr('Saving changes requires new player confirmations and admin approval.')}</p>`:''}
    <button class="primary">${t?tr('Save and resubmit'):tr('Submit for approval')}</button></div></form></details>`;
}

function roster(t, manage=false) {
  const pos = state.me && state.me.region===t.region ? t.accounts.indexOf(state.me.account) : -1;
  const waiting = t.status==='pending';
  const list = t.accounts.map((id,i)=>{
    const role = teamRole(t,id);
    return `<span class="player ${t.confirmations[i]?'ready':''}"><span class="role-${role}">${tr(role)}</span> ${sessionStorage.cw?playerName(t.region,id):id}${t.confirmations[i]?' ✓':''}</span>`;
  }).join('');
  return `<section><div class="line"><div><b>${clan(t.code)} ${esc(t.name)}</b> ${statusLabel(t.status)}
    <p>${esc(t.level)} · ${names[t.region]} · ${t.confirmations.filter(Boolean).length}/${t.accounts.length} ${tr('confirmed')}</p></div>
    ${!t.mine?dm(t.captain):''}</div><div class="players">${list}</div>
    ${t.reason?empty(esc(t.reason)):''}
    <div class="actions">
    ${waiting && pos>=0 && !t.confirmations[pos]?action('join',tr('Confirm my place'),t.code)+action('decline',tr('Decline'),t.code):''}
    ${manage && waiting?action('approve',tr('Approve'),t.code)+action('rejectTeam',tr('Reject'),t.code):''}
    ${manage && t.status==='verified'?action('inactive',tr('Deactivate'),t.code):''}
    </div>${t.mine && !manage && page==='my'?squadForm(t):''}</section>`;
}

function myTeam() {
  if (!sessionStorage.cw) return signIn();
  const me=state.me;
  const mine=state.teams.filter(t=>t.mine || (me && t.region===me.region && t.accounts.includes(me.account)));
  if (me) return `<section class="linked-profile">
    <div><h2>${tr('Game account')} <span class="badge verified">${tr('Verified')}</span></h2>
      <div class="identity">${playerName(me.region,me.account)} <span class="region-tag">${names[me.region]}</span></div>
    </div>
    <div class="account-tools"><small>${tr('Only an admin can change this link.')}</small>
      ${state.adminContact?`<a class="contact" href="https://discord.com/users/${esc(state.adminContact)}" target="_blank" rel="noreferrer">${tr('Contact admin')} ↗</a>`:''}
    </div></section>${squadForm()}${mine.map(t=>roster(t)).join('')}`;
  return `<section class="game-account">
    <div><h2>${tr('Game account')}</h2>
      <p>${tr('Sign in with Wargaming to verify your Blitz account and join a team.')}</p>
    </div>
    <div class="account-tools">
      <form class="wg-login" data-task="wg"><label>${tr('Game server')}<select name="region">${regions}</select></label>
        <button class="primary">${tr('Verify with Wargaming')}</button></form>
      <p><small>${tr('Check your server first. Your password stays with Wargaming.')}</small></p>
    </div>
    </section>`;
}

function adminPage() {
  if (!state.admin) return empty(tr('Administrator access required.'));
  return `<section><h2>${tr('Linked accounts')}</h2>
      <label>${tr('Find by Discord ID or game ID')}<input type="search" id="linkSearch" placeholder="${tr('Enter an ID')}" inputmode="numeric" maxlength="20"></label>
      <div id="linked" aria-live="polite"></div></section>
    <section><h2>${tr('Results awaiting review')}</h2>${state.reviews.map(m=>`<div class="line"><div>${matchLink(m,esc(m.a)+' '+m.wins+' : '+m.losses+' '+esc(m.b))}<p>${esc(m.review)}</p></div>
      <div class="actions">${action('rate',tr('Count in standings'),m.id)}${action('void',tr('Void'),m.id)}</div></div>`).join('')||empty(tr('No pending results.'))}</section>
    <h2>${tr('Squads')}</h2>${state.teams.map(t=>roster(t,true)).join('')}`;
}

function rosterPreview(r, offer, trigger) {
  const selected = trigger.closest('article').querySelector('[name=code]')?.value;
  const mine = state.teams.find(t=>t.region===r.region && t.status==='verified' &&
    t.accounts.includes(state.me?.account) && t.code!==r.tag);
  const own = r.mine ? r.tag : r.opponent || r.interested || selected || mine?.code;
  const codes = [...new Set([own, r.tag, r.opponent, offer].filter(Boolean))];
  if (r.opponent && (r.trial?.squad===r.tag || r.lineups?.[r.tag]?.includes(state.me?.account))) {
    codes.sort((a,b)=>Number(b===r.tag)-Number(a===r.tag));
  }
  const dialog = document.createElement('dialog');
  dialog.className='roster-preview';
  dialog.setAttribute('aria-labelledby','preview-heading');
  const panels = codes.map(code=>{
    const team = state.teams.find(t=>t.code===code);
    const ids = r.lineups?.[code] || team?.accounts || [];
    const guests = (r.trials||[]).filter(t=>t.confirmed && t.squad===code).map(t=>t.account);
    const members = [...new Set([...ids,...guests])];
    return `<div><h3>${esc(code)} <small>${members.length}</small></h3>
      ${members.map(id=>{
        const role = teamRole(team,id,guests);
        return `<div class="preview-row">${playerName(r.region,id)}<span class="role-${role}">${tr(role)}</span></div>`;
      }).join('') || empty(tr('Roster unavailable.'))}</div>`;
  });
  dialog.innerHTML = `<div class="preview-heading"><h2 id="preview-heading">${tr(codes.length>1?'Training rosters':'Training roster')}</h2>
    <button type="button" aria-label="${tr('Close preview')}" autofocus>&times;</button></div>
    <div class="preview-panels">${panels.join('')}</div>`;
  document.body.append(dialog);
  dialog.onclose = ()=>dialog.remove();
  dialog.querySelector('button').onclick = ()=>dialog.close();
  dialog.showModal();
  fillPlayerNames(dialog);
}

function teamRole(team,id,guests=[]) {
  if (guests.includes(id)) return 'Trial';
  if (id===team?.captain_account) return 'Captain';
  return team?.trial_accounts?.includes(id) ? 'Trial' : 'Player';
}

function requestCard(r) {
  const squads = owned().filter(t=>t.region===r.region);
  const contact = r.mine?r.opponent_uid:r.uid;
  const end = new Date(r.ends*1000).toLocaleTimeString(siteLanguage, {hour:'2-digit',minute:'2-digit'});
  return `<article><div class="line"><div><b>${clan(r.tag)} ${r.opponent?'vs '+clan(r.opponent):esc(r.name)}</b>
    <p class="when">${date(r.starts)} – ${end}</p>
    <div class="training-tags">${[r.region,r.level,r.format,r.games+' '+tr('games')].map(v=>`<span>${esc(v)}</span>`).join('')}</div>
    ${r.notes?empty(esc(r.notes)):''}</div>
    <div class="actions">
    ${state.signedIn && (!r.trial || r.trial.confirmed) ? action('preview',tr('View rosters'),r.id) : ''}
    ${dm(contact)}
    ${r.opponent?statusLabel('booked'):r.mine?statusLabel('your request'):r.interested?statusLabel('interested'):
      squads.length?`<form data-task="interested" class="inline"><input type="hidden" name="requestId" value="${r.id}">
      <select aria-label="${tr('Your squad')}" name="code">${options(squads)}</select><button class="primary">${tr('Interested')}</button></form>`:''}
    ${r.captain && r.starts>Date.now()/1000?action('remove',r.opponent?tr('Cancel training'):tr('Close'),r.id):''}</div></div>
    ${bookingTools(r)}
    ${(r.offers||[]).map(o=>`<div class="actions offer">${clan(o.tag)} ${dm(o.uid)}
      ${action('preview',tr('Compare rosters'),r.id,o.tag)}${action('accept',tr('Accept'),r.id,o.tag)}${action('reject',tr('Decline'),r.id,o.tag)}</div>`).join('')}</article>`;
}

function filterRequests() {
  const f = Object.fromEntries(new FormData(document.querySelector('#filters')));
  const upcoming = requests.filter(r=>!r.opponent && r.starts>Date.now()/1000);
  const filtered = upcoming.filter(r=>
    (!f.region||f.region===r.region) && (!f.from||r.starts>=Date.parse(f.from)/1000) &&
    (!f.until||r.starts<=Date.parse(f.until)/1000) && (!f.games||Number(f.games)===r.games) &&
    [r.name,r.tag,r.level,r.format].join(' ').toLowerCase().includes(f.search.trim().toLowerCase()));
  const invalid = f.from && f.until && f.from > f.until;
  const title = invalid ? tr('Check your time range') : upcoming.length ? tr('No matching requests') : tr('No open requests yet');
  const hint = invalid ? tr('Choose an end time after the start.') : upcoming.length
    ? tr('Try another server, time or game count.') : tr('New training requests from verified squads will appear here.');
  document.querySelector('#requestCount').textContent = filtered.length;
  document.querySelector('#filters button').disabled = !Object.values(f).some(Boolean);
  document.querySelector('#open').innerHTML = filtered.map(requestCard).join('') || `
    <div class="training-empty">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
        <rect x="3" y="5" width="18" height="16" rx="4"/><path d="M7 3v4m10-4v4M3 10h18m-12 5h6"/>
      </svg>
      <strong>${title}</strong><small>${hint}</small>
    </div>`;
}

async function training() {
  requests = (await api('training')).requests;
  const mine = requests.filter(r=>r.mine||r.opponent||r.interested);
  const form = `<details><summary>${tr('Post a training request')}</summary><form data-task="create">
    <label class="full">${tr('Squad')}<select name="code">${options(owned())}</select></label>
    <label>${tr('Start')} · ${tz}<input required type="datetime-local" name="starts"></label>
    <label>${tr('End')} · ${tz}<input required type="datetime-local" name="ends"></label>
    <label>${tr('Format')}<input name="format" required maxlength="40" value="7v7 · Tier X"></label>
    <label>${tr('Games')}<input name="games" type="number" min="1" max="40" value="10" required></label>
    <label class="full">${tr('Notes')}<input name="notes" maxlength="300" placeholder="${tr('Maps, rules or other preferences')}"></label>
    <div class="full"><button class="primary">${tr('Post request')}</button></div></form></details>`;
  const access = !sessionStorage.cw ? (state.oauth ? `<a href="${discordLoginUrl}">${tr('Sign in to post')}</a>` : `<small>${loginHelp}</small>`)
    : owned().length ? form : '';
  return (mine.length?`<section class="training-list"><h2>${tr('My trainings')}</h2>${mine.map(requestCard).join('')}</section>`:'')+
    `<section class="training-list">
      <div class="training-head">
        <div><h2>${tr('Open requests')} <span id="requestCount" aria-live="polite"></span></h2>
          <small>${tr('Verified squads')} · ${tr('Times in')} ${esc(tz)}</small></div>
        <div class="training-access">${access || `<small>${tr('Only verified captains can post.')}</small><a href="/clan-wars/my">${tr('Manage squad')}</a>`}</div>
      </div>
      <form id="filters">
        <label class="training-search">${tr('Clan, level or format')}<input name="search" type="search" placeholder="${tr('Search squads, Top 16, 7v7…')}" autocomplete="off"></label>
        <fieldset><legend>${tr('Server')}</legend><div class="servers">${['','EU','NA','ASIA'].map(region=>`
          <label><input type="radio" name="region" value="${region}" ${region?'':'checked'}><span>${region||tr('All')}</span></label>`).join('')}</div></fieldset>
        <label>${tr('Games')}<input type="number" name="games" min="1" max="40" placeholder="${tr('Any')}"></label>
        <label>${tr('From')}<input type="datetime-local" name="from"></label>
        <label>${tr('Until')}<input type="datetime-local" name="until"></label>
        <button type="reset">${tr('Reset')}</button>
      </form><div id="open"></div></section>`;
}

function bookingTools(r) {
  if (!r.opponent) return '';
  const now = Date.now()/1000;
  const code = r.mine ? r.tag : r.opponent;
  const p = r.proposal;
  const open = now < Math.min(r.starts + 900, r.ends);
  const ownTrials = r.trials.filter(t=>t.squad===code);
  const channel = r.room_id ? `<a class="contact" rel="noreferrer" target="_blank" href="https://discord.com/channels/${r.server_id}/${r.room_id}">${tr('Open training chat')} ↗</a>` : '';
  if (r.trial && !r.trial.confirmed) {
    return `<div class="actions"><strong>${tr('Trial invitation')} · ${esc(r.trial.squad)}</strong>
      ${open ? action('trialAccept',tr('Accept invite'),r.id)+action('trialLeave',tr('Decline'),r.id) : tr('Invitation expired')}</div>`;
  }
  let schedule = '';
  if (p && now < r.starts) {
    const proposer = state.me?.uid===p.uid;
    schedule = `<div class="offer"><p>${tr('Proposed time')} · ${date(p.start)} — ${date(p.end)}</p>
      ${r.captain ? (proposer?'':action('acceptTime',tr('Confirm new time'),r.id,p.id))+
        action('declineTime',proposer?tr('Withdraw proposal'):tr('Decline'),r.id,p.id):tr('Awaiting captain approval')}</div>`;
  } else if (r.captain && now < r.starts) {
    schedule = `<details><summary>${tr('Propose a new time')}</summary>
      <form data-task="propose"><input type="hidden" name="requestId" value="${r.id}">
      <label>${tr('Start')} · ${tz}<input required type="datetime-local" name="starts"></label>
      <label>${tr('End')} · ${tz}<input required type="datetime-local" name="ends"></label>
      <div class="full"><button>${tr('Send proposal')}</button></div></form></details>`;
  }
  const slots = r.trials.map(t=>`<div class="actions">${esc(t.squad)} · ${t.account}
    ${statusLabel(t.confirmed?'confirmed':'pending')}
    ${open && r.captain && t.squad===code ? action('trialRemove',tr('Remove'),r.id,t.account):''}</div>`).join('');
  const invite = r.captain && open && ownTrials.length<2 ? `<details><summary>${tr('Invite a trial player')} · ${ownTrials.length}/2</summary>
    <p>${tr('One training only. Use a verified')} ${r.region}${siteLanguage==='en'?' ':''}${tr('game ID. Invitations close 15 minutes after the start.')}</p>
    <form data-task="trialInvite"><input type="hidden" name="requestId" value="${r.id}">
    <label>${tr('Game account ID')}<input required inputmode="numeric" name="account" pattern="[0-9]{1,10}"></label>
    <div class="actions"><button>${tr('Invite via Discord')}</button></div></form></details>` : '';
  return `<div class="booking">${channel}${schedule}${slots}${invite}
      ${r.trial && open ? action('trialLeave',tr('Leave trial'),r.id):''}</div>`;
}
