const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {readFileSync}=require('node:fs');
const code=readFileSync(require.resolve('../frontend/form.js'),'utf8');

class Element {
  children=[]; attrs={}; style={}; clientWidth=300; offsetWidth=50; scrollLeft=0;
  append(child){this.children.push(child)}
  replaceChildren(){this.children=[]}
  addEventListener(type,fn){this[type]=fn}
  setAttribute(key,value){this.attrs[key]=value}
  getBoundingClientRect(){return {left:0}}
  get selectedOptions(){return this.children.filter(c=>c.value===this.value)}
  get value(){return this.choice??this.children[0]?.value}
  set value(v){this.choice=v}
  focus(){this.focused=true}
}
function chart(records){
  const root=new Element();
  const context={document:{createElement:()=>new Element()}};
  vm.runInNewContext(code,context);
  const events=records.map((row,id)=>({id,name:'Tour '+id,date:'2026-09-01',time:'12:00',
    squad:row.team||'A',division:'BR',report_submitted_at:row.draft?null:'2026-09-02'}));
  const attendance=records.map((row,event_id)=>({event_id,player_id:1,status:'present',kills:0,deaths:0,...row}));
  context.renderRecentForm(root,{id:1,squad:'A',division:'BR'},{events,attendance});
  const [head,summary,awards,bars,detail]=root.children[0].children;
  const [metric,period]=head.children[1].children;
  return {metric,period,summary,awards,bars,detail};
}

test('Seuls les matchs joués et validés de cette équipe sont retenus',()=>{
  const {bars}=chart([{team:'B'},{draft:true},{player_id:2},{status:'absent'},{status:'late',kills:5}]);
  assert.equal(bars.children.length,1);
  assert.match(bars.children[0].attrs['aria-label'],/Tour 4, Éliminations, 5/);
});

test('La sélection reste stable sur les deux fenêtres de matchs',()=>{
  const {period,bars,detail}=chart(Array.from({length:12},()=>({})));
  assert.equal(bars.children.length,10);
  bars.children[0].click();
  period.value='5'; period.change();
  assert.match(detail.children[0].textContent,/Tour 11/);
  bars.children[0].click();
  period.value='10'; period.change();
  assert.match(detail.children[0].textContent,/Tour 7/);
});

test('Le minimum des morts tient compte des parties sans décès',()=>{
  const {metric,summary,bars}=chart([{deaths:5},{deaths:0}]);
  metric.value='deaths';metric.change();
  assert.match(summary.textContent,/Moyenne 2,5 · Minimum 0/);
  assert.equal(bars.children[1].children[1].style.height,'0px');
});

test('Le temps de survie arrondit la moyenne avant conversion en minutes',()=>{
  const {metric,summary,detail}=chart([{survival_seconds:59},{survival_seconds:60}]);
  metric.value='survival_seconds';metric.change();
  assert.match(summary.textContent,/Moyenne 1m 00s/);
  assert.match(detail.children[2].textContent,/\+0m 01s/);
});

test('La navigation reste dans le graphique au premier et dernier match',()=>{
  const {bars}=chart([{},{}]);
  for(const [key,index] of [['Home',0],['ArrowLeft',0],['End',1],['ArrowRight',1]]){
    bars.children[index].keydown({key,preventDefault(){}});
    assert.equal(bars.children[index].focused,true);
    assert.equal(bars.children[index].attrs['aria-pressed'],'true');
    assert.equal(bars.children[1-index].attrs['aria-pressed'],'false');
  }
});
