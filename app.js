"use strict";
const $=id=>document.getElementById(id);
const config=window.FOOD_CONFIG||{};
const configured=/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config.supabaseUrl||'') && !!String(config.supabaseAnonKey||'').trim() && !String(config.supabaseAnonKey||'').startsWith('YOUR_');
function createClient() {
  try {
    return configured && window.supabase ? window.supabase.createClient(config.supabaseUrl,config.supabaseAnonKey) : null;
  } catch (error) {
    console.error('Supabase 초기화 실패:', error);
    return null;
  }
}
let client = createClient();
let restaurants=[], history=[], mode='random', spinning=false, admin=false;
let wheelSettled = false;
let restaurantMenus = [];
let restaurantHours = null;
let loadState = 'loading';
let hoursFailed = false;
let loadGeneration = 0;
let spinTimer = null;
let authSubscribed = false;
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
const weeklyGroups = { weekdays: [1, 2, 3, 4, 5], weekend: [6, 0] };
const seoulClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

const favoritesKey = 'knu-food-favorites-v1';
const recentKey = 'knu-food-recent-v1';
const preferencesKey = 'knu-food-recommend-preferences-v1';

function writeStoredValue(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Browser storage can be blocked or full. Continue in memory.
  }
}

function readPreferences() {
  try {
    const value = JSON.parse(localStorage.getItem(preferencesKey) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
let openOnlyPreference = false;

function restorePreferences() {
  const saved = readPreferences();
  for (const id of ['category', 'budget', 'recommendScope']) {
    const control = $(id);
    if (typeof saved[id] === 'string' && Array.from(control.options).some(option => option.value === saved[id])) {
      control.value = saved[id];
    }
  }
  openOnlyPreference = saved.openOnly === true;
}

function savePreferences() {
  writeStoredValue(preferencesKey, {
    category: $('category').value,
    budget: $('budget').value,
    recommendScope: $('recommendScope').value,
    openOnly: openOnlyPreference
  });
}

function updateFilterSummary() {
  const category = $('category').value === 'all' ? '전체 음식' : $('category').value;
  const budget = $('budget').value === '999999' ? '예산 상관없음' : Number($('budget').value).toLocaleString('ko-KR') + '원 이하';
  const scope = $('recommendScope').value === 'favorites' ? '내 즐겨찾기만' : '전체 식당';
  $('filterSummary').textContent = [category, budget, scope, ...($('openOnly').checked ? ['영업 중'] : openOnlyPreference ? ['영업 중 조건 사용 불가'] : [])].join(' · ');
  $('scopeInfo').textContent = $('recommendScope').value === 'favorites'
    ? '즐겨찾기한 식당 중 음식 종류와 예산에 맞는 곳에서 추천합니다.'
    : '음식 종류와 예산에 맞는 전체 식당에서 추천합니다.';
}

function readStoredArray(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

let favorites = readStoredArray(favoritesKey);
let recentPicks = readStoredArray(recentKey);
let favoritesOnly = false;

const historyKey='knu-food-history-v2';
try{history=JSON.parse(localStorage.getItem(historyKey)||'[]');if(!Array.isArray(history))history=[]}catch{history=[]}
const colors=['#93c5fd','#fda4af','#fde68a','#86efac','#c4b5fd','#fdba74','#67e8f9','#f9a8d4'];
function validateMapUrl(value) {
  const input = String(value || '').trim();
  if (!input) return '';
  try {
    const url = new URL(input);
    const host = url.hostname.toLowerCase();
    const allowed = ['map.naver.com', 'm.map.naver.com', 'naver.me', 'maps.naver.com', 'map.kakao.com', 'place.map.kakao.com', 'kko.kakao.com'];
    if (url.protocol !== 'https:' || !allowed.includes(host) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
function restaurantMapUrl(restaurant) {
  return validateMapUrl(restaurant.map_url) ||
    `https://map.naver.com/p/search/${encodeURIComponent('경남대학교 ' + restaurant.name)}`;
}

function restaurantMapLabel(restaurant) {
  const url = validateMapUrl(restaurant.map_url);
  if (!url) return '네이버 지도에서 검색';
  const host = new URL(url).hostname;
  return host === 'kko.kakao.com' || host.endsWith('.kakao.com')
    ? '카카오맵에서 식당 보기'
    : '네이버 지도에서 식당 보기';
}

const campusWalkLinks = new Map([
  // 경남대학교 정문 → 미분당 마산점
  ['75d4f0c2-2d01-41a4-9316-ea46155c549f', 'https://naver.me/5dhLnVFG']
]);

function campusWalkLink(restaurant) {
  const url = campusWalkLinks.get(restaurant.id);
  return url
    ? `<a class="restaurant-map-link" href="${safe(url)}">🚶 경남대 정문에서 도보 길찾기</a>`
    : '';
}
const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const filtered = () => {
  const category = $('category').value;
  const budget = Number($('budget').value);

  return restaurants.filter(restaurant => {
    if (
      category !== 'all' &&
      restaurant.category !== category
    ) {
      return false;
    }

    const menus = restaurantMenus.filter(
      menu => menu.restaurant_id === restaurant.id
    );

    if (menus.length > 0) {
      return menus.some(menu => menu.price <= budget);
    }

    // 메뉴가 없는 식당은 기존 예상 가격 사용
    return restaurant.price <= budget;
  });
};
function matchingRestaurants(excludedId) {
  if (loadState !== 'ready') return [];
  const favoritesOnly = $('recommendScope').value === 'favorites';
  const now = $('openOnly').checked ? seoulTime() : null;
  return filtered().filter(restaurant =>
    restaurant.id !== excludedId && (!favoritesOnly || favorites.includes(restaurant.id)) &&
    (!now || hoursAt(restaurant.id, now).open)
  );
}

function eligible(excludedId) {
  const list = matchingRestaurants(excludedId);
  const fresh = list.filter(x => !history.includes(x.id));

  return fresh.length ? fresh : list;
}
function setStatus(message){$('adminStatus').textContent=message}
function updateAdmin(){ $('adminOnly').classList.toggle('hidden',!admin);$('logout').classList.toggle('hidden',!admin);$('login').classList.toggle('hidden',admin);$('email').classList.toggle('hidden',admin);$('password').classList.toggle('hidden',admin);render() }
async function checkAdmin(){if(!client){admin=false;setStatus('Supabase 설정이 필요합니다. README.md를 확인하세요.');updateAdmin();return}try{const {data:{user},error}=await client.auth.getUser();if(error && error.name!=='AuthSessionMissingError')throw error;if(!user){admin=false;setStatus('식당 목록은 누구나 볼 수 있습니다. 관리자만 로그인하여 수정할 수 있습니다.')}else{const {data,error:roleError}=await client.from('restaurant_admins').select('user_id').eq('user_id',user.id).maybeSingle();if(roleError)throw roleError;admin=!!data;setStatus(admin?'관리자 로그인됨 · 식당 및 메뉴 관리 가능':'로그인됨 · 관리자 권한 없음')} }catch(e){admin=false;setStatus('권한 확인 오류: '+e.message)}updateAdmin()}
// Read-only request timeouts prevent a stalled connection from looking like an empty catalog.
function withTimeout(promise, milliseconds = 15000) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('조회 시간 초과')), milliseconds); })
  ]).finally(() => clearTimeout(timer));
}

