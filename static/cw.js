'use strict';
const content = document.querySelector('#content');
const notice = document.querySelector('#notice');
const auth = document.querySelector('#auth');
const wgCallback = location.pathname.startsWith('/clan-wars/wg/');
const route = wgCallback ? '/clan-wars/my' : location.pathname;
const page = route.split('/')[2] || 'training';
const loginHelp = tr('Run /blitzscrim in Discord and open your private sign-in link within five minutes.');
const date = seconds => new Date(seconds * 1000).toLocaleString(siteLanguage, {dateStyle:'medium',timeStyle:'short'});
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const clan = name => `<a href="/clan-wars/team/${encodeURIComponent(name)}">[${esc(name)}]</a>`;
const empty = text => `<p>${text}</p>`;
const table = (heads, rows) => `<div class="scroll"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

async function api(path, body, signal) {
  const headers = {};
  if (sessionStorage.cw && path !== 'login') headers.Authorization = 'Bearer ' + sessionStorage.cw;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/clan-wars/' + path, {headers, signal, method: body ? 'POST' : 'GET', body:JSON.stringify(body)});
  const source = path.split('?')[0];
  if (!res.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`Clan Wars API returned an unexpected response (${source}, HTTP ${res.status}). Check the server and reload.`);
  }
  const data = await res.json().catch(()=>null);
  if (!data || typeof data !== 'object') throw new Error(`Invalid API response (${source}, HTTP ${res.status}).`);
  if (res.status === 401) {
    sessionStorage.removeItem('cw');
    showAccount({});
    if (!body && headers.Authorization) return api(path);
  }
  if (!res.ok) throw new Error(`${tr(data.error) || tr('Could not load Clan Wars.')} (${source}, ${data.code || res.status})`);
  return data;
}

function matchLink(m,label) {
  return m.expires_at <= Date.now()/1000 ? `<span title="${tr('Report expired')}">${label}</span>`
    : `<a href="/clan-wars/match/${m.id}" aria-label="${tr('View match statistics')}">${label}</a>`;
}

function series(rows) {
  return rows.map(m=>`<div class="line"><div>${clan(m.a)} &nbsp; ${matchLink(m,`<b>${m.wins} : ${m.losses}</b>`)} &nbsp; ${clan(m.b)}
    <br><small>${m.rated===false?tr('Under review')+' · ':""}${date(m.played)}</small></div>
    ${m.withdraw ? `<button data-action="withdraw" data-id="${m.id}">${tr('Withdraw')}</button>` : ''}</div>`).join('') || empty(tr('No results yet.'));
}

function players(rows) {
  return rows.length ? table(
    [tr('Player'),tr('Games'),'BPR','ADR','KPR',tr('Assist'),tr('Blocked'),tr('Hit %'),tr('Pen %'),tr('Main tank')],
    rows.map(p=>[esc(p.nickname),p.battles,p.BPR,p.ADR,p.KPR,p.assist,p.blocked,p.AccH,p.AccP,esc(p.main_tank)])) : empty(tr('No recorded games.'));
}

async function render() {
  state = {teams:[], ...await api('session')};
  showAccount(state);
  if (page === 'teams' || (state.signedIn && ['my','admin','training'].includes(page))) {
    Object.assign(state, await api('squads'));
  }
  if (page === 'my') {
    content.innerHTML = myTeam();
    content.querySelectorAll('.player-search').forEach(bindPlayerSearch);
    fillPlayerNames(content);
  }
  if (page === 'admin') {
    content.innerHTML = adminPage();
    if (state.admin) {fillPlayerNames(content);bindLinkedAccounts();}
  }
  if (page === 'teams') {
    content.innerHTML = state.teams.filter(t=>t.status==='verified').map(t=>roster(t)).join('') || empty(tr('No verified squads yet.'));
    if (state.signedIn) fillPlayerNames(content);
  }
  if (page === 'training') {
    content.innerHTML = await training();
    document.querySelector('#filters').onreset = () => setTimeout(filterRequests, 0);
    filterRequests();
  }
  if (page === 'leaderboard') {
    const data = await api('leaderboard');
    content.innerHTML = `<div class="columns"><section><h2>${tr('Clan standings')}</h2>
      ${data.teams.length ? table([tr('Clan'),tr('Series'),tr('W'),tr('D'),tr('L'),'Games W–L'],
        data.teams.map(t=>[clan(t.clan),t.series,t.won,t.drawn,t.lost,t.wins+'–'+t.losses])) : empty(tr('Submit a training to start the standings.'))}
      </section><section><h2>${tr('Recent results')}</h2>${series(data.matches)}</section></div>`;
  }
  if (page === 'submit') {
    const own = sessionStorage.cw ? series((await api('matches?mine=1')).matches) : empty(loginHelp);
    content.innerHTML = `<div class="columns"><section><h2>${tr('Submit a training')}</h2><ol>
      <li>${tr('Link your game account in')} <a class="contact" href="/clan-wars/my">${tr('My team')}</a>.</li>
      <li>${tr('Run')} <code>/submit-training</code> ${tr('in Discord. DM the bot up to 40 replays from the last 48 hours.')}</li>
      <li>${tr('Choose your training or enter both clan tags for manual review. Check the sides and score, then press')} <strong>${tr('Send result')}</strong>.</li></ol>
      <p>${tr('BlitzScrim deletes replay files after parsing. Discord retains attachments according to its own settings.')}</p></section>
      <section><h2>${tr('My results')}</h2><p>${tr('Withdraw a result within 24 hours to correct it.')}</p>${own}</section></div>`;
  }
  if (page === 'team') {
    const data = await api('teams/' + encodeURIComponent(route.split('/').pop()));
    document.querySelector('h1').textContent = '['+data.clan+']';
    content.innerHTML = `<section><h2>${tr('Player statistics')}</h2>${players(data.players)}</section>
      <div class="columns"><section><h2>${tr('Match history')}</h2>${series(data.matches)}</section>
      <section><h2>${tr('Map performance')}</h2>${table([tr('Mode / map ID'),tr('Games'),tr('Wins'),tr('Win rate')],data.maps.map(m=>
        [m.map_id,m.games,m.wins,(100*m.wins/m.games).toFixed(1)+'%']))}</section></div>`;
  }
  if (page === 'match') {
    const m = await api('matches/' + encodeURIComponent(route.split('/').pop()));
    if (m.expires_at) {
      const expire = () => {
        if (Date.now() < m.expires_at*1000) return;
        content.innerHTML = empty(tr('This report expired after 24 hours.'));
        document.querySelector('h1').textContent = 'Clan Wars';
      };
      setTimeout(expire, Math.max(0,m.expires_at*1000-Date.now())+100);
      window.addEventListener('pageshow',expire);
    }
    document.querySelector('h1').textContent = `[${m.a}] ${m.wins} : ${m.losses} [${m.b}]`;
    content.innerHTML = `${m.rated?"":empty(tr('Under review')+' · '+esc(m.review))}<section><h2>${tr('Battles')}</h2>${table([tr('Start'),tr('Mode / map ID'),tr('Duration'),tr('Winner')],
      m.games.map(g=>[date(g.played),g.map,g.duration ? Math.round(g.duration)+' s' : '—',g.winner==='Draw'?tr('Draw'):clan(g.winner)]))}</section>
      <section><h2>${clan(m.a)}</h2>${players(m.playersA)}</section>
      <section><h2>${clan(m.b)}</h2>${players(m.playersB)}</section>`;
  }
}

async function run(fn, button) {
  notice.textContent = '';
  if (button) button.disabled = true;
  try { await fn(); await render(); }
  catch (e) {
    if (content.textContent === tr('Loading…')) content.textContent = '';
    notice.textContent = e.message;
    notice.scrollIntoView({block:"center"});
  } finally { if (button) button.disabled = false; }
}

const accountMenu = document.querySelector('#accountMenu');
function showAccount(session) {
  auth.replaceChildren();
  const label = document.createElement('span');
  label.textContent = session.signedIn ? session.username || tr('Account') : tr('Sign in');
  auth.append(label);
  accountMenu.hidden = true;
  document.querySelector('#adminLink').hidden = !session.signedIn || !session.admin;
  if (session.signedIn) auth.setAttribute('aria-expanded','false');
  else auth.removeAttribute('aria-expanded');
}
function toggleAccount(open) {
  accountMenu.hidden = !open;
  auth.setAttribute('aria-expanded', String(open));
}
auth.onclick = () => {
  if (auth.hasAttribute('aria-expanded')) toggleAccount(accountMenu.hidden);
  else if (state.oauth !== false) location.assign(discordLoginUrl);
  else notice.textContent = loginHelp;
};
document.querySelector('#signOut').onclick = () => {
  sessionStorage.removeItem('cw');
  location.replace('/clan-wars/training');
};
for (const event of ['click','focusin']) document.addEventListener(event, e => {
  if (!accountMenu.hidden && !auth.parentElement.contains(e.target)) toggleAccount(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !accountMenu.hidden) {
    toggleAccount(false);
    auth.focus();
  }
});

function bindLinkedAccounts() {
  const box = document.querySelector('#linked');
  const input = document.querySelector('#linkSearch');
  let timer, pending;
  async function load() {
    const controller = new AbortController();
    pending = controller;
    box.textContent = tr('Loading accounts…');
    try {
      const data = await api('links?q='+encodeURIComponent(input.value.trim()),undefined,controller.signal);
      if (controller.signal.aborted) return;
      box.innerHTML = data.links.map(link=>`<details>
        <summary>${playerName(link.region,link.account)} · ${esc(link.region)} · Discord ${esc(link.uid)}</summary>
        <form data-task="relink">
          <input type="hidden" name="uid" value="${esc(link.uid)}">
          <input type="hidden" name="previous" value="${link.account}">
          <label>${tr('New server')}<select name="region">${regions}</select></label>
          <label>${tr('New game ID')}<input name="account" required inputmode="numeric" pattern="[0-9]{1,10}"></label>
          <output class="full" aria-live="polite"></output>
          <div class="actions full">${dm(link.uid)}<button class="primary">${tr('Change account')}</button></div>
        </form></details>`).join('') || empty(tr('No linked accounts found.'));
      fillPlayerNames(box);
      box.querySelectorAll('form').forEach((form,i)=>{
        const {region,account} = form.elements;
        const preview = form.querySelector('output');
        region.value = data.links[i].region;
        let lookupTimer;
        form.oninput = () => {
          clearTimeout(lookupTimer);
          preview.textContent = '';
          if (!account.validity.valid) return;
          const id = account.value;
          const server = region.value;
          lookupTimer = setTimeout(async () => {
            const data = await api('players',{region:server,accounts:[id]}).catch(()=>null);
            if (account.value === id && region.value === server) {
              preview.textContent = data?.names[id] || tr('Nickname unavailable. Check the ID before saving.');
            }
          },350);
        };
      });
      if (data.more) box.insertAdjacentHTML('beforeend',empty(tr('Showing the first 50. Narrow the search to see more.')));
    } catch (error) {
      if (!controller.signal.aborted) box.textContent = error.message;
    }
  }
  input.oninput = () => {
    pending?.abort();
    clearTimeout(timer);
    box.replaceChildren();
    timer = setTimeout(load,250);
  };
  load();
}

const wgNames = new Map();
async function fillPlayerNames(root) {
  const groups = new Map();
  for (const el of root.querySelectorAll('.wg-name')) {
    const {server,account} = el.dataset;
    const key = server+':'+account;
    const cached = wgNames.get(key);
    el.textContent = sessionStorage.getItem('wg:'+key) || tr('Loading…');
    if (cached) {el.textContent = cached+' ';continue;}
    if (!groups.has(server)) groups.set(server,new Map());
    const group = groups.get(server);
    if (!group.has(account)) group.set(account,[]);
    group.get(account).push(el);
  }
  for (const [region,group] of groups) {
    const ids = [...group.keys()];
    while (ids.length && root.isConnected) {
      const accounts = ids.splice(0,50);
      try {
        const {names} = await api('players',{region,accounts});
        for (const id of accounts) {
          if (!names[id]) {
            for (const el of group.get(id)) if (el.textContent===tr('Loading…')) el.textContent=tr('Unknown player');
            continue;
          }
          sessionStorage.setItem('wg:'+region+':'+id,names[id]);
          wgNames.set(region+':'+id,names[id]);
          for (const el of group.get(id)) el.textContent = names[id]+' ';
        }
      } catch {
        for (const els of group.values()) for (const el of els) {
          if (el.textContent===tr('Loading…')) el.textContent=tr('Nickname unavailable');
          el.title=tr('Wargaming lookup unavailable');
        }
        break;
      }
    }
  }
}

function confirmLink(data) {
  return confirm(`${tr('Replace')} #${data.previous} ${tr('with')} ${data.region} #${data.account} ${tr('for Discord')} ${data.uid}?
