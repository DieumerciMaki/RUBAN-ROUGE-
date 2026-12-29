// Tests sur des données fictives, sans serveur ni accès à la base du clan.
// Installer playwright-core et Chrome, puis node --test tests/portal.browser.cjs
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const path = require('node:path');
const assets = path.resolve(__dirname, '../frontend');
let browser;
before(async () => { browser = await chromium.launch({channel:'chrome'}); });
after(async () => { await browser?.close(); });

async function portal(t, role='admin', username='MOBUTU') {
  const p = await browser.newPage({viewport:{width:390,height:844}});
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await p.close(); assert.deepEqual(errors, []); });
  const user = {id:1, username, access_role:role, display_name:'Test', player_id:2, squad:'TEAM APEX', division:'MJ'};
  const players = [{id:2,pseudo:'Alpha',division:'MJ',squad:user.squad,events_played:7,kills:21}];
  const events = Array.from({length:9},(_,i)=>({
    id:i+1,name:'Match '+i,division:'MJ',squad:user.squad,date:'2026-11-11',
    time:'20:00',report_submitted_at:i<2?null:'2026-11-12 15:00:00',type:'scrim'
  }));
  const attendance = events.slice(2).map(e=>({event_id:e.id,player_id:2,status:'present',
    kills:3,deaths:2,assists:1,objective_score:20}));
  const data = {
    '/api/me':user, '/api/bootstrap':{user,players,events,attendance,settings:{}},
    '/api/users':[user,{...user,id:2,username:'Bravo',display_name:'Bravo',access_role:'member'}],
    '/api/audit-logs':Array.from({length:13},(_,i)=>({action:'event.created',created_at:'2026-11-12 15:00:00',target_label:'Match '+i})),
    '/api/recruitment-applications':['BR','MP'].map((division,i)=>({
      id:i+1,division,status:'pending',pseudo:'Recrue '+i,created_at:'2026-11-12 15:00:00',
      contact:i?'DiscordName':'+1 202 555 0142',message:'<img src=x onerror=alert(1)>'
    }))
  };
  await p.route('**/*',route=>{
    const url = new URL(route.request().url());
    if(url.origin!=='http://localhost')return route.abort();
    if(url.pathname in data)return route.fulfill({json:data[url.pathname]});
    if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{error:'Route inconnue'}});
    const file=url.pathname==='/portal'?'portal.html':url.pathname.slice(1);
    return route.fulfill({path:path.join(assets,file)});
  });
  await p.goto('http://localhost/portal');
  await p.waitForSelector('#shell');
  return p;
}
const view = (p,name) => p.evaluate(v=>navigate(v),name);
const sheet = (p,id) => p.selectOption('#attendance-event',String(id));

test('mobile navigation keeps all six workspaces inside the viewport', async t => {
  const p = await portal(t);
  for(const name of ['performance','roster','operations','attendance','administration','recruitment']){
    await view(p,name);
    assert.equal(await p.isVisible('#view-'+name),true);
    assert.equal(await p.evaluate(()=>document.body.scrollWidth),390);
  }
});

test('members only see their linked performance profile', async t => {
  const p = await portal(t,'member','Alpha');
  await view(p,'performance');
  assert.match(await p.innerText('#performance-content'),/alpha/i);
  assert.equal(await p.isVisible('#performance-player'),false);
  assert.equal(await p.isVisible('[data-view=attendance]'),false);
});

test('captains have match access without administration', async t => {
  const p = await portal(t,'vice_captain','Alpha');
  assert.equal(await p.isVisible('[data-view=administration]'),false);
  await view(p,'attendance');
  await sheet(p,1);
  assert.equal(await p.isEditable('#result-title'),true);
});

test('local admins cannot edit clan identity', async t => {
  const p = await portal(t,'admin','Local');
  await view(p,'administration');
  assert.equal(await p.isVisible('#settings-form'),false);
  assert.match(await p.innerText('#view-administration .micro'),/TEAM APEX/);
});

test('account lookup ignores casing and clears cleanly', async t => {
  const p = await portal(t);
  await view(p,'administration');
  await p.fill('#account-find','bRavO');
  assert.equal(await p.locator('.account-line:visible').count(),1);
  await p.fill('#account-find','');
  assert.equal(await p.locator('.account-line:visible').count(),2);
});

test('cancelling a role change keeps the original permission', async t => {
  const p = await portal(t);
  await view(p,'administration');
  p.once('dialog',d=>d.dismiss());
  await p.selectOption('[data-user="2"]','admin');
  assert.equal(await p.inputValue('[data-user="2"]'),'member');
});

test('audit pagination reveals older events without duplicates', async t => {
  const p = await portal(t);
  await view(p,'administration');
  assert.equal(await p.locator('.audit-row').count(),10);
  await p.click('#more-logs');
  assert.equal(await p.locator('.audit-row').count(),13);
  assert.equal(await p.isVisible('#more-logs'),false);
});

test('candidate filters combine status and multiplayer division', async t => {
  const p = await portal(t);
  await view(p,'recruitment');
  await p.selectOption('#candidate-division','MP');
  assert.equal(await p.locator('.candidate-row').count(),1);
  await p.click('[data-filter=rejected]');
  assert.equal(await p.locator('.candidate-row').count(),0);
});

test('candidate messages render as text rather than HTML', async t => {
  const p = await portal(t);
  await view(p,'recruitment');
  assert.equal(await p.locator('#candidate-board img').count(),0);
  assert.match(await p.innerText('#candidate-board'),/<img src=x/);
});

