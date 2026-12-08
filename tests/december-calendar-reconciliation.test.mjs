import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {canReconcileDecemberCalendar,isUnreconciledDecemberCalendar} from '../supabase/functions/radar-daily-snapshot/calendar-reconciliation.mjs';
const old={start:'2026-12-01',end:'2026-12-31',businessDays:20,calculationDays:20,elapsedPrevious:5,elapsedToday:6};
const target={...old,calculationDays:19};
const row={competence:'2026-12',calendar:old};
test('permite correção controlada 20/20 e 22/22 para 20/19',()=>{
 assert.equal(canReconcileDecemberCalendar(row,target),true);
 assert.equal(canReconcileDecemberCalendar({...row,calendar:{...old,businessDays:22,calculationDays:22}},target),true);
 assert.equal(canReconcileDecemberCalendar(row,{...target,elapsedPrevious:4}),false);
 assert.equal(canReconcileDecemberCalendar(row,{...target,calculationDays:20}),false);
 assert.equal(canReconcileDecemberCalendar({...row,competence:'2027-01'},target),false);
 assert.equal(canReconcileDecemberCalendar({...row,calendar:{...old,calculationDays:18}},target),false);
});
test('não disponibiliza nem cria fotografia de dezembro com 20/20',()=>{
 assert.equal(isUnreconciledDecemberCalendar('2026-12',old),true);
 assert.equal(isUnreconciledDecemberCalendar('2026-12',{...old,calculationDays:undefined}),true);
 assert.equal(isUnreconciledDecemberCalendar('2026-12',target),false);
 assert.equal(isUnreconciledDecemberCalendar('2027-01',old),false);
 const source=readFileSync(new URL('../supabase/functions/radar-daily-snapshot/index.ts',import.meta.url),'utf8');
 assert.match(source,/canReconcileDecemberCalendar\(row, calendar\)/);
 assert.match(source,/monthRealized:item.monthRealizedClosed,paidToday:0/);
 assert.match(source,/\.eq\('calendar',JSON.stringify\(old\)\)/);
 assert.match(source,/CALENDAR_RECONCILIATION_REQUIRED/);
 assert.ok(source.indexOf('isUnreconciledDecemberCalendar(monthStart.slice')<source.indexOf('const record = {'));
});


test('Next.js typechecking does not include the Deno Edge runtime',()=>{
 const config=JSON.parse(readFileSync(new URL('../tsconfig.json',import.meta.url),'utf8'));
 assert.equal(config.compilerOptions.strict,true);
 assert.ok(config.exclude.includes('supabase/functions'));
 const workflow=readFileSync(new URL('../.github/workflows/validate-radar-snapshot.yml',import.meta.url),'utf8');
 assert.match(workflow,/npm run build/);
});
