'use strict';
const content = document.querySelector('#content');
const notice = document.querySelector('#notice');
const auth = document.querySelector('#auth');
const route = location.pathname;
const page = route.split('/')[2] || 'training';
const loginHelp = 'Run /blitzscrim in Discord and open your private sign-in link within five minutes.';
const date = seconds => new Date(seconds * 1000).toLocaleString(undefined, {dateStyle:'medium',timeStyle:'short'});
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const clan = name => `<a href="/clan-wars/team/${encodeURIComponent(name)}">[${esc(name)}]</a>`;
const empty = text => `<p>${text}</p>`;
const table = (heads, rows) => `<div class="scroll"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

async function api(path, body) {
  const headers = {};
  if (sessionStorage.cw && path !== 'login') headers.Authorization = 'Bearer ' + sessionStorage.cw;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/clan-wars/' + path, {headers, method: body ? 'POST' : 'GET', body:JSON.stringify(body)});
  const data = await res.json();
  if (res.status === 401) {
    sessionStorage.removeItem('cw');
    auth.textContent = 'Sign in';
    if (!body && headers.Authorization) return api(path);
  }
  if (!res.ok) throw new Error(data.error || 'Could not load Clan Wars.');
  return data;
}

function series(rows) {
  return rows.map(m=>`<div class="line"><div>${clan(m.a)} &nbsp; <a href="/clan-wars/match/${m.id}" aria-label="View match statistics"><b>${m.wins} : ${m.losses}</b></a> &nbsp; ${clan(m.b)}
    <br><small>${m.rated===false?"Under review · ":""}${date(m.played)}</small></div>
    ${m.withdraw ? `<button data-action="withdraw" data-id="${m.id}">Withdraw</button>` : ''}</div>`).join('') || empty('No results yet.');
}

function players(rows) {
  return rows.length ? table(
    ['Player','Games','BPR','ADR','KPR','Assist','Blocked','Hit %','Pen %','Main tank'],
    rows.map(p=>[esc(p.nickname),p.battles,p.BPR,p.ADR,p.KPR,p.assist,p.blocked,p.AccH,p.AccP,esc(p.main_tank)])) : empty('No recorded games.');
}

async function render() {
  state = await api('squads');
  document.querySelector('main nav a[href="/clan-wars/admin"]').hidden = !state.admin;
  auth.textContent = sessionStorage.cw ? 'Sign out' : 'Sign in';
  if (page === 'my') content.innerHTML = myTeam();
  if (page === 'admin') content.innerHTML = adminPage();
  if (page === 'teams') content.innerHTML = state.teams.filter(t=>t.status==='verified').map(t=>roster(t)).join('') || empty('No verified squads yet.');
  if (page === 'training') {
    content.innerHTML = await training();
    filterRequests();
  }
  if (page === 'leaderboard') {
    const data = await api('leaderboard');
    content.innerHTML = `<div class="columns"><section><h2>Clan standings</h2>
      ${data.teams.length ? table(['Clan','Series','W','D','L','Games W–L'],
        data.teams.map(t=>[clan(t.clan),t.series,t.won,t.drawn,t.lost,t.wins+'–'+t.losses])) : empty('Submit a training to start the standings.')}
      </section><section><h2>Recent results</h2>${series(data.matches)}</section></div>`;
  }
  if (page === 'submit') {
    const own = sessionStorage.cw ? series((await api('matches?mine=1')).matches) : empty(loginHelp);
    content.innerHTML = `<div class="columns"><section><h2>Submit a training</h2><ol>
      <li>Link your game account in <a class="contact" href="/clan-wars/my">My team</a>.</li>
      <li>Run <code>/submit-training</code> in Discord. DM the bot up to 40 replays from the last 48 hours.</li>
      <li>Choose your training or enter both clan tags for manual review. Check the sides and score, then press <strong>Send result</strong>.</li></ol>
      <p>BlitzScrim deletes replay files after parsing. Discord retains attachments according to its own settings.</p></section>
      <section><h2>My results</h2><p>Withdraw a result within 24 hours to correct it.</p>${own}</section></div>`;
  }
  if (page === 'team') {
    const data = await api('teams/' + encodeURIComponent(route.split('/').pop()));
    document.querySelector('h1').textContent = '['+data.clan+']';
    content.innerHTML = `<section><h2>Player statistics</h2>${players(data.players)}</section>
      <div class="columns"><section><h2>Match history</h2>${series(data.matches)}</section>
      <section><h2>Map performance</h2>${table(['Mode / map ID','Games','Wins','Win rate'],data.maps.map(m=>
        [m.map_id,m.games,m.wins,(100*m.wins/m.games).toFixed(1)+'%']))}</section></div>`;
  }
  if (page === 'match') {
    const m = await api('matches/' + encodeURIComponent(route.split('/').pop()));
    document.querySelector('h1').textContent = `[${m.a}] ${m.wins} : ${m.losses} [${m.b}]`;
    content.innerHTML = `${m.rated?"":empty("Under review · "+esc(m.review))}<section><h2>Battles</h2>${table(['Start','Mode / map ID','Duration','Winner'],
      m.games.map(g=>[date(g.played),g.map,g.duration ? Math.round(g.duration)+' s' : '—',clan(g.winner)]))}</section>
      <section><h2>${clan(m.a)}</h2>${players(m.playersA)}</section>
      <section><h2>${clan(m.b)}</h2>${players(m.playersB)}</section>`;
  }
}

async function run(fn, button) {
  notice.textContent = '';
  if (button) button.disabled = true;
  try { await fn(); await render(); }
  catch (e) {
    if (content.textContent === 'Loading…') content.textContent = '';
    notice.textContent = e.message;
    notice.scrollIntoView({block:"center"});
  } finally { if (button) button.disabled = false; }
}

auth.onclick = () => {
  if (sessionStorage.cw) { sessionStorage.removeItem('cw'); location.reload(); }
  else if (state.oauth) location.assign('/api/clan-wars/discord');
  else notice.textContent = loginHelp;
};
content.oninput = e => { if (e.target.form?.id==='filters') filterRequests(); };
content.onsubmit = async e => {
  e.preventDefault();
  const form = e.target;
  const task = form.dataset.task;
  if (!task) return;
  const data = Object.fromEntries(new FormData(form));
  if (task==='lookup') {
    const found = document.querySelector('#found');
    found.textContent = 'Searching…';
    try {
      const results = await api('lookup',data);
      found.textContent = results.players.length ? '' : 'No matches.';
      for (const p of results.players) {
        const button = document.createElement('button');
        button.textContent = p.nickname+' · '+p.account;
        button.onclick = ()=>{
          const claim = document.querySelector('form[data-task=claim]');
          if (claim) {
            for (const key of ['account','nickname','region']) claim.elements[key].value = key==='region'?data.region:p[key];
          } else {
            for (const field of document.querySelectorAll('details[open] textarea[name=accounts]')) {
              if (!field.value.split(/[,\s]+/).includes(String(p.account))) field.value += ', '+p.account;
            }
          }
        };
        found.append(button);
      }
    } catch (error) {found.textContent = error.message;}
    return;
  }
  if (['create','propose'].includes(task)) {
    for (const k of ['starts','ends']) data[k] = Date.parse(data[k])/1000;
  }
  const endpoint = ['create','interested','propose','trialInvite'].includes(task)?'training':'squads';
  run(()=>api(endpoint,{...data,action:task}),e.submitter);
};
content.onclick = e => {
  const {action,id,code} = e.target.dataset;
  if (!action) return;
  if (!sessionStorage.cw) {notice.textContent=loginHelp;return;}
  if (['remove','withdraw','inactive','void','link','decline','accept','rate'].includes(action) &&
      !confirm('Confirm '+action+' · '+(code||id)+'?')) return;
  if (['trialAccept','trialLeave','trialRemove','acceptTime','declineTime'].includes(action)) {
    if (['trialLeave','trialRemove'].includes(action) && !confirm('Remove this trial player?')) return;
    return run(()=>api('training',{action,requestId:id,proposal:code,account:code}),e.target);
  }
  if (action==='withdraw') return run(()=>api('matches',{matchId:id}),e.target);
  if (['remove','accept','reject'].includes(action))
    return run(()=>api('training',{action,requestId:id,code}),e.target);
  let body = {action};
  if (['link','deny'].includes(action)) Object.assign(body,state.claims.find(c=>c.uid===id));
  else if (['rate','void'].includes(action)) body.matchId = id;
  else {
    body.code = id;
    body.revision = state.teams.find(t=>t.code===id).revision;
    if (action==='rejectTeam') {
      body.action='reject';
      body.reason = prompt('Reason for rejection');
      if (body.reason===null) return;
    }
  }
  run(()=>api('squads',body),e.target);
};
document.querySelector(`nav a[href="/clan-wars/${['team','match'].includes(page) ? 'leaderboard' : page}"]`).setAttribute('aria-current','page');
run(async ()=>{
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get('code');
  if (code) {
    history.replaceState(null,'',route);
    sessionStorage.cw = (await api('login',{code})).token;
  }
});