function updateDataNotice() {
  const notice = $('dataNotice');
  const retry = $('retryData');
  const warning = loadState === 'ready' && hoursFailed;
  notice.classList.toggle('hidden', loadState === 'ready' && !warning);
  notice.dataset.state = warning ? 'warning' : loadState;
  retry.classList.toggle('hidden', loadState !== 'error' && !warning);
  retry.disabled = spinning || loadState === 'loading';
  if (loadState === 'loading') {
    $('dataMessage').textContent = '식당 정보를 불러오는 중입니다.';
    $('dataDetail').textContent = '잠시만 기다려 주세요.';
  } else if (loadState === 'error') {
    $('dataMessage').textContent = '식당 정보를 불러오지 못했습니다.';
    $('dataDetail').textContent = '연결 상태를 확인하거나 다시 시도해 주세요. 아직 식당이 없는 상태와는 다릅니다.';
  } else if (warning) {
    $('dataMessage').textContent = '영업시간 정보를 불러오지 못했습니다.';
    $('dataDetail').textContent = '식당과 메뉴는 이용할 수 있지만 영업 중 필터는 잠시 사용할 수 없습니다.';
  }
}

function syncHoursFilter(now = seoulTime()) {
  const checkbox = $('openOnly');
  const knownCount = loadState === 'ready' && restaurantHours
    ? restaurants.filter(restaurant => hoursAt(restaurant.id, now).known).length
    : 0;
  const available = loadState === 'ready' && restaurantHours !== null && knownCount > 0;
  checkbox.disabled = !available || spinning;
  // A saved selection is restored only when today's actual schedule data is available.
  // Do not overwrite the saved preference during a temporary lookup failure.
  if (!spinning) checkbox.checked = available && openOnlyPreference;
  if (loadState !== 'ready') {
    $('hoursStatus').textContent = '';
  } else if (hoursFailed) {
    $('hoursStatus').textContent = '영업시간 조회 실패 · 다시 시도할 수 있습니다.';
  } else if (!knownCount) {
    $('hoursStatus').textContent = '오늘 영업시간이 등록된 식당이 없어 이 필터는 사용할 수 없습니다.';
  } else {
    const unknown = restaurants.length - knownCount;
    $('hoursStatus').textContent = unknown
      ? '오늘 영업시간 미확인 ' + unknown + '곳 · 영업 중 필터 사용 시 제외됩니다.'
      : '';
  }
  return knownCount;
}

function updateRecommendationState() {
  syncHoursFilter();
  updateFilterSummary();
  updateDataNotice();
  const matching = matchingRestaurants();
  $('candidateCount').textContent = loadState === 'loading' ? '추천 후보 확인 중'
    : loadState === 'error' ? '추천 후보 확인 불가'
    : '조건에 맞는 식당 ' + matching.length + '곳';
  $('candidateHint').textContent = loadState !== 'ready' ? ''
    : matching.length ? (openOnlyPreference && !$('openOnly').checked ? '영업시간 정보 부족으로 저장된 영업 중 조건은 적용되지 않았습니다.' : '')
    : restaurants.length === 0 ? '등록된 식당이 없습니다.'
    : $('openOnly').checked ? '현재 조건에 맞는 영업 중 식당이 없습니다. 추천 조건을 변경해 보세요.'
    : $('recommendScope').value === 'favorites' ? '즐겨찾기를 추가하거나 추천 조건을 변경해 보세요.'
    : '음식 종류 또는 예산을 변경해 보세요.';
  $('pick').disabled = spinning || loadState !== 'ready' || matching.length === 0;
  for (const id of ['randomTab', 'wheelTab', 'category', 'budget', 'recommendScope', 'resetHistory', 'resetFilters']) {
    $(id).disabled = spinning;
  }
}

function cancelSpin() {
  if (spinTimer !== null) clearTimeout(spinTimer);
  spinTimer = null;
  spinning = false;
  wheelSettled = false;
}

async function load() {
  const generation = ++loadGeneration;
  cancelSpin();
  loadState = 'loading';
  hoursFailed = false;
  $('result').classList.add('hidden');
  render();
  if (!client) client = createClient();
  try {
    if (!client) throw new Error('Supabase 연결 설정 또는 라이브러리 오류');
    const [restaurantResult, menus, hours] = await Promise.all([
      withTimeout(client.from('restaurants').select('id,name,category,price,map_url').order('name')),
      withTimeout(loadMenus()),
      withTimeout(loadHours()).then(data => ({ data, failed: false }), error => {
        console.warn('영업시간 조회 실패:', error);
        return { data: null, failed: true };
      })
    ]);
    if (restaurantResult.error) throw restaurantResult.error;
    if (generation !== loadGeneration) return false;
    restaurants = restaurantResult.data || [];
    restaurantMenus = menus;
    restaurantHours = hours.data;
    hoursFailed = hours.failed;
    loadState = 'ready';
    render();
    return true;
  } catch (error) {
    if (generation !== loadGeneration) return false;
    console.error('식당/메뉴 조회 실패:', error);
    // Never use a failed or stale menu lookup for a budget recommendation.
    restaurants = [];
    restaurantMenus = [];
    restaurantHours = null;
    loadState = 'error';
    render();
    return false;
  }
}

async function loadHours() {
  const schedules = new Map();
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from('restaurant_hours')
      .select('restaurant_id,weekday,special_date,periods').order('id')
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const row of data) {
      if (!schedules.has(row.restaurant_id)) schedules.set(row.restaurant_id, new Map());
      schedules.get(row.restaurant_id).set(row.special_date ?? row.weekday, row.periods);
    }
    if (data.length < pageSize) break;
  }
  return schedules;
}

function subscribeAuth() {
  if (!client || authSubscribed) return;
  authSubscribed = true;
  client.auth.onAuthStateChange(() => { setTimeout(checkAdmin, 0); });
}