${tr('Affected squads will need review. Captain squads become inactive.')}`);
}

function bindPlayerSearch(editor) {
  const nickname = editor.querySelector('input[type=search]');
  const found = editor.querySelector('.found');
  const list = editor.querySelector('.members');
  const region = state.me.region;
  let timer, pending;
  function refresh() {
    const total = list.children.length;
    editor.querySelector('.roster-head small').textContent =
      total+'/12 '+tr('members')+' · '+list.querySelectorAll('option[value=trial]:checked').length+' '+tr('trial');
    [...list.children].forEach((row,i)=>{
      row.querySelector('[data-move=up]').disabled = !i;
      row.querySelector('[data-move=down]').disabled = i===total-1;
    });
    editor.closest('form').querySelector('.primary').disabled = total<7;
  }
  refresh();
  list.onchange = refresh;
  list.onclick = e => {
    const row = e.target.closest('li');
    if (!row) return;
    switch(e.target.dataset.move) {
      case 'up': row.previousElementSibling.before(row);break;
      case 'down': row.nextElementSibling.after(row);break;
      case 'remove': row.remove();break;
      default:return;
    }
    refresh();
    if (row.isConnected) e.target.focus();
  };
  function reset() {
    clearTimeout(timer);
    pending?.abort();
    found.replaceChildren();
  }
  function add(player) {
    reset();
    if (list.querySelector(`li[data-id="${player.account}"]`)) {
      found.textContent=tr('Already on this roster.');return;
    }
    if (list.children.length>=12) {found.textContent=tr('Remove a player before adding another.');return;}
    wgNames.set(region+':'+player.account, player.nickname);
    sessionStorage.setItem('wg:'+region+':'+player.account,player.nickname);
    list.insertAdjacentHTML('beforeend',memberRow(player.account));
    list.lastElementChild.querySelector('.wg-name').textContent=player.nickname+' ';
    refresh();
    nickname.value='';
    nickname.focus();
  }
  nickname.oninput = () => {
    reset();
    const query = nickname.value.trim();
    if (query.length<3) return;
    const controller = new AbortController();
    pending = controller;
    timer = setTimeout(async () => {
      found.textContent = tr('Searching…');
      try {
        const id = /^#?([1-9][0-9]{0,9})$/.exec(query)?.[1];
        const byId = id ? await api('players',{region,accounts:[id]},controller.signal) : null;
        const players = byId?.names[id] ? [{account:Number(id),nickname:byId.names[id]}]
          : (await api('lookup',{nickname:query,region},controller.signal)).players;
        if (controller.signal.aborted || !editor.isConnected) return;
        found.textContent = players.length ? '' : tr('No matches in this region.');
        for (const player of players) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = player.nickname;
          const detail = document.createElement('small');
          detail.textContent = '#'+player.account;
          button.append(detail);
          button.onclick = ()=>add(player);
          found.append(button);
        }
      } catch (error) {
        if (!controller.signal.aborted) found.textContent = error.message;
      }
    },350);
  };
  nickname.onkeydown = e => {
    if (e.key==='Escape') reset();
    if (['Enter','ArrowDown'].includes(e.key)) {
      e.preventDefault();
      found.querySelector('button')?.focus();
    }
  };
}
content.oninput = e => { if (e.target.form?.id==='filters') filterRequests(); };
content.onsubmit = async e => {
  e.preventDefault();
  const form = e.target;
  const task = form.dataset.task;
  if (!task) return;
  const data = Object.fromEntries(new FormData(form));
  if (task==='save') {
    const members = [...form.querySelectorAll('.members li')];
    data.accounts = members.map(row=>row.dataset.id).join(',');
    data.trial_accounts = members.filter(row=>row.querySelector('select')?.value==='trial').map(row=>Number(row.dataset.id));
  }
  if (task==='relink' && !confirmLink(data)) return;
  if (task==='wg') {
    e.submitter.disabled = true;
    try {
      const {url,challenge,nonce} = await api('wg/start',data);
      sessionStorage.wgLogin = JSON.stringify({nonce,challenge});
      location.assign(url);
    } catch (error) {
      notice.textContent = error.message;
      e.submitter.disabled = false;
    }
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
  if (action==='preview') return rosterPreview(requests.find(r=>r.id===id),code,e.target);
  if (!sessionStorage.cw) {notice.textContent=loginHelp;return;}
  if (['remove','withdraw','inactive','void','decline','accept','rate'].includes(action) &&
      !confirm(tr('Confirm')+' '+e.target.textContent+' · '+(code||id)+'?')) return;
  if (['trialAccept','trialLeave','trialRemove','acceptTime','declineTime'].includes(action)) {
    if (['trialLeave','trialRemove'].includes(action) && !confirm(tr('Remove this trial player?'))) return;
    return run(()=>api('training',{action,requestId:id,proposal:code,account:code}),e.target);
  }
  if (action==='withdraw') return run(()=>api('matches',{matchId:id}),e.target);
  if (['remove','accept','reject'].includes(action))
    return run(()=>api('training',{action,requestId:id,code}),e.target);
  let body = {action};
  if (['rate','void'].includes(action)) body.matchId = id;
  else {
    body.code = id;
    body.revision = state.teams.find(t=>t.code===id).revision;
    if (action==='rejectTeam') {
      body.action='reject';
      body.reason = prompt(tr('Reason for rejection'));
      if (body.reason===null) return;
    }
  }
  run(()=>api('squads',body),e.target);
};
document.querySelector(`${page==="admin"?"#accountMenu":"main nav"} a[href="/clan-wars/${['team','match'].includes(page) ? 'leaderboard' : page}"]`).setAttribute('aria-current','page');
run(async ()=>{
  if (wgCallback) {
    const params = new URLSearchParams(location.search);
    const nonce = location.pathname.split('/').pop();
    history.replaceState(null,'',route);
    const login = JSON.parse(sessionStorage.wgLogin || 'null');
    sessionStorage.removeItem('wgLogin');
    if (!login || login.nonce !== nonce || params.get('status') !== 'ok' || !params.get('access_token')) {
      notice.textContent = tr('Wargaming sign-in cancelled or expired. Please try again.');
      return;
    }
    try {
      const player = await api('wg/verify',{...login, token:params.get('access_token')});
      sessionStorage.setItem('wg:'+player.region+':'+player.account, player.nickname);
      notice.textContent = tr('Verified')+' ' + player.nickname;
    } catch (error) { notice.textContent = error.message; }
    return;
  }
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get('code');
  if (code) {
    history.replaceState(null,'',route);
    sessionStorage.cw = (await api('login',{code})).token;
  }
});
