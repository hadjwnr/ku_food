// Dependency-free integration tests for the actual app script with a small DOM and a mock Supabase client.
// No live credentials, network calls, or database writes are used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const prefsKey = 'knu-food-recommend-preferences-v1';

const restaurants = [
  {id:'a',name:'한식당',category:'한식',price:12000,map_url:null},
  {id:'b',name:'분식당',category:'분식',price:6000,map_url:'https://naver.me/test'},
  {id:'c',name:'두번째 한식당',category:'한식',price:9000,map_url:null}
];
const menus = [
  {id:'m1',restaurant_id:'a',name:'제육',price:7000},
  {id:'m2',restaurant_id:'a',name:'정식',price:13000},
  {id:'m3',restaurant_id:'c',name:'백반',price:9000}
];
const hours = Array.from({ length: 7 }, (_, weekday) => [
  {restaurant_id:'a',weekday,special_date:null,periods:[[0,1440]]},
  {restaurant_id:'b',weekday,special_date:null,periods:[]}
]).flat();

function mockApp({ storage = {}, failures = {}, empty = false, missingHours = false, storageBlocked = false, delay = null } = {}) {
  const elements = new Map();
  const stored = new Map(Object.entries(storage));
  const state = { failures: {...failures}, restaurants: empty ? [] : [...restaurants], menus: empty ? [] : [...menus], hours: missingHours ? [] : [...hours], admin:false, delay, calls:[] };
  let doc;
  class El {
    constructor(tag='div') {
      this.tagName = tag.toUpperCase();
      this.children=[]; this.attributes={}; this.dataset={}; this.style={}; this.options=[];
      this.className=''; this.value=''; this.checked=false; this.disabled=false; this.open=false;
      this._text=''; this._html=''; this._ids=[]; this.events={};
      this.classList = {
        contains: k=>this.className.split(/\s+/).includes(k),
        add: (...ks)=>{this.className=[...new Set([...this.className.split(/\s+/).filter(Boolean),...ks])].join(' ');},
        remove: (...ks)=>{this.className=this.className.split(/\s+/).filter(k=>!ks.includes(k)).join(' ');},
        toggle: (k,force)=>{const on=force===undefined?!this.classList.contains(k):!!force; if(on)this.classList.add(k);else this.classList.remove(k);return on;}
      };
      this.label = null;
    }
    append(...kids) { this.children.push(...kids); }
    replaceChildren(...kids) { for(const id of this._ids) elements.delete(id); this._ids=[]; this._text=''; this._html=''; this.children=[...kids]; }
    set textContent(v) { this.replaceChildren();this._text=String(v); }
    get textContent() {return this._text+this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}
    set innerHTML(v) {this.replaceChildren();this._html=String(v);this._ids=parseIds(this._html);}
    get innerHTML() {return this._html;}
    setAttribute(k,v) {this.attributes[k]=String(v);}
    getAttribute(k) {return this.attributes[k] ?? null;}
    addEventListener(name,fn) { (this.events[name] ||= []).push(fn); }
    dispatch(name,event={}) {const e={target:this,currentTarget:this,preventDefault(){},...event};return Promise.all([this['on'+name],...(this.events[name]||[])].filter(Boolean).map(fn=>fn(e)));}
    click() {return this.disabled?Promise.resolve():this.dispatch('click');}
    closest(sel) {return sel==='label'?(this.label ||= new El('label')):null;}
    querySelector(sel) {return sel==='[type=submit]'?(this.submitButton ||= new El('button')):null;}
    focus() {doc.activeElement=this;}
    scrollIntoView() {}
    getBoundingClientRect() {return {width:320,height:320};}
  }
  function parseIds(markup) {
    const ids=[];
    const pattern=/<([a-z][\w-]*)\b([^>]*?)\bid="([^"]+)"([^>]*?)>/gi;
    for(const m of markup.matchAll(pattern)) {
      const [,tag,before,id,after]=m;
      const el=new El(tag); const attrs=before+' '+after;
      el.id=id;el.className=attrs.match(/\bclass="([^"]*)"/)?.[1]||'';
      el.value=attrs.match(/\bvalue="([^"]*)"/)?.[1]||'';
      el.disabled=/\bdisabled\b/.test(attrs);
      el.checked=/\bchecked\b/.test(attrs);
      if(tag==='select') {
        const tail=markup.slice(m.index+m[0].length).split('</select>')[0];
        el.options=[...tail.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)].map(x=>({value:x[1].match(/value="([^"]*)"/)?.[1]??x[2]}));
        el.value=el.options[0]?.value||'';
      }
      elements.set(id,el);ids.push(id);
    }
    return ids;
  }
  parseIds(html);
  doc={getElementById:id=>elements.get(id)||null,createElement:tag=>new El(tag),querySelectorAll:()=>[],addEventListener(){},activeElement:null,hidden:false};
  const client={
    from(table) {
      let range=null, mutation=null, filters=[];
      const q={
        select:()=>q,order:()=>q,eq:(key,value)=>{filters.push([key,value]);return q;},range:(a,b)=>{range=[a,b];return q;},
        insert:payload=>{mutation=['insert',payload];return q;},
        update:payload=>{mutation=['update',payload];return q;},
        delete:()=>{mutation=['delete'];return q;},
        maybeSingle:async()=>({data:state.admin?{user_id:'test-admin'}:null,error:null}),
        then(resolve,reject) {
          return (async()=>{
            state.calls.push(table);
            if(table==='restaurants' && state.delay) await state.delay;
            const err=state.failures[table];
            if(err==='throw') throw new Error('network failure');
            if(err) return {data:null,error:{message:'mock failure'}};
            const key={restaurants:'restaurants',restaurant_menus:'menus',restaurant_hours:'hours'}[table];
            let data=state[key]||[];
            if(mutation) {
              if(!state.admin)return {data:null,error:{message:'forbidden mock write'}};
              const [action,payload]=mutation;
              const matches=row=>filters.every(([k,v])=>row[k]===v);
              if(action==='insert')state[key]=[...data,{id:'new-'+state.calls.length,...payload}];
              if(action==='update')state[key]=data.map(row=>matches(row)?{...row,...payload}:row);
              if(action==='delete')state[key]=data.filter(row=>!matches(row));
              return {data:null,error:null};
            }
            if(range)data=data.slice(range[0],range[1]+1);
            return {data,error:null};
          })().then(resolve,reject);
        }
      };
      return q;
    },
    auth:{
      getUser:async()=>({data:{user:state.admin?{id:'test-admin'}:null},error:null}),
      onAuthStateChange(){},
      signInWithPassword:async()=>{state.admin=true;return {error:null};},
      signOut:async()=>{state.admin=false;return {error:null};}
    }
  };
  const context=vm.createContext({
    document:doc,window:{FOOD_CONFIG:{supabaseUrl:'https://test.supabase.co',supabaseAnonKey:'test-key'},supabase:{createClient:()=>client},matchMedia:()=>({matches:true}),location:{reload(){}}},
    localStorage:{getItem:k=>{if(storageBlocked)throw Error('blocked');return stored.get(k)||null;},setItem:(k,v)=>{if(storageBlocked)throw Error('blocked');stored.set(k,v);}},
    URL,Intl,Date,setTimeout,clearTimeout,setInterval:()=>0,
    console:{error(){},warn(){},log(){}},alert(){},confirm:()=>true
  });
  vm.runInContext(source,context);
  const wait=async()=>{for(let i=0;i<8;i++)await new Promise(setImmediate);};
  const run=expr=>vm.runInContext(expr,context);
  const el=id=>doc.getElementById(id);
  const set=async(id,value)=>{el(id).value=value;await el(id).dispatch('change');};
  return {el,set,state,stored,wait,run};
}

