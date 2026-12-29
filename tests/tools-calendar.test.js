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

test('Un rappel et un identifiant distinct par événement du planning',()=>{
  const calendar = context.operationCalendar([event,{...event,id:7}],30);
  assert.deepEqual(calendar.match(/^UID:.*$/gm),['UID:operation-1@red-ribbon.local','UID:operation-7@red-ribbon.local']);
  assert.equal(calendar.match(/^TRIGGER:-PT30M$/gm).length,2);
  assert.equal(calendar.match(/^END:VEVENT$/gm).length,2);
  assert.ok(calendar.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!context.operationCalendar([event],-1).includes('VALARM'));
});

test('Le planning écarte les rapports clos et ne modifie pas les données originales',()=>{
  const events=[{...event,id:4},{...event,id:3,time:'14:19'},event,
    {...event,id:9,report_submitted_at:'2026-01-01'},{...event,id:8,time:'14:18'}];
  const sorted=context.nextFixtures(events,new Date(event.date+'T14:19').getTime());
  assert.deepEqual(Array.from(sorted,e=>e.id),[3,1,4]);
  assert.equal(events[0].id,4);
});

test('Le résumé de planning et le calendrier n’exposent pas les données privées',()=>{
  const fixtures=[{...event,notes:'SECRET',result_summary:'INTERNE',result_screenshot:'CAPTURE',name:'Finale'}];
  const message=context.fixtureMessage(fixtures);
  assert.equal(message,'05/12/2026 · 14:20 · ALPHA · Finale');
  assert.doesNotMatch(message+context.operationCalendar(fixtures,15),/SECRET|INTERNE|CAPTURE/);
  assert.equal(context.fixtureMessage([]),'');
});