async function retryData() {
  if (loadState === 'loading' || spinning) return;
  if (!client && !window.supabase) {
    // A missing CDN script can only be recovered by loading the page again.
    window.location.reload();
    return;
  }
  await load();
  subscribeAuth();
  await checkAdmin();
}

function seoulTime(date = new Date()) {
  const parts = Object.fromEntries(seoulClock.formatToParts(date).map(part => [part.type, part.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const calendar = new Date(`${today}T00:00:00Z`);
  const weekday = calendar.getUTCDay();
  calendar.setUTCDate(calendar.getUTCDate() - 1);
  return {
    today, weekday, yesterday: calendar.toISOString().slice(0, 10),
    minute: Number(parts.hour) * 60 + Number(parts.minute)
  };
}

function hoursAt(restaurantId, now) {
  const schedule = restaurantHours?.get(restaurantId);
  const exception = schedule?.get(now.today);
  const today = exception ?? schedule?.get(now.weekday);
  const yesterday = schedule?.get(now.yesterday) ?? schedule?.get((now.weekday + 6) % 7);
  const carry = exception === undefined
    ? (yesterday ?? []).filter(([, end]) => end > 1440).map(([, end]) => [0, end - 1440])
    : [];
  const periods = [...carry, ...(today ?? [])];
  return {
    periods,
    known: today !== undefined || carry.some(([start, end]) => now.minute >= start && now.minute < end),
    open: periods.some(([start, end]) => now.minute >= start && now.minute < end)
  };
}

function clockText(minutes) {
  const hours = String(Math.floor(minutes / 60) % 24).padStart(2, '0');
  return `${hours}:${String(minutes % 60).padStart(2, '0')}`;
}

function periodText(periods) {
  return periods.map(([start, end]) =>
    `${clockText(start)}–${end >= 1440 ? '다음 날 ' : ''}${clockText(end)}`
  ).join(' · ');
}

function visitStatus(periods, known, minute) {
  if (!known) return '영업시간 정보 없음';
  if (!periods.length) return '오늘 휴무';
  let closing = null;
  for (const [start, end] of periods) {
    if (closing !== null) {
      if (start > closing) break;
      closing = Math.max(closing, end);
    } else if (minute < start) {
      return start === periods[0][0]
        ? `영업 전 · ${clockText(start)} 시작`
        : `브레이크타임 · ${clockText(start)} 재개`;
    } else if (minute < end) {
      closing = end;
    }
  }
  if (closing === null) return '오늘 영업 종료';
  const when = closing >= 1440 ? `다음 날 ${clockText(closing)}` : clockText(closing);
  return `${closing - minute <= 30 ? '곧 마감' : '영업 중'} · ${when}까지`;
}

function hoursMarkup(restaurantId) {
  if (!restaurantHours) return '<p class="note restaurant-hours">영업시간 조회 불가</p>';
  const schedule = restaurantHours.get(restaurantId);
  const now = seoulTime();
  const { periods, known } = hoursAt(restaurantId, now);
  const nextDay = new Date(`${now.today}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const nextException = schedule?.has(nextDay.toISOString().slice(0, 10));
  const statusPeriods = nextException ? periods.map(([start, end]) => [start, Math.min(end, 1440)]) : periods;
  const today = !known ? '정보 없음' : periods.length ? periodText(periods) : '휴무';
  const weekly = [1, 2, 3, 4, 5, 6, 0].map(day => {
    const hours = schedule?.get(day);
    return `<li>${weekdays[day]} · ${hours?.length ? periodText(hours) : hours ? '휴무' : '미등록'}</li>`;
  }).join('');
  const exceptions = [...(schedule ?? [])]
    .filter(([key]) => typeof key === 'string' && key >= now.today)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, hours]) => `<li>${safe(key)} · ${hours.length ? periodText(hours) : '휴무'}</li>`).join('');
  return `<details class="restaurant-hours">
    <summary>🕒 ${visitStatus(statusPeriods, known, now.minute)}</summary>
    <p>오늘 ${today}</p>
    <p>주간 영업시간</p><ul>${weekly}</ul>
    ${exceptions ? `<p>공휴일·임시 일정</p><ul>${exceptions}</ul>` : ''}
  </details>`;
}
async function loadMenus() {
  const { data, error } = await client
    .from('restaurant_menus')
    .select('id,restaurant_id,name,price')
    .order('price', { ascending: true });

  if (error) throw error;
  return data || [];
}
function getRestaurantPrice(restaurant) {
  const menus = restaurantMenus.filter(
    m => m.restaurant_id === restaurant.id
  );

  if (menus.length === 0) {
    return Number(restaurant.price);
  }

  return Math.min(...menus.map(m => Number(m.price)));
}

function toggleFavorite(id) {
  if (favorites.includes(id)) {
    favorites = favorites.filter(x => x !== id);
  } else {
    favorites = [...favorites, id];
  }

  writeStoredValue(favoritesKey, favorites);
  render();
}

function renderRecent() {
  const el = $('recentList');
  el.replaceChildren();
  if (loadState !== 'ready') {
    el.textContent = '식당 정보를 불러온 뒤 최근 추천 기록을 표시합니다.';
    return;
  }

  const entries = recentPicks
    .map(id => restaurants.find(r => r.id === id))
    .filter(Boolean);

  if (!entries.length) {
    el.textContent = '아직 추천 기록이 없습니다.';
    return;
  }

  entries.forEach(x => {
    const row = document.createElement('div');
    row.className = 'recent-entry';

    const name = document.createElement('strong');
    name.textContent = x.name;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = '다시 보기';
    button.onclick = () => {
      if (spinning || loadState !== 'ready') return;
      show(x, false);
      $('result').scrollIntoView({ block: 'start', behavior: 'auto' });
    };

    row.append(name, button);
    el.append(row);
  });
}

function render() {
  const el = $('items');
  el.replaceChildren();
  updateRecommendationState();

  if (loadState !== 'ready') {
    $('count').textContent = loadState === 'loading' ? '불러오는 중' : '조회 실패';
    $('favoriteCount').textContent = '즐겨찾기 확인 대기';
    $('missingHoursOnly').closest('label').classList.add('hidden');
    const status = document.createElement('div');
    status.className = 'restaurant-empty';
    const message = document.createElement('p');
    message.textContent = loadState === 'loading' ? '식당 정보를 불러오는 중입니다.' : '식당 목록을 불러오지 못했습니다.';
    status.append(message);
    if (loadState === 'error') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'secondary';
      retry.textContent = '다시 시도';
      retry.onclick = retryData;
      status.append(retry);
    }
    el.append(status);
    renderRecent();
    drawWheel([]);
    return;
  }

const search = $('restaurantSearch').value.trim().toLowerCase();
const sort = $('restaurantSort').value;
const missingFilter = $('missingHoursOnly');
missingFilter.closest('label').classList.toggle('hidden', !admin || !restaurantHours);
if (!admin || !restaurantHours) missingFilter.checked = false;
const missingOnly = missingFilter.checked;

const visibleRestaurants = restaurants
  .filter(x =>
    x.name.toLowerCase().includes(search) &&
    (!favoritesOnly || favorites.includes(x.id)) &&
    (!missingOnly || !weekdays.some((_, day) => restaurantHours.get(x.id)?.has(day)))
  )
  .sort((a, b) => {
    if (sort === 'priceAsc') {
      return getRestaurantPrice(a) - getRestaurantPrice(b);
    }

    if (sort === 'priceDesc') {
      return getRestaurantPrice(b) - getRestaurantPrice(a);
    }

    return a.name.localeCompare(b.name, 'ko');
  });

// v2.2 3차: 검색 및 즐겨찾기 결과가 없을 때 안내
if (visibleRestaurants.length === 0) {
  const empty = document.createElement('div');
  empty.className = 'restaurant-empty';
  empty.setAttribute('role', 'status');

  const icon = document.createElement('div');
  icon.className = 'restaurant-empty-icon';
  icon.textContent = restaurants.length === 0 ? '🍽️' : '🔎';

  const title = document.createElement('strong');
  const description = document.createElement('p');
  if (restaurants.length === 0) {
    title.textContent = '아직 등록된 식당이 없어요';
    description.textContent = '식당이 등록되면 이곳에 목록이 표시됩니다.';
  } else if (missingOnly) {
    title.textContent = '조건에 맞는 영업시간 미등록 식당이 없어요';
    description.textContent = '주간 일정이 하나도 등록되지 않은 식당만 표시합니다.';
  } else if (search && favoritesOnly) {
    title.textContent = '검색 조건에 맞는 즐겨찾기가 없어요';
    description.textContent = '검색어를 바꾸거나 즐겨찾기 필터를 해제해 보세요.';
  } else if (search) {
    title.textContent = '검색 결과가 없어요';
    description.textContent = '식당 이름의 철자를 확인하거나 다른 검색어를 입력해 보세요.';
  } else {
    title.textContent = '즐겨찾기한 식당이 없어요';
    description.textContent = '하트(♡)를 눌러 자주 가는 식당을 저장해 보세요.';
  }
  empty.append(icon, title, description);

  if (search || favoritesOnly || missingOnly) {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'secondary restaurant-empty-reset';
    reset.textContent = '검색·필터 초기화';
    reset.onclick = () => {
      $('restaurantSearch').value = '';
      favoritesOnly = false;
      missingFilter.checked = false;
      render();
      $('restaurantSearch').focus();
    };
    empty.append(reset);
  }
  el.append(empty);
}

visibleRestaurants.forEach(x => {

    const row = document.createElement('div');
    row.className = 'item';

    const menus = restaurantMenus.filter(
      m => m.restaurant_id === x.id
    );

    const menuHtml = menus.length
      ? menus.map(m => `
          <div class="restaurant-menu-row">
            <span>${safe(m.name)}</span>
            <strong>${Number(m.price).toLocaleString('ko-KR')}원</strong>
          </div>
        `).join('')
      : '<small>등록된 메뉴가 없습니다.</small>';

    row.innerHTML = `
      <div class="restaurant-card-main">
        <div class="restaurant-card-heading">
          <strong class="restaurant-card-name">${safe(x.name)}</strong>
          <span class="restaurant-card-category">${safe(x.category)}</span>
        </div>
        <div class="restaurant-card-price">
          ${menus.length ? '메뉴 최저' : '예상 가격'}
          <strong>${getRestaurantPrice(x).toLocaleString('ko-KR')}원</strong>
        </div>
        ${hoursMarkup(x.id)}
        <div class="restaurant-card-actions">
          <details class="restaurant-menu-details">
            <summary>메뉴 보기 <span class="restaurant-menu-count">${menus.length}개</span></summary>
            <div class="restaurant-menu-list">${menuHtml}</div>
          </details>
          <a class="restaurant-map-link" href="${safe(restaurantMapUrl(x))}"
             target="_blank" rel="noopener noreferrer"
             aria-label="${safe(x.name)} ${restaurantMapLabel(x)}">${restaurantMapLabel(x)} ↗</a>
          ${campusWalkLink(x)}
        </div>
      </div>
    `;


const favoriteBtn = document.createElement('button');
favoriteBtn.type = 'button';
favoriteBtn.className = 'favorite-btn';

const isFavorite = favorites.includes(x.id);

favoriteBtn.textContent = isFavorite ? '♥' : '♡';
favoriteBtn.setAttribute('aria-pressed', String(isFavorite));
favoriteBtn.setAttribute(
  'aria-label',
  `${x.name} 즐겨찾기 ${isFavorite ? '해제' : '추가'}`
);

favoriteBtn.onclick = () => toggleFavorite(x.id);

row.append(favoriteBtn);

if (admin) {
  const manage = document.createElement('details');
  manage.className = 'restaurant-manage';
  
manage.addEventListener('toggle', () => {
  if (!manage.open) return;

  document.querySelectorAll('.restaurant-manage').forEach(other => {
    if (other !== manage) other.open = false;
  });
});

  const summary = document.createElement('summary');
  summary.textContent = '관리';
  summary.setAttribute('aria-label', `${x.name} 관리 메뉴 열기`);

  const menu = document.createElement('div');
  menu.className = 'restaurant-manage-menu';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.textContent = '✏️ 식당 정보 수정';
  editBtn.onclick = () => {
    manage.open = false;
    openRestaurantEditor(x);
  };

  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.textContent = '🍽️ 메뉴 관리';
  menuBtn.onclick = () => {
    manage.open = false;
    openMenuEditor(x);
  };

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.textContent = '🗑️ 식당 삭제';
  deleteBtn.className = 'danger-action';

  deleteBtn.onclick = async () => {
    manage.open = false;

    if (!confirm(
      `${x.name} 식당과 등록된 메뉴를 모두 삭제할까요?`
    )) return;

    deleteBtn.disabled = true;

    const { error } = await client
      .from('restaurants')
      .delete()
      .eq('id', x.id);

    if (error) {
      alert('삭제 실패: ' + error.message);
      deleteBtn.disabled = false;
    } else {
      await load();
    }
  };

  const hoursBtn = document.createElement('button');
  hoursBtn.type = 'button';
  hoursBtn.textContent = '🕒 영업시간 관리';
  hoursBtn.disabled = !restaurantHours;
  hoursBtn.onclick = () => {
    manage.open = false;
    openHoursEditor(x);
  };

  menu.append(editBtn, menuBtn, hoursBtn, deleteBtn);
  manage.append(summary, menu);
  row.append(manage);
}

    el.append(row);
  });

$('count').textContent = `(${visibleRestaurants.length}/${restaurants.length}곳)`;

$('favoriteCount').textContent =
  `즐겨찾기 ${favorites.filter(id => restaurants.some(r => r.id === id)).length}곳`;

$('favoritesOnly').textContent =
  favoritesOnly ? '♥ 즐겨찾기만 보는 중' : '♡ 즐겨찾기만 보기';

$('favoritesOnly').setAttribute(
  'aria-pressed',
  String(favoritesOnly)
);

renderRecent();
if (!wheelSettled) drawWheel();

}
function drawWheel(list = matchingRestaurants()) {
  if (spinning) return;

  wheelSettled = false;
  $('wheelInfo').textContent = loadState !== 'ready' ? '식당 정보를 확인하고 있습니다.'
    : list.length ? '룰렛을 돌려 오늘의 식당을 정해보세요.' : '조건에 맞는 식당이 없습니다.';
  const wheel = $('wheel');
  wheel.style.transition = 'none';
  wheel.style.transform = 'rotate(0deg)';
  wheel.style.background = list.length
    ? `conic-gradient(${list.map((x, i) => `${colors[i % colors.length]} ${i * 360 / list.length}deg ${(i + 1) * 360 / list.length}deg`).join(',')})`
    : '#e2e8f0';
  wheel.replaceChildren();
  const candidates = $('wheelCandidates');
  candidates.replaceChildren();
  // Keep full names legible when the segments are too narrow for labels.
  const showCandidateList = list.length > 12;
  $('wheelCandidatePanel').classList.toggle('hidden', mode !== 'wheel' || !showCandidateList);

  list.forEach((restaurant, index) => {
    if (showCandidateList) {
      const item = document.createElement('li');
      item.textContent = restaurant.name;
      item.style.borderColor = colors[index % colors.length];
      candidates.append(item);
      return;
    }
    const label = document.createElement('span');
    label.className = 'wheel-label';
    label.style.transform = `rotate(${(index + .5) * 360 / list.length - 90}deg) translate(36px,-50%)`;
    label.textContent = restaurant.name;
    wheel.append(label);
  });

  // Apply the reset before restoring the spin transition.
  wheel.getBoundingClientRect();
  wheel.style.transition = '';
}
function show(x, saveHistory = true) {
  if (loadState !== 'ready' || spinning) return;
  const result = $('result');
  const restoreRerollFocus = document.activeElement?.id === 'reroll';
  result.classList.remove('hidden');

  const budget = Number($('budget').value);
  const allMenus = restaurantMenus.filter(
    menu => menu.restaurant_id === x.id
  );
  const affordableMenus = allMenus.filter(
    menu => Number(menu.price) <= budget
  );

  const isFavorite = favorites.includes(x.id);
  const price = getRestaurantPrice(x).toLocaleString('ko-KR');

  const menuHtml = allMenus.length
    ? `
      <div class="result-menus">
        <div class="result-section-title">예산에 맞는 메뉴</div>
        ${
          affordableMenus.length
            ? affordableMenus.map(menu => `
              <div class="result-menu-row">
                <span>${safe(menu.name)}</span>
                <span>${Number(menu.price).toLocaleString('ko-KR')}원</span>
              </div>
            `).join('')
            : '<p class="note">예산에 맞는 메뉴가 없습니다.</p>'
        }
      </div>
    `
    : '<p class="note">등록된 메뉴가 없어 예상 가격을 표시합니다.</p>';

  result.innerHTML = `
    <div class="result-top">
      <span class="result-label">오늘의 추천</span>
      <button
        type="button"
        id="resultFavorite"
        class="result-favorite"
        aria-pressed="${isFavorite}"
        aria-label="${safe(x.name)} 즐겨찾기 ${isFavorite ? '해제' : '추가'}"
      >${isFavorite ? '♥' : '♡'}</button>
    </div>

    <div class="result-name">${safe(x.name)}</div>

    <div class="result-meta">
      <span class="result-category">${safe(x.category)}</span>
      <span>${allMenus.length ? '메뉴 최저' : '예상'} ${price}원</span>
    </div>

    ${menuHtml}
    ${hoursMarkup(x.id)}

    <div class="result-reroll">
      <button type="button" id="reroll" class="secondary">다른 식당 추천받기</button>
      <p id="rerollStatus" class="note" role="status"></p>
    </div>
    <a
      href="${safe(restaurantMapUrl(x))}"
      target="_blank"
      rel="noopener noreferrer"
    >${restaurantMapLabel(x)} ↗</a>
    ${campusWalkLink(x)}
  `;

  $('reroll').onclick = () => pick(x.id);
  if (restoreRerollFocus) $('reroll').focus({ preventScroll: true });

  $('resultFavorite').onclick = () => {
    toggleFavorite(x.id);
    show(x, false);
  };

  if (!saveHistory) return;

  recentPicks = [
    x.id,
    ...recentPicks.filter(id => id !== x.id)
  ].slice(0, 10);

  writeStoredValue(recentKey, recentPicks);

  renderRecent();

  history = [
    ...history.filter(id => id !== x.id),
    x.id
  ].slice(-Math.max(1, restaurants.length));

  writeStoredValue(historyKey, history);
}
function pick(excludedId) {
  if (spinning || loadState !== 'ready') return;
  updateRecommendationState();
  const list = mode === 'wheel' ? matchingRestaurants(excludedId) : eligible(excludedId);
  if (mode === 'wheel' && !list.length && excludedId === undefined) drawWheel([]);
  if (!list.length) {
    if (excludedId !== undefined) {
      $('rerollStatus').textContent = '현재 조건에 맞는 다른 식당이 없습니다.';
      return;
    }
    $('result').classList.remove('hidden');
    $('result').textContent = $('openOnly').checked
      ? '현재 영업 중인 것으로 등록된 식당 중 조건에 맞는 곳이 없습니다.'
      : $('recommendScope').value === 'favorites'
      ? '조건에 맞는 즐겨찾기 식당이 없습니다. 식당을 즐겨찾기에 추가하거나 음식 종류·예산을 변경해 주세요.'
      : '조건에 맞는 식당이 없습니다. 음식 종류·예산을 변경해 주세요.';
    return;
  }

  if (mode === 'random') {
    show(list[Math.floor(Math.random() * list.length)]);
    drawWheel();
    return;
  }

  const index = Math.floor(Math.random() * list.length);
  const winner = list[index];
  const rotation = 2160 - (index + .5) * 360 / list.length;
  drawWheel(list);

  spinning = true;
  updateRecommendationState();
  const reroll = $('reroll');
  if (reroll) reroll.setAttribute('aria-disabled', 'true');
  if ($('resultFavorite')) $('resultFavorite').disabled = true;
  $('wheel').style.transform = `rotate(${rotation}deg)`;
  $('wheelInfo').textContent = '두근두근...';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  spinTimer = setTimeout(() => {
    spinTimer = null;
    spinning = false;
    wheelSettled = true;
    show(winner);
    $('wheelInfo').textContent = `🎉 ${winner.name}!`;
    updateRecommendationState();
  }, reducedMotion ? 0 : 4100);
}
function setMode(next){if(spinning)return;mode=next;$('randomTab').setAttribute('aria-pressed',String(mode==='random'));$('wheelTab').setAttribute('aria-pressed',String(mode==='wheel'));$('randomTab').classList.toggle('active',mode==='random');$('wheelTab').classList.toggle('active',mode==='wheel');$('randomPanel').classList.toggle('hidden',mode!=='random');$('wheelPanel').classList.toggle('hidden',mode!=='wheel');$('pick').textContent=mode==='random'?'랜덤 추천하기':'룰렛 돌리기';$('result').classList.add('hidden');updateRecommendationState();drawWheel()}
$('randomTab').onclick = () => setMode('random');
$('wheelTab').onclick = () => setMode('wheel');
$('pick').onclick = () => pick();

function changeRecommendationConditions() {
  if (spinning) return;
  savePreferences();
  $('result').classList.add('hidden');
  updateRecommendationState();
  drawWheel();
}
$('category').onchange = changeRecommendationConditions;
$('budget').onchange = changeRecommendationConditions;
$('recommendScope').onchange = changeRecommendationConditions;
$('openOnly').onchange = () => {
  openOnlyPreference = $('openOnly').checked;
  changeRecommendationConditions();
};
$('resetFilters').onclick = () => {
  if (spinning) return;
  $('category').value = 'all';
  $('budget').value = '999999';
  $('recommendScope').value = 'all';
  openOnlyPreference = false;
  changeRecommendationConditions();
};
$('toggleFilters').onclick = () => {
  const collapsed = $('filterCard').classList.toggle('is-collapsed');
  $('toggleFilters').setAttribute('aria-expanded', String(!collapsed));
  $('toggleFilters').textContent = collapsed ? '조건 변경' : '접기';
};
$('retryData').onclick = retryData;
$('resetHistory').onclick = () => {
  if (spinning) return;
  history = [];
  writeStoredValue(historyKey, history);
  $('result').classList.add('hidden');
  updateRecommendationState();
  drawWheel();
};
$('login').onclick=async()=>{if(!client)return alert('Supabase 연결 설정을 먼저 완료하세요.');const email=$('email').value.trim(),password=$('password').value;if(!email||!password)return alert('이메일과 비밀번호를 입력하세요.');$('login').disabled=true;const {error}=await client.auth.signInWithPassword({email,password});$('password').value='';$('login').disabled=false;if(error)return alert('로그인 실패: '+error.message);await checkAdmin()};
/* 관리자 비밀번호 입력 후 Enter로 로그인 */
$('password').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    $('login').click();
  }
});
$('logout').onclick=async()=>{if(!client)return;const {error}=await client.auth.signOut();if(error)return alert(error.message);await checkAdmin()};
$('addForm').onsubmit = async e => {
  e.preventDefault();
  if (!client || !admin) return;
  const name = $('name').value.trim();
  const price = Number($('price').value);
  const mapUrl = validateMapUrl($('newMapUrl').value);
  if (!name || name.length > 60 || !Number.isInteger(price) || price <= 0 || price > 1000000) {
    return alert('이름과 가격을 확인하세요.');
  }
  if (mapUrl === null) return alert('네이버 지도 또는 카카오맵의 HTTPS 주소를 입력하세요.');
  const btn = $('addForm').querySelector('[type=submit]');
  btn.disabled = true;
  const { error } = await client.from('restaurants').insert({
    name, category: $('newCategory').value, price, map_url: mapUrl || null
  });
  btn.disabled = false;
  if (error) return alert('추가 실패: ' + error.message);
  $('addForm').reset();
  await load();
};

function openEditor(title, html) {
  if (!admin || !client) return;

  $('editorTitle').textContent = title;
  $('editorContent').innerHTML = html;
  $('editorOverlay').classList.remove('hidden');
}

function closeEditor() {
  $('editorOverlay').classList.add('hidden');
  $('editorContent').replaceChildren();
}

$('editorClose').onclick = closeEditor;

$('editorOverlay').onclick = e => {
  if (e.target === $('editorOverlay')) closeEditor();
};

function validPrice(value, allowZero = false) {
  const n = Number(value);
  return value.trim() !== '' &&
    Number.isInteger(n) &&
    n >= (allowZero ? 0 : 1) &&
    n <= 1000000;
}

function openHoursEditor(restaurant) {
  if (!admin || !restaurantHours) return;
  openEditor(`${restaurant.name} 영업시간`, `
    <form id="hoursForm">
      <div class="editor-field">
        <label for="hoursDay">일정 선택</label>
        <select id="hoursDay">
          ${[1, 2, 3, 4, 5, 6, 0].map(day => `<option value="${day}">${weekdays[day]}요일</option>`).join('')}
          <option value="date">공휴일·임시 일정</option>
        </select>
      </div>
      <div class="editor-field hidden" id="hoursDateField">
        <label for="hoursDate">예외 날짜</label>
        <input type="date" id="hoursDate">
        <p class="note">이 날짜에는 주간 일정 대신 예외 일정을 사용합니다.</p>
      </div>
      <div class="editor-field">
        <label for="hoursState">영업 상태</label>
        <select id="hoursState">
          <option value="unknown">미등록 또는 기존 일정 적용</option>
          <option value="closed">휴무</option>
          <option value="open">영업</option>
        </select>
      </div>
      <div id="hoursOpenFields" class="hidden">
        <div id="hoursPeriods"></div>
        <button type="button" id="hoursAdd" class="secondary">+ 시간 구간 추가</button>
        <p class="note">브레이크타임 전후에는 구간을 따로 등록하세요. 종료가 다음 날이면 해당 항목을 선택하세요.</p>
      </div>
      <div class="editor-field" id="hoursApplyField">
        <label for="hoursApplyTo">저장할 요일</label>
        <select id="hoursApplyTo">
          <option value="single">선택한 요일만</option>
          <option value="weekdays">평일 전체 (월–금)</option>
          <option value="weekend">주말 전체 (토–일)</option>
        </select>
        <p class="note">예를 들어 월요일 일정을 불러온 뒤 ‘평일 전체’를 선택하면 같은 일정이 월–금에 저장됩니다.</p>
      </div>
      <p class="note" id="hoursEditStatus" role="status"></p>
      <div class="editor-actions"><button type="submit" class="primary">선택한 일정 저장</button></div>
    </form>
  `);

  const form = $('hoursForm');
  const day = $('hoursDay');
  const date = $('hoursDate');
  const state = $('hoursState');
  const rows = $('hoursPeriods');
  const add = $('hoursAdd');
  const status = $('hoursEditStatus');
  const applyTo = $('hoursApplyTo');
  const selectedKey = () => day.value === 'date' ? date.value : Number(day.value);

  function addPeriod([start, end] = [660, 1260]) {
    const row = document.createElement('div');
    row.className = 'hours-period editor-field';
    row.innerHTML = `
      <label>시작 <input type="time" data-start value="${clockText(start)}" required></label>
      <label>종료 <input type="time" data-end value="${clockText(end)}" required></label>
      <label><input type="checkbox" data-overnight ${end >= 1440 ? 'checked' : ''}> 다음 날 종료</label>
      <button type="button" class="muted">구간 삭제</button>`;
    row.querySelector('button').onclick = () => {
      row.remove();
      add.disabled = false;
    };
    rows.append(row);
    add.disabled = rows.children.length >= 8;
  }

  function updateState() {
    const open = state.value === 'open';
    const bulkAllowed = day.value !== 'date' && state.value !== 'unknown';
    $('hoursApplyField').classList.toggle('hidden', !bulkAllowed);
    applyTo.disabled = !bulkAllowed;
    if (!bulkAllowed) applyTo.value = 'single';
    $('hoursOpenFields').classList.toggle('hidden', !open);
    if (open && !rows.children.length) addPeriod();
    rows.querySelectorAll('input').forEach(input => { input.disabled = !open; });
  }

  function loadSelection() {
    const isDate = day.value === 'date';
    $('hoursDateField').classList.toggle('hidden', !isDate);
    date.required = isDate;
    applyTo.value = 'single';
    const periods = restaurantHours?.get(restaurant.id)?.get(selectedKey());
    rows.replaceChildren();
    add.disabled = false;
    state.value = periods?.length ? 'open' : periods ? 'closed' : 'unknown';
    periods?.forEach(addPeriod);
    status.textContent = '';
    updateState();
  }

  date.value = seoulTime().today;
  day.onchange = date.onchange = loadSelection;
  state.onchange = updateState;
  add.onclick = () => addPeriod();
  loadSelection();

  form.onsubmit = async event => {
    event.preventDefault();
    if (!admin) return;
    const key = selectedKey();
    const keyColumn = typeof key === 'string' ? 'special_date' : 'weekday';
    const unset = state.value === 'unknown';
    const group = !applyTo.disabled ? weeklyGroups[applyTo.value] : undefined;
    const keys = group ?? [key];
    const minutes = input => {
      const [hour, minute] = input.value.split(':').map(Number);
      return hour * 60 + minute;
    };
    const periods = state.value === 'open' ? Array.from(rows.children, row => [
      minutes(row.querySelector('[data-start]')),
      minutes(row.querySelector('[data-end]')) + (row.querySelector('[data-overnight]').checked ? 1440 : 0)
    ]).sort(([a], [b]) => a - b) : [];
    if (state.value === 'open' && (!periods.length || periods.some(([start, end], index) =>
      !(end > start && end <= start + 1440) || (index > 0 && start < periods[index - 1][1])
    ))) {
      status.textContent = '종료 시각, 다음 날 여부, 시간 구간이 겹치는지 확인해 주세요.';
      return;
    }
    if (group && !confirm(
      `${group.map(weekday => weekdays[weekday] + '요일').join(', ')}에 ${periods.length ? periodText(periods) : '휴무'} 일정을 저장할까요? 해당 요일의 기존 일정은 덮어씁니다.`
    )) return;
    const controls = Array.from(form.elements).filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    status.textContent = '저장 중…';
    try {
      const table = client.from('restaurant_hours');
      const { error } = unset
        ? await table.delete().eq('restaurant_id', restaurant.id).eq(keyColumn, key)
        : await table.upsert(keys.map(target => ({ restaurant_id: restaurant.id, [keyColumn]: target, periods })),
          { onConflict: `restaurant_id,${keyColumn}` });
      if (error) throw error;
      const schedule = restaurantHours.get(restaurant.id) ?? new Map();
      if (unset) schedule.delete(key);
      else keys.forEach(target => schedule.set(target, periods));
      restaurantHours.set(restaurant.id, schedule);
      cancelSpin();
      $('result').classList.add('hidden');
      render();
      if (!spinning) drawWheel();
      status.textContent = group ? `${group.length}개 요일에 저장했습니다.` : '저장했습니다.';
    } catch (error) {
      status.textContent = `저장 실패: ${error.message}`;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
}

function openRestaurantEditor(restaurant) {
  openEditor('식당 정보 수정', `
    <form id="editRestaurantForm">
      <div class="editor-field">
        <label for="editRestaurantName">식당 이름</label>
        <input id="editRestaurantName" maxlength="60" required
               value="${safe(restaurant.name)}">
      </div>

      <div class="editor-field">
        <label for="editRestaurantCategory">음식 종류</label>
        <select id="editRestaurantCategory">
          ${['한식','중식','일식','양식','분식','기타'].map(c =>
            `<option value="${c}" ${c === restaurant.category ? 'selected' : ''}>${c}</option>`
          ).join('')}
        </select>
      </div>

      <div class="editor-field">
        <label for="editRestaurantPrice">예상 가격 (원)</label>
        <input id="editRestaurantPrice" type="number"
               min="1" max="1000000" required
               value="${restaurant.price}">
      </div>

       <div class="editor-field">
         <label for="editRestaurantMapUrl">지도 주소 (선택)</label>
         <input id="editRestaurantMapUrl" type="url" maxlength="2000"
                placeholder="https://map.naver.com/..."
                value="${safe(restaurant.map_url || '')}">
         <p class="note">네이버 지도 또는 카카오맵의 장소 공유 링크를 입력하세요.</p>
       </div>

      <div class="editor-actions">
        <button class="primary" type="submit">변경사항 저장</button>
      </div>
    </form>
  `);

  $('editRestaurantForm').onsubmit = async e => {
    e.preventDefault();

    const name = $('editRestaurantName').value.trim();
    const category = $('editRestaurantCategory').value;
    const priceInput = $('editRestaurantPrice').value;
    const mapUrl = validateMapUrl($('editRestaurantMapUrl').value);

    if (mapUrl === null) {
      alert('네이버 지도 또는 카카오맵의 HTTPS 주소를 입력하세요.');
      return;
    }
    if (!name || name.length > 60 || !validPrice(priceInput)) {
      alert('식당 이름과 가격을 확인해 주세요.');
      return;
    }

    const btn = e.currentTarget.querySelector('[type=submit]');
    btn.disabled = true;

    const { error } = await client
      .from('restaurants')
      .update({ name, category, price: Number(priceInput), map_url: mapUrl || null })
      .eq('id', restaurant.id);

    if (error) {
      alert('수정 실패: ' + error.message);
      btn.disabled = false;
      return;
    }

    closeEditor();
    await load();
  };
}

function openMenuEditor(restaurant) {
  if (!admin || !client) return;

  const menus = restaurantMenus.filter(
    m => m.restaurant_id === restaurant.id
  );

  openEditor(`${restaurant.name} 메뉴 관리`, `
    <div id="editorMenuList">
      ${menus.length ? menus.map(m => `
        <div class="editor-menu">
          <div>
            <strong>${safe(m.name)}</strong>
            <small class="editor-menu-price">
              ${Number(m.price).toLocaleString('ko-KR')}원
            </small>
          </div>
          <div class="editor-menu-actions">
            <button type="button" class="secondary"
                    data-action="edit" data-id="${m.id}">수정</button>
            <button type="button" class="muted"
                    data-action="delete" data-id="${m.id}">삭제</button>
          </div>
        </div>
      `).join('') : '<p class="note">등록된 메뉴가 없습니다.</p>'}
    </div>

    <h3 class="editor-add-heading">+ 새 메뉴 추가</h3>

    <form id="addMenuForm">
      <div class="editor-field">
        <label for="menuName">메뉴 이름</label>
        <input id="menuName" maxlength="80" required
               placeholder="예: 김치찌개">
      </div>

      <div class="editor-field">
        <label for="menuPrice">가격 (원)</label>
        <input id="menuPrice" type="number" min="0"
               max="1000000" required placeholder="예: 9000">
      </div>

      <div class="editor-actions">
        <button type="submit" class="primary">메뉴 추가</button>
      </div>
    </form>
  `);

  $('addMenuForm').onsubmit = async e => {
    e.preventDefault();

    const name = $('menuName').value.trim();
    const priceInput = $('menuPrice').value;

    if (!name || name.length > 80 || !validPrice(priceInput, true)) {
      alert('메뉴 이름과 가격을 확인해 주세요.');
      return;
    }

    const btn = e.currentTarget.querySelector('[type=submit]');
    btn.disabled = true;

    const { error } = await client
      .from('restaurant_menus')
      .insert({
        restaurant_id: restaurant.id,
        name,
        price: Number(priceInput)
      });

    if (error) {
      alert('메뉴 추가 실패: ' + error.message);
      btn.disabled = false;
      return;
    }

    if (await load()) openMenuEditor(restaurant);
    else closeEditor();
  };

  $('editorMenuList').onclick = async e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;

    const menu = menus.find(m => m.id === btn.dataset.id);
    if (!menu) return;

    if (btn.dataset.action === 'edit') {
      openMenuItemEditor(restaurant, menu);
      return;
    }

    if (btn.dataset.action === 'delete') {
      if (!confirm(`${menu.name} 메뉴를 삭제할까요?`)) return;

      btn.disabled = true;

      const { error } = await client
        .from('restaurant_menus')
        .delete()
        .eq('id', menu.id)
        .eq('restaurant_id', restaurant.id);

      if (error) {
        alert('삭제 실패: ' + error.message);
        btn.disabled = false;
        return;
      }

      if (await load()) openMenuEditor(restaurant);
      else closeEditor();
    }
  };
}

function openMenuItemEditor(restaurant, menu) {
  openEditor(`${menu.name} 수정`, `
    <form id="editMenuForm">
      <div class="editor-field">
        <label for="editMenuName">메뉴 이름</label>
        <input id="editMenuName" maxlength="80" required
               value="${safe(menu.name)}">
      </div>

      <div class="editor-field">
        <label for="editMenuPrice">가격 (원)</label>
        <input id="editMenuPrice" type="number" min="0"
               max="1000000" required value="${menu.price}">
      </div>

      <div class="editor-actions">
        <button type="button" id="backToMenus" class="muted">
          메뉴 목록
        </button>
        <button type="submit" class="primary">
          변경사항 저장
        </button>
      </div>
    </form>
  `);

  $('backToMenus').onclick = () => openMenuEditor(restaurant);

  $('editMenuForm').onsubmit = async e => {
    e.preventDefault();

    const name = $('editMenuName').value.trim();
    const priceInput = $('editMenuPrice').value;

    if (!name || name.length > 80 || !validPrice(priceInput, true)) {
      alert('메뉴 이름과 가격을 확인해 주세요.');
      return;
    }

    const btn = e.currentTarget.querySelector('[type=submit]');
    btn.disabled = true;

    const { error } = await client
      .from('restaurant_menus')
      .update({ name, price: Number(priceInput) })
      .eq('id', menu.id)
      .eq('restaurant_id', restaurant.id);

    if (error) {
      alert('수정 실패: ' + error.message);
      btn.disabled = false;
      return;
    }

    if (await load()) openMenuEditor(restaurant);
    else closeEditor();
  };
}
$('restaurantSearch').addEventListener('input', render);
$('restaurantSort').addEventListener('change', render);

$('favoritesOnly').onclick = () => {
  favoritesOnly = !favoritesOnly;
  render();
};
$('missingHoursOnly').onchange = render;

$('clearRecent').onclick = () => {
  if (!confirm('최근 추천 기록을 모두 삭제할까요?')) return;

  recentPicks = [];
  writeStoredValue(recentKey, recentPicks);
  renderRecent();
};

// Refresh time-dependent candidate availability without closing expanded restaurant cards.
function refreshTimeDependentCandidates() {
  if (loadState !== 'ready' || spinning) return;
  const before = $('openOnly').checked;
  const previousCount = $('candidateCount').textContent;
  updateRecommendationState();
  if (before !== $('openOnly').checked) { $('result').classList.add('hidden'); drawWheel(); }
  else if (!wheelSettled && ($('openOnly').checked || previousCount !== $('candidateCount').textContent)) drawWheel();
}
restorePreferences();
updateRecommendationState();
(async () => {
  await load();
  subscribeAuth();
  await checkAdmin();
})();
setInterval(refreshTimeDependentCandidates, 60000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshTimeDependentCandidates();
});