test('WhatsApp links exclude Discord handles', async t => {
  const p = await portal(t);
  await view(p,'recruitment');
  const links=p.locator('#candidate-board a');
  assert.equal(await links.count(),1);
  assert.equal(await links.first().getAttribute('href'),'https://wa.me/12025550142');
});

test('failed application updates restore the prior status', async t => {
  const p = await portal(t);
  await view(p,'recruitment');
  await p.selectOption('[data-recruit="1"]','accepted');
  await p.waitForFunction(()=>document.querySelector('[data-recruit="1"]').value==='pending');
});

test('new account secrets are cleared after cancellation', async t => {
  const p = await portal(t);
  await p.evaluate(()=>document.querySelector('#player-dialog').showModal());
  await p.click('#generate-pass');
  const password='#player-form [name=password]';
  assert.equal((await p.inputValue(password)).length,24);
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>document.querySelector('#player-form [name=password]').value==='');
});

test('BR event scheduling hides MJ rules and limits squads', async t => {
  const p = await portal(t);
  await p.evaluate(()=>document.querySelector('#event-dialog').showModal());
  await p.selectOption('#event-division','BR');
  assert.equal(await p.locator('#event-squad option').count(),1);
  assert.equal(await p.isVisible('#mj-rules'),false);
  await p.selectOption('#event-division','MJ');
  assert.equal(await p.locator('#event-squad option').count(),4);
});

test('draft text stays scoped to a single operation', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  await p.fill('#result-title','Finale');
  await sheet(p,2);
  assert.equal(await p.inputValue('#result-title'),'');
  await sheet(p,1);
  assert.equal(await p.inputValue('#result-title'),'Finale');
});

test('returning to a sheet restores late attendance and stats', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  await p.selectOption('[data-field=status]','late');
  await p.fill('[data-field=kills]','15');
  await view(p,'operations');
  await view(p,'attendance');
  assert.equal(await p.inputValue('[data-field=status]'),'late');
  assert.equal(await p.inputValue('[data-field=kills]'),'15');
});

test('screenshots follow only their original fixture', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  const file='#result-screenshot';
  await p.setInputFiles(file,path.join(assets,'assets/ruban-rouge-logo.png'));
  await sheet(p,2);
  assert.equal(await p.inputValue(file),'');
  await sheet(p,1);
  assert.match(await p.inputValue(file),/logo.png$/);
});

test('invalid attachment type clears the preview', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  await p.setInputFiles('#result-screenshot',{name:'bad.txt',mimeType:'text/plain',buffer:Buffer.from('bad')});
  assert.equal(await p.inputValue('#result-screenshot'),'');
  assert.equal(await p.isVisible('#result-preview'),false);
});

test('locked sheets remain read only', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  await sheet(p,3);
  for(const field of ['#save-attendance','#result-title','[data-field=kills]']){
    assert.equal(await p.isDisabled(field),true);
  }
});

test('cancelling logout preserves drafts', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  await p.fill('#result-summary','Brouillon');
  p.once('dialog',d=>d.dismiss());
  await p.evaluate(()=>document.querySelector('#logout').click());
  assert.equal(await p.inputValue('#result-summary'),'Brouillon');
});

test('match review cancellation never sends a report', async t => {
  const p = await portal(t);
  await view(p,'attendance');
  await sheet(p,1);
  await p.fill('#result-title','Finale');
  await p.selectOption('[data-field=status]','present');
  let requests=0;
  p.on('request',r=>{if(r.method()==='PUT')requests++});
  p.once('dialog',d=>d.dismiss());
  await p.click('#save-attendance');
  assert.equal(requests,0);
  assert.equal(await p.isEnabled('#save-attendance'),true);
});

test('players can reveal older reports from their performance history', async t => {
  const p = await portal(t);
  await view(p,'performance');
  assert.equal(await p.locator('.match-history .match-line:visible').count(),6);
  await p.click('.match-history .action');
  assert.equal(await p.locator('.match-history .match-line:visible').count(),7);
});

test('match history opens the corresponding scoreboard', async t => {
  const p = await portal(t);
  await view(p,'performance');
  await p.locator('.match-history .match-line').first().click();
  assert.match(await p.innerText('#event-stats-dialog'),/alpha/i);
  await p.keyboard.press('Escape');
  assert.equal(await p.isVisible('#event-stats-dialog'),false);
});

test('captain cannot publish internal results', async t => {
  const p = await portal(t,'vice_captain','Alpha');
  await p.evaluate(()=>showEventStats(3));
  assert.equal(await p.locator('[data-publish-event]').count(),0);
});

test('supreme admin can review only submitted results for publication', async t => {
  const p = await portal(t);
  await p.evaluate(()=>showEventStats(1));
  assert.equal(await p.locator('[data-publish-event]').count(),0);
  await p.keyboard.press('Escape');
  await p.evaluate(()=>showEventStats(3));
  assert.equal(await p.isVisible('[data-publish-event]'),true);
});

test('publication failure leaves a retryable action and visible feedback', async t => {
  const p = await portal(t);
  await p.evaluate(()=>showEventStats(3));
  p.once('dialog',d=>d.accept());
  await p.click('[data-publish-event]');
  await p.waitForSelector('#event-stats-dialog [role=alert]');
  assert.equal(await p.isEnabled('[data-publish-event]'),true);
  assert.match(await p.innerText('#event-stats-dialog [role=alert]'),/Route inconnue/);
});
