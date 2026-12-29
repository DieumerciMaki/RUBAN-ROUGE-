const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {readFileSync}=require('node:fs');
const source=readFileSync(require.resolve('../frontend/public.js'),'utf8');
function practice(){
  const elements={};
  const get=key=>elements[key]??={dataset:{},querySelector:get,addEventListener(){}};
  const fields={};
  for(const name of ['banked','held','mode','score','seconds','overtime','cap','invites']){
    fields[name]={validity:{valid:true}};
  }
  fields.mode.value='hp';
  const lobby=get('#lobby-check'),plan=get('#deposit-plan');
  lobby.elements=plan.elements=fields;
  const context={document:{querySelector:get,getElementById:get}};
  vm.runInNewContext(source.slice(0,source.indexOf('const menuButton=')),context);
  return {get,fields,preview:context.previewDeposit,check:()=>lobby.onsubmit({preventDefault(){}})};
}
test('Dépôt au seuil exact, dépassement et champ invalide',()=>{
  const {fields,preview,get}=practice();
  fields.banked.valueAsNumber=80;
  for(const held of [19,20,21]){
    fields.held.valueAsNumber=held;
    preview();
    assert.equal(get('progress').value,Math.min(100,held+80));
    assert.equal(get('output').textContent.includes('Dépose maintenant'),held>=20);
  }
  fields.held.validity.valid=false;
  preview();
  assert.equal(get('progress').value,0);
});

test('Les prolongations sont exigées uniquement en recherche et destruction',()=>{
  const {fields,get,check}=practice();
  fields.invites.checked=true;
  for(const [mode,score,seconds] of [['sd',9,120],['hp',250,600],['ct',3,90]]){
    fields.mode.value=mode;
    fields.mode.onchange();
    fields.score.valueAsNumber=score;
    fields.seconds.valueAsNumber=seconds;
    fields.cap.valueAsNumber=21;
    check();
    if(mode==='sd'){
      assert.match(get('output').textContent,/Active les prolongations/);
      assert.match(get('output').textContent,/Plafond des prolongations → 20/);
      fields.cap.valueAsNumber=20;
      fields.overtime.checked=true;
      check();
    }
    assert.equal(get('output').dataset.ok,'true');
  }
});

test('Les erreurs corrigées ne réapparaissent plus au contrôle suivant',()=>{
  const {fields,get,check}=practice();
  fields.score.valueAsNumber=150;
  fields.seconds.valueAsNumber=120;
  check();
  assert.match(get('output').textContent,/250/);
  assert.match(get('output').textContent,/600/);
  assert.match(get('output').textContent,/invitations/);
  fields.score.valueAsNumber=250;fields.seconds.valueAsNumber=600;
  check();
  assert.equal(get('output').textContent,'À corriger\nAutorise les invitations.');
});
