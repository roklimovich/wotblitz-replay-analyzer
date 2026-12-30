'use strict';
const siteLanguage = ['fr','ru'].includes(localStorage.getItem('blitzscrim.lang'))
  ? localStorage.getItem('blitzscrim.lang') : 'en';
const languageIndex = ['fr','ru'].indexOf(siteLanguage);
function tr(key) {
  return typeof cwTranslations !== 'undefined' && Object.hasOwn(cwTranslations,key)
    ? cwTranslations[key][languageIndex] ?? key : key;
}
{
  const picker = document.getElementById('langSelect');
  document.documentElement.lang = siteLanguage;
  picker.value = siteLanguage;
  picker.onchange = () => {
    localStorage.setItem('blitzscrim.lang',picker.value);
    location.reload();
  };
  if (siteLanguage !== 'en') {
    // Only the static guide and privacy copy contains trusted inline markup.
    for (const el of document.querySelectorAll('[data-fr][data-ru]')) {
      el.innerHTML = el.dataset[siteLanguage];
    }
    const nav = {
      Home:['Accueil','Главная'], Analyze:['Analyse','Анализ'],
      Privacy:['Confidentialité','Конфиденциальность'],
      'Analyze replays':['Analyser les replays','Анализировать реплеи'],
      Language:['Langue','Язык'], Main:['Principal','Главное меню']
    };
    picker.setAttribute('aria-label',nav.Language[languageIndex]);
    document.querySelector('.topnav').setAttribute('aria-label',nav.Main[languageIndex]);
    for (const el of document.querySelectorAll('.nav-tab,.open-analyzer span,#accountMenu > *,#auth,main nav a,#content')) {
      const key = el.textContent.trim();
      el.textContent = nav[key]?.[languageIndex] ?? tr(key);
    }
  }
}
