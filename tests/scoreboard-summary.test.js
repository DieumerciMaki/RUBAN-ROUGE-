const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../frontend/scoreboard.js'),'utf8'),context);

const event = {division:'MJ',squad:'ALPHA',date:'2026-09-01',name:'Scrim'};
const players = ['Alpha', 'Bêta'].map((name,i) => ({
  name,player_id:i+1,kills:i+2,deaths:0,assists:1,objective_score:20,damage:500,revives:1
}));

test('Le résumé personnel exclut les autres noms et le total collectif', () => {
  const summary = context.scoreboardSummary(event,players,'2');
  assert.match(summary,/Bêta · 3\/0\/1/);
  assert.doesNotMatch(summary,/Alpha|5 éliminations/);
  assert.match(summary,/Interne/);
});

test('Le résumé collectif conserve les deux joueurs et les statistiques BR', () => {
  const summary = context.scoreboardSummary({...event,division:'BR',is_published:1},players);
  assert.match(summary,/5 éliminations · 2 joueurs/);
  assert.match(summary,/Alpha.*500 dégâts.*1 sauvetage/);
  assert.match(summary,/Bêta/);
  assert.doesNotMatch(summary,/Interne|objectif/);
});

test('La part des kills utilise seulement les participants de cette rencontre',()=>{
  const attendance=['late','present','absent','unknown'].map((status,i)=>({
    status,event_id:4,player_id:i+1,kills:i+1,deaths:0
  }));
  attendance.push({...attendance[0],event_id:9,kills:100});
  const rows=context.scoreboardRows({id:'4'},{attendance,players:[]});
  assert.equal(rows.length,2);
  assert.equal(rows[0].share,1/3);
  assert.equal(rows[1].share,2/3);
  assert.equal(rows[1].kd,2);
});

test('Zéro élimination et classement inconnu ne produisent pas un faux pourcentage',()=>{
  const row={event_id:1,player_id:1,status:'present',placement:0,kills:0,deaths:0};
  const [score]=context.scoreboardRows({id:1},{attendance:[row],players:[]});
  assert.equal(score.name,'Ancien joueur');
  assert.equal(score.placement,null);
  assert.equal(score.share,null);
  assert.equal(score.kd,0);
  assert.equal(row.placement,0);
});

test('Le KDA tient compte des assistances et conserve un différentiel négatif',()=>{
  const row={event_id:1,player_id:1,status:'late',kills:2,deaths:4,assists:6};
  const [score]=context.scoreboardRows({id:1},{attendance:[row],players:[{id:1,pseudo:'Test R><R'}]});
  assert.equal(score.name,'Test');
  assert.equal(score.kd,0.5);
  assert.equal(score.kda,2);
  assert.equal(score.differential,-2);
});

test('La survie s’affiche en minutes et secondes uniquement si mesurée en BR',()=>{
  const rows=[{...players[0],survival_seconds:61,placement:2}];
  assert.equal(context.scoreboardDuration(60),'1m 00s');
  assert.match(context.scoreboardSummary({...event,division:'BR'},rows),/Top 2.*Survie 1m 01s/);
  assert.doesNotMatch(context.scoreboardSummary(event,rows),/Survie/);
  rows[0].survival_seconds=0;
  assert.doesNotMatch(context.scoreboardSummary({...event,division:'BR'},rows),/Survie/);
});