test('initial pending query shows loading, not zero; success enables recommendation',async()=>{
  let release;
  const app=mockApp({delay:new Promise(r=>{release=r;})});
  assert.equal(app.el('count').textContent,'불러오는 중');
  assert.equal(app.el('pick').disabled,true);
  assert.match(app.el('candidateCount').textContent,/확인 중/);
  assert.equal(app.el('dataNotice').dataset.state,'loading');
  release();await app.wait();
  assert.equal(app.el('count').textContent,'(3/3곳)');
  assert.equal(app.el('pick').disabled,false);
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 3곳');
  assert.equal(app.el('dataNotice').classList.contains('hidden'),true);
});

test('restaurant connection failure and successful retry are distinct from an empty catalog',async()=>{
  const app=mockApp({failures:{restaurants:'throw'}});await app.wait();
  assert.equal(app.el('dataNotice').dataset.state,'error');
  assert.equal(app.el('count').textContent,'조회 실패');
  assert.equal(app.el('pick').disabled,true);
  assert.match(app.el('items').textContent,/불러오지 못했습니다/);
  app.state.failures.restaurants=false;
  await app.el('retryData').click();await app.wait();
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 3곳');
  assert.equal(app.el('pick').disabled,false);
  const empty=mockApp({empty:true});await empty.wait();
  assert.equal(empty.el('count').textContent,'(0/0곳)');
  assert.match(empty.el('items').textContent,/아직 등록된 식당이 없어요/);
  assert.equal(empty.el('dataNotice').classList.contains('hidden'),true);
});

