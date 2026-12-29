const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../frontend/tools.js'),'utf8'),context);

const invalid = (value, played = true, valid = true) =>
  context.reportInputError({type:'number',value,validity:{valid}}, played);

test('Les chiffres acceptés restent dans les limites de l’API', () => {
  for (const value of ['0','1','2147483647','']) assert.equal(invalid(value), false);
  for (const value of ['-1','0.5','2147483648','1e50','abc']) assert.equal(invalid(value), true);
  assert.equal(invalid('',true,false), true);
});

test('Aucune statistique ni distinction sur une ligne non jouée', () => {
  assert.equal(invalid('0',false), false);
  assert.equal(invalid('1',false), true);
  const checked = {type:'checkbox',checked:true,validity:{valid:true}};
  assert.equal(context.reportInputError(checked,false), true);
  assert.equal(context.reportInputError(checked,true), false);
});

test('La recherche unifie accents, apostrophes et chiffres pleine largeur',()=>{
  assert.equal(context.toolSearchKey('ÉQUIPE D’ŒIL Ａ１２３'),"equipe d'oeil a123");
  assert.equal(context.toolSearchKey('𝘿𝘼𝙍𝙆'),'dark');
  assert.equal(context.toolSearchKey('R><R'),'r><r');
});
