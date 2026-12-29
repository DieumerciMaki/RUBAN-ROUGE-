const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = vm.createContext({TextEncoder});
vm.runInContext(fs.readFileSync(require.resolve('../frontend/tools.js'),'utf8'),context);

const event = {id:1,squad:'ALPHA',name:'Scrim; soir, A\nB',date:'2026-12-05',time:'14:20'};
test('Les titres longs restent lisibles après dépliage UTF-8',()=>{
  const text = 'SUMMARY:'+'Équipe 🎯'.repeat(24);
  const folded = context.foldCalendarLine(text);
  assert.equal(folded.replaceAll('\r\n ',''),text);
  for(const line of folded.split('\r\n')) assert.ok(Buffer.byteLength(line)<=75);
});

test('Heure flottante et échappement des délimiteurs et sauts de ligne',()=>{
  const calendar = context.operationCalendar([event]);
  assert.ok(calendar.includes('DTSTART:20261205T142000\r\n'));
  assert.ok(calendar.includes('SUMMARY:ALPHA · Scrim\\; soir\\, A\\nB\r\n'));
  assert.ok(!calendar.includes('VALARM'));
});