test('menu failure blocks price-based recommendations rather than using incomplete data',async()=>{
  const app=mockApp({failures:{restaurant_menus:true}});await app.wait();
  assert.equal(app.el('count').textContent,'조회 실패');
  assert.equal(app.el('pick').disabled,true);
  app.state.failures.restaurant_menus=false;
  await app.el('retryData').click();
  await app.set('budget','8000');
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 2곳');
  app.state.failures.restaurant_menus=true;
  await app.run('load()');
  assert.equal(app.el('candidateCount').textContent,'추천 후보 확인 불가');
  assert.equal(app.el('pick').disabled,true);
});

test('hours failure is a partial warning; saved open-only preference recovers after retry',async()=>{
  const app=mockApp({failures:{restaurant_hours:true},storage:{[prefsKey]:JSON.stringify({openOnly:true})}});await app.wait();
  assert.equal(app.el('dataNotice').dataset.state,'warning');
  assert.equal(app.el('openOnly').disabled,true);
  assert.equal(app.el('openOnly').checked,false);
  assert.match(app.el('candidateHint').textContent,/조건은 적용되지 않았습니다/);
  assert.equal(app.el('pick').disabled,false);
  app.state.failures.restaurant_hours=false;
  await app.el('retryData').click();
  assert.equal(app.el('openOnly').disabled,false);
  assert.equal(app.el('openOnly').checked,true);
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 1곳');
  assert.match(app.el('hoursStatus').textContent,/미확인 1곳/);
});

test('unregistered hours are not closed; explicit closure is separately shown; zero coverage disables filter',async()=>{
  const app=mockApp();await app.wait();
  assert.match(app.run("hoursMarkup('b')"),/오늘 휴무/);
  assert.match(app.run("hoursMarkup('c')"),/영업시간 정보 없음/);
  assert.equal(app.run("hoursAt('c',seoulTime()).known"),false);
  // Prior-day overnight segment no longer implies that an otherwise unknown day is closed.
  app.run("restaurantHours.set('c', new Map([[1, [[1380,1500]]]]))");
  assert.equal(app.run("hoursAt('c',{weekday:2, today:'2026-12-22', yesterday:'2026-12-21', minute:30}).open"),true);
  assert.equal(app.run("hoursAt('c',{weekday:2, today:'2026-12-22', yesterday:'2026-12-21', minute:90}).known"),false);
  const none=mockApp({missingHours:true});await none.wait();
  assert.equal(none.el('openOnly').disabled,true);
  assert.match(none.el('hoursStatus').textContent,/등록된 식당이 없어/);
  assert.equal(none.el('pick').disabled,false);
});

