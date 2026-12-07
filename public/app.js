const cards = [...document.querySelectorAll('[data-service]')];
const search = document.querySelector('#service-search');
function filterServices() {
  const query = search.value.trim().toLocaleLowerCase();
  let count = 0;
  for (const card of cards) {
    card.hidden = !card.dataset.keywords.toLocaleLowerCase().includes(query);
    if (!card.hidden) count++;
  }
  document.querySelector('#result-count').textContent = `${query ? '검색 결과' : '전체 서비스'} ${count}`;
  document.querySelector('#empty').hidden = count !== 0;
}
for (const card of cards) {
  const link = card.querySelector('.launch');
  const raw = window.DUKSAN_CONFIG?.[card.dataset.service];
  try {
    const url = new URL(raw);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new Error('Invalid destination');
    link.href = url.href;
    link.removeAttribute('aria-disabled');
    link.rel = 'noreferrer';
    card.querySelector('.destination').textContent = url.host;
  } catch {
    link.removeAttribute('href');
    link.setAttribute('aria-disabled', 'true');
    card.querySelector('.destination').textContent = raw ? '접속 주소 확인 필요' : '서비스 주소 설정 전';
  }
}
search.addEventListener('input', filterServices);
document.querySelector('.search').addEventListener('submit', event => {
  event.preventDefault(); filterServices();
  document.querySelector('#services').scrollIntoView({ behavior: 'smooth' });
});
document.querySelectorAll('[data-search]').forEach(button => button.addEventListener('click', () => {
  search.value = button.dataset.search; filterServices(); search.focus();
}));
document.querySelector('#reset').addEventListener('click', () => { search.value = ''; filterServices(); search.focus(); });
document.querySelectorAll('[data-focus]').forEach(link => link.addEventListener('click', () => {
  search.value = ''; filterServices();
  const card = cards.find(item => item.dataset.service === link.dataset.focus);
  card.tabIndex = -1; card.focus({ preventScroll: true });
}));
document.querySelector('#year').textContent = new Date().getFullYear();
