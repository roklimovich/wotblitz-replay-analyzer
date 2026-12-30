// The example has no access to the user's live session or export state.
if (location.pathname === '/') {
  const squads = [
    [
      ['AsterRook','Kranvagn',1.42,3210,1.71,86,74,504],
      ['Northlane','XM551 Sheridan',1.21,2760,1.29,81,68,682],
      ['PulseNine','Concept 1B',1.19,2710,1.14,78,67,520],
      ['Vanta','FV4005',1.12,2950,1,77,64,350],
      ['Ember','IS-7',1.06,2340,.86,75,63,495],
      ['Vector','T110E5',.99,2250,.71,76,59,411],
      ['Quartz','M48 Patton',.85,1980,.57,74,54,390]
    ], [
      ['IronVale','M-VI-Yoh',1.31,3090,1.43,84,72,430],
      ['Kairox','T110E5',1.08,2660,1,77,62,545],
      ['Sable','Object 268/4',1.02,2430,1,80,61,372],
      ['Mistral','TVP T 50/51',.96,2310,.86,73,60,388],
      ['Atlas','E 100',.85,2170,.71,76,57,341],
      ['Dusk','IS-4',.77,1920,.57,70,53,460],
      ['Orbit','T-62A',.73,1730,.43,71,55,556]
    ]
  ].map((team,side)=>team.map(([nickname,main_tank,BPR,ADR,KPR,AccH,AccP,assist],i)=>({
    account_id:'sample-'+side+'-'+i, nickname,main_tank,BPR,ADR,KPR,AccH,AccP,assist,battles:7
  })));
  const players = squads.flat();
  const supportMax = Math.max(...players.map(p=>p.assist));
  const content = document.getElementById('sampleContent');
  const graph = document.getElementById('plotGraph');
  const series = {
    BPR:[[.86,1.15,.99,1.25,1.09,1.18,1.32],[.99,.91,1.12,.84,1.03,.96,.87]],
    ADR:[[2030,2680,2310,3010,2650,2500,3020],[2410,2070,2730,2190,2580,1980,2350]]
  };
  let round = 6, metric = 'BPR', view = 0;
  graph.innerHTML = '<div class="plot-scale" aria-hidden="true"></div><svg aria-hidden="true" viewBox="0 0 600 160" preserveAspectRatio="none"></svg><div class="plot-ticks"></div><input type="range" min="1" max="7" value="7" aria-describedby="plotHint">';
  const slider = graph.querySelector('input');
  slider.addEventListener('pointermove',event=>{
    if (event.pointerType !== 'mouse' || event.buttons) return;
    const index = Math.round(event.offsetX / slider.clientWidth * 6);
    if (index === round) return;
    slider.value = index + 1;
    round = Number(slider.value) - 1;
    drawPlot();
  });
  slider.oninput = () => { round = Number(slider.value)-1; drawPlot(); };

  function drawPlot() {
    const data = series[metric];
    const low = metric === 'BPR' ? .6 : 1600;
    const high = metric === 'BPR' ? 1.4 : 3200;
    const x = i=>12+i*96;
    const y = v=>152-144*(v-low)/(high-low);
    const format = v=>v.toLocaleString(currentLang,metric==='BPR' ? {minimumFractionDigits:2} : {});
    const caption = tf('home.round',{n:round+1});
    set('plotRound',caption);
    set('plotOur',format(data[0][round]));
    set('plotEnemy',format(data[1][round]));
    slider.setAttribute('aria-label',t('home.example'));
    slider.setAttribute('aria-valuetext',caption+' · '+metric+' · '+data.map((d,i)=>t(i?'side.enemy':'side.our')+' '+format(d[round])).join(', '));
    graph.querySelector('.plot-ticks').innerHTML = data[0].map((_,i)=>i===round?'<b>'+(i+1)+'</b>':'<span>'+(i+1)+'</span>').join('');
    const levels = Array.from({length:5},(_,i)=>high-i*(high-low)/4);
    graph.querySelector('.plot-scale').innerHTML = levels.map(v=>
      `<span style="top:${y(v)/160*100}%">${format(v)}</span>`).join('');
    const grid = levels.map(v=>`<path d="M12 ${y(v)}H588" stroke="#393939"/>`).join('');
    graph.querySelector('svg').innerHTML = grid +
      `<path d="M${x(round)} 0V160" stroke="#777" stroke-dasharray="3 4"/>` +
      data.map((values,i)=>{
        const color = i?'#4b8ef5':'#ff5500';
        const path = values.map((v,j)=>(j?'L':'M')+x(j)+' '+y(v)).join(' ');
        return `<defs><linearGradient id="wash${i}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".24"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
          <path d="${path} V160 H12 Z" fill="url(#wash${i})"/>
          <path d="${path}" fill="none" stroke="${color}" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
          ${values.map((v,j)=>`<circle cx="${x(j)}" cy="${y(v)}" r="${j===round?6:3}" fill="${color}" stroke="${j===round?'white':'#121212'}" stroke-width="2"/>`).join('')}`;
      }).join('');
  }

  function renderSample() {
    if (view === 0) {
      content.innerHTML = '<div class="sample-columns">'+squads.map((team,i)=>
        `<div class="${i?'sample-enemy':''}"><div class="team-header"><strong>${t(i?'side.enemy':'side.our')}</strong>
        <strong>${avgF(team,'BPR')} BPR</strong></div><div class="ov-list">${team.map((p,j)=>ovRow(p,j+1,false)).join('')}</div></div>`
      ).join('')+'</div>';
    } else if (view === 1) {
      content.innerHTML = `<div class="sample-columns sample-charts">
        <section class="chart-box">
          <div class="sample-chart-head"><h3>${t('chart.averages')}</h3>${teamLegend()}</div>
          <div class="chart-data" id="sampleAverages"></div>
        </section>
        <section class="chart-box">
          <div class="sample-chart-head"><h3>${t('chart.topBpr')}</h3></div>
          <div class="chart-data" id="sampleTop"></div>
        </section>
      </div>`;
      drawGroupedBars('sampleAverages',['BPR','ADR','KPR','AccH','assist'].map(k=>({
        label:k==='AccH'?t('metric.accuracy'):k==='assist'?t('metric.support'):k,
        our:avgNum(squads[0],k),enemy:avgNum(squads[1],k),suffix:k==='AccH'?'%':''
      })), {showLegend:false});
      drawTopBars('sampleTop',bprAdrSort([...players]).slice(0,7).map(p=>({
        label:p.nickname,value:p.BPR,team:squads[0].includes(p)?'our':'enemy'
      })));
    } else {
      const scrollLeft = content.querySelector('.sample-table')?.scrollLeft || 0;
      const team = squads[view-2];
      content.innerHTML = `<div class="sample-table"><table><thead><tr>
        <th>${t('col.nickname')}</th><th>${t('col.main_tank','Tank')}</th><th>BPR</th><th>ADR</th><th>KPR</th><th>${t('metric.accuracy')}</th><th>${t('metric.support')}</th>
        </tr></thead><tbody>${team.map(p=>`<tr><td><button data-player-id="${p.account_id}">${esc(p.nickname)}</button></td>
        <td>${esc(p.main_tank)}</td><td>${bprBadge(p.BPR)}</td><td>${p.ADR}</td><td>${p.KPR}</td><td>${p.AccH}%</td><td>${p.assist}</td></tr>`).join('')}</tbody></table></div>`;
      content.firstElementChild.scrollLeft = scrollLeft;
    }
  }

  function bindSwitch(id,select) {
    const buttons = [...document.querySelectorAll('#'+id+' button')];
    buttons.forEach((button,index)=>button.onclick=()=>{
      buttons.forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
      select(index);
    });
  }
  function refreshMetric() {
    set('plotHint',t(metric==='BPR'?'home.bprHint':'home.adrHint'));
    drawPlot();
  }
  bindSwitch('plotMetrics',i=>{metric=i?'ADR':'BPR';refreshMetric();});
  bindSwitch('sampleViews',i=>{view=i;renderSample();});
  content.addEventListener('click',event=>{
    const button = event.target.closest('[data-player-id]');
    if (button) showPlayerDetails(players.find(p=>p.account_id===button.dataset.playerId),supportMax);
  });
  document.addEventListener('DOMContentLoaded',()=>{
    const refresh = ()=>{refreshMetric();renderSample();};
    document.getElementById('langSelect').addEventListener('change',refresh);
    refresh();
  });
  async function loadClanCount() {
    let data;
    try {
      const response = await fetch(API+'/api/clan-wars/leaderboard');
      if (!response.ok) return;
      data = await response.json();
    } catch { return; }
    if (!Array.isArray(data?.teams) || !data.teams.length) return;
    document.getElementById('globalClans').removeAttribute('data-i18n');
    animateStat('globalClans',data.teams.length);
  }
  loadClanCount();
}