test('filter count changes instantly, preferences restore and reset independently of favorites/history',async()=>{
  const app=mockApp({storage:{'knu-food-favorites-v1':'["a"]'}});await app.wait();
  await app.set('category','한식');await app.set('budget','8000');await app.set('recommendScope','favorites');
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 1곳');
  const saved=app.stored.get(prefsKey);
  assert.deepEqual(JSON.parse(saved),{category:'한식',budget:'8000',recommendScope:'favorites',openOnly:false});
  const restored=mockApp({storage:Object.fromEntries(app.stored)});await restored.wait();
  assert.equal(restored.el('category').value,'한식');
  assert.equal(restored.el('candidateCount').textContent,'조건에 맞는 식당 1곳');
  await restored.el('resetFilters').click();
  assert.equal(restored.el('candidateCount').textContent,'조건에 맞는 식당 3곳');
  assert.equal(restored.stored.get('knu-food-favorites-v1'),'["a"]');
  const invalid=mockApp({storage:{[prefsKey]:'{"category":"invalid","budget":"invalid","recommendScope":"bad","openOnly":"yes"}'}});await invalid.wait();
  assert.equal(invalid.el('category').value,'all');
  assert.equal(invalid.el('budget').value,'999999');
  assert.equal(invalid.el('openOnly').checked,false);
});

test('random, reroll, favorites, wheel and recent history still work; change clears stale result',async()=>{
  const app=mockApp();await app.wait();
  await app.set('category','한식');
  await app.el('pick').click();
  assert.equal(app.el('result').classList.contains('hidden'),false);
  assert.match(app.el('result').innerHTML,/오늘의 추천/);
  const first=app.run('recentPicks[0]');
  await app.el('reroll').click();
  assert.notEqual(app.run('recentPicks[0]'),first);
  const second=app.run('recentPicks[0]');
  await app.el('resultFavorite').click();
  assert.equal(app.run('favorites.includes('+JSON.stringify(second)+')'),true);
  await app.set('budget','8000');
  assert.equal(app.el('result').classList.contains('hidden'),true);
  await app.el('wheelTab').click();
  assert.equal(app.el('wheelTab').getAttribute('aria-pressed'),'true');
  await app.el('pick').click();
  await new Promise(r=>setTimeout(r,20));
  assert.equal(app.run('spinning'),false);
  assert.equal(app.el('result').classList.contains('hidden'),false);
  assert.equal(app.run('recentPicks[0]'),'a');
  assert.equal(app.el('pick').disabled,false);
});

test('blocked storage does not break recommendations or filter changes',async()=>{
  const app=mockApp({storageBlocked:true});await app.wait();
  await app.set('budget','8000');await app.el('pick').click();
  assert.equal(app.el('result').classList.contains('hidden'),false);
  await app.el('resultFavorite').click();
  assert.equal(app.run('favorites.length'),1);
});

test('mobile filter toggle, search/empty reset and administrator login via Enter',async()=>{
  const app=mockApp();await app.wait();
  await app.el('toggleFilters').click();
  assert.equal(app.el('filterCard').classList.contains('is-collapsed'),false);
  assert.equal(app.el('toggleFilters').getAttribute('aria-expanded'),'true');
  await app.el('toggleFilters').click();
  assert.equal(app.el('filterCard').classList.contains('is-collapsed'),true);
  app.el('restaurantSearch').value='없는 이름';
  await app.el('restaurantSearch').dispatch('input');
  assert.match(app.el('items').textContent,/검색 결과가 없어요/);
  const reset=app.el('items').children[0].children.find(x=>x.tagName==='BUTTON');
  await reset.click();
  assert.equal(app.el('count').textContent,'(3/3곳)');
  app.el('email').value='test@example.com';app.el('password').value='test';
  await app.el('password').dispatch('keydown',{key:'Enter',isComposing:false});await app.wait();
  assert.equal(app.run('admin'),true);
  assert.equal(app.el('adminOnly').classList.contains('hidden'),false);
  const manage=app.el('items').children[0].children.find(x=>x.className==='restaurant-manage');
  assert.ok(manage);
  await manage.children[1].children[0].click();
  assert.equal(app.el('editorOverlay').classList.contains('hidden'),false);
  assert.ok(app.el('editRestaurantForm'));
  await app.el('editorClose').click();
  await app.el('logout').click();
  assert.equal(app.run('admin'),false);
  assert.equal(app.el('adminOnly').classList.contains('hidden'),true);
});

test('timeout rejects stalled reads and latest refresh wins over an older response',async()=>{
  const app=mockApp();await app.wait();
  await assert.rejects(app.run('withTimeout(new Promise(()=>{}),5)'),/조회 시간 초과/);
  let release;
  app.state.delay=new Promise(r=>{release=r;});
  const older=app.run('load()');
  await app.wait();
  app.state.delay=null;
  app.state.restaurants=[restaurants[0]];
  await app.run('load()');
  assert.equal(app.el('count').textContent,'(1/1곳)');
  app.state.restaurants=restaurants;
  release();assert.equal(await older,false);
  assert.equal(app.el('count').textContent,'(1/1곳)');
});

test('administrator mock restaurant update and menu add/edit/delete refresh the public candidate count',async()=>{
  const app=mockApp();await app.wait();
  app.el('email').value='test@example.com'; app.el('password').value='test';
  await app.el('login').click();
  await app.set('budget','8000');
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 2곳');
  app.run("openRestaurantEditor(restaurants.find(r=>r.id==='b'))");
  app.el('editRestaurantName').value='새 분식당'; app.el('editRestaurantCategory').value='분식'; app.el('editRestaurantPrice').value='10000';
  await app.el('editRestaurantForm').dispatch('submit');
  assert.equal(app.state.restaurants.find(r=>r.id==='b').name,'새 분식당');
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 1곳');
  app.run("openMenuEditor(restaurants.find(r=>r.id==='b'))");
  app.el('menuName').value='신메뉴'; app.el('menuPrice').value='5000';
  await app.el('addMenuForm').dispatch('submit');
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 2곳');
  assert.ok(app.el('addMenuForm'));
  assert.match(app.el('editorContent').innerHTML,/신메뉴/);
  app.run("openMenuItemEditor(restaurants.find(r=>r.id==='b'),restaurantMenus.find(m=>m.name==='신메뉴'))");
  app.el('editMenuName').value='신메뉴'; app.el('editMenuPrice').value='11000';
  await app.el('editMenuForm').dispatch('submit');
  assert.equal(app.el('candidateCount').textContent,'조건에 맞는 식당 1곳');
  const menuId=app.state.menus.find(m=>m.name==='신메뉴').id;
  const deleteButton={dataset:{action:'delete',id:menuId},disabled:false};
  await app.el('editorMenuList').dispatch('click',{target:{closest:()=>deleteButton}});
  assert.equal(app.state.menus.some(m=>m.id===menuId),false);
  assert.ok(app.el('addMenuForm'));
});

test('HTML IDs, navigation targets, labels and versioned assets are consistent',()=>{
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const m of html.matchAll(/(?:for|aria-controls|aria-labelledby)="([^"]+)"/g)) {
    for(const id of m[1].split(/\s+/))assert.ok(ids.includes(id),id);
  }
  for(const m of html.matchAll(/href="#([^"]+)"/g))assert.ok(ids.includes(m[1]),m[1]);
  for(const m of source.matchAll(/\$\('([^']+)'\)/g)) {
    assert.ok(ids.includes(m[1]) || source.includes('id="'+m[1]+'"'),m[1]);
  }
  assert.match(html,/app\.js\?v=2\.5\.0/);
  assert.match(html,/styles\.css\?v=2\.5\.0/);
});
