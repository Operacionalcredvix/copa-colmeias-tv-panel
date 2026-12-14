import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDailyOperational, parseProjection, patchPayload, calculateRecoveryToday } from '../lib/radar-operational.mjs';

// Synthetic fixtures reproduce the two header schemas and the observed Origin
// ordering. No live commercial amounts or customer identifiers are committed.
function daily(newHeaders = false) {
  const today = newHeaders ? 'Realizado no retrato' : 'Pago no retrato';
  const stores = ['Loja', 'Meta dezembro', 'Realizado dezembro (inclui gerencial)', '% Atingido', 'Diária', 'Vendido Hoje', today, 'Status'];
  const origin = ['Loja', 'Meta CNC', 'Realizado CNC', '% Atingido', newHeaders ? 'Diária necessária' : 'Diária', 'Vendido Hoje', today, 'Status'];
  return [
    [], [], ['Data base','14/12/2026','','','','','Dias úteis mês',19], ['Atualizado às 09h19'],
    ['Coordenadora','Realizado (pago + gerencial)','Meta','% Atingido','Diária necessária do dia','Vendido hoje',today,'Status'],
    ['Coord A',400,1000,0.4,65,70,50,'NÃO ENTREGUE'],
    ['Coord B',200,1000,0.2,80,0,0,'NÃO ENTREGUE'],
    ['Coord C',500,1000,0.5,50,0,0,'NÃO ENTREGUE'],
    ['Aline Campista | Origem da Colmeia',300,1000,0.3,70,0,0,'NÃO ENTREGUE'],
    ['TOTAL',1400,4000,0.35,265,70,50,'NÃO ENTREGUE'],
    ['COORDENAÇÃO Coord A'], stores, ['12345 - Loja A',1000,400,0.4,65,70,50,'NÃO ENTREGUE'], ['TOTAL COORD A'], [],
    ['COORDENAÇÃO Coord B'], stores, ['23456 - Loja B',1000,200,0.2,80,0,0,'NÃO ENTREGUE'], ['TOTAL COORD B'], [],
    ['COORDENAÇÃO Coord C'], stores, ['34567 - Loja C',1000,500,0.5,50,0,0,'NÃO ENTREGUE'], ['TOTAL COORD C'], [],
    ['COORDENAÇÃO Aline Campista | Origem da Colmeia'], origin,
    ['45678 - Saldo sem vínculo',0,0,null,0,0,0,'Produção distribuída'],
    ['TOTAL ALINE CAMPISTA',1000,300,0.3,70,0,0,'NÃO ENTREGUE'],
    ['Credvix Cariacica',400,100,0.25,30,0,0,'NÃO ENTREGUE'],
    ['Credvix Vila Velha',600,200,1/3,40,0,0,'NÃO ENTREGUE'], []
  ];
}

function projection(newHeaders = false) {
  return [
    ['PROJEÇÃO DE META'], ['Atualizado às 09h19'], [], [],
    ['Coordenadora','Realizado','Meta','% Projetado','Diária necessária do dia',newHeaders ? 'Realizado hoje' : 'Pago hoje','Entrega diária hoje'],
    ['Coord A',400,1000,0.8,65,50,'NÃO ENTREGUE'],
    ['Coord B',200,1000,0.4,80,0,'NÃO ENTREGUE'],
    ['Coord C',500,1000,1,50,0,'NÃO ENTREGUE'],
    ['Aline Campista | Origem da Colmeia',300,1000,0.6,70,0,'NÃO ENTREGUE'],
    ['TOTAL',1400,4000,0.7,265,50,'NÃO ENTREGUE'], []
  ];
}

test('old and current daily headers produce identical operational payloads, including TOTAL at A10', () => {
  const old = parseDailyOperational(daily(false));
  const current = parseDailyOperational(daily(true));
  assert.deepEqual(current, old);
  assert.equal(current.summary.monthRealized, 1400);
  assert.equal(current.summary.paidToday, 50);
  assert.equal(current.summary.dailyGoal, 265);
  assert.equal(current.coordinators.length, 4);
  assert.equal(current.stores.length, 5);
  assert.deepEqual(current.stores.slice(-2).map(s => [s.name,s.dailyGoal,s.responsible]), [
    ['Credvix Cariacica',30,'Aline Campista | Origem da Colmeia'],
    ['Credvix Vila Velha',40,'Aline Campista | Origem da Colmeia']
  ]);
  assert.ok(!current.stores.some(s => /TOTAL|Saldo sem vínculo/i.test(s.name)));
  assert.equal(current.stores[0].monthRealized,400);
  assert.equal(current.stores[0].paidToday,50);
});

test('legacy single Origin store before subtotal remains readable', () => {
  const rows = daily(false);
  rows.splice(27, rows.length - 27, ['45678 - Digital 1',1000,300,0.3,70,0,0,'NÃO ENTREGUE'], ['TOTAL ALINE CAMPISTA'], []);
  const result = parseDailyOperational(rows);
  assert.equal(result.stores.length,4);
  assert.equal(result.stores.at(-1).dailyGoal,70);
});

test('a nonzero unassigned Origin balance is retained and does not invent a percentage', () => {
  const rows = daily(true);
  rows[27][2] = 10;
  rows[27][6] = 10;
  const balance = parseDailyOperational(rows).stores.find(s => s.code === '45678');
  assert.equal(balance.monthRealized,10);
  assert.equal(balance.paidToday,10);
  assert.equal(balance.monthPercent,null);
});

test('monthly realized is not selected by the daily realized prefix, even with reordered columns', () => {
  const rows = daily(true);
  rows[11] = [...rows[11]];
  [rows[11][2],rows[11][6]] = [rows[11][6],rows[11][2]];
  [rows[12][2],rows[12][6]] = [rows[12][6],rows[12][2]];
  const store = parseDailyOperational(rows).stores[0];
  assert.equal(store.monthRealized,400);
  assert.equal(store.paidToday,50);
});

test('old and current projection headers preserve the same keys and values', () => {
  const old = parseProjection(projection(false));
  const current = parseProjection(projection(true));
  assert.deepEqual(current,old);
  assert.equal(current.rows[0].paidToday,50);
  assert.equal(current.rows[0].projectionPercent,80);
  assert.equal(current.rows[1].paidToday,0);
  const rows = projection(true);
  rows[5][5] = '';
  rows[5][3] = '#REF!';
  const missing = parseProjection(rows).rows[0];
  assert.equal(missing.paidToday,null);
  assert.equal(missing.projectionPercent,null);
});

test('delivery, conversion and recovery keep the existing wire keys and use realized including authorized recognition', () => {
  const current = parseDailyOperational(daily(true));
  const payload = patchPayload({},current,parseProjection(projection(true)));
  const legacy = patchPayload({},parseDailyOperational(daily(false)),parseProjection(projection(false)));
  assert.deepEqual(payload,legacy);
  assert.equal(payload.ok,true);
  assert.equal(payload.summary.productionToday,50);
  assert.equal(payload.summary.paidToday,50);
  assert.equal(payload.summary.soldToday,70);
  assert.equal(payload.summary.conversionPending,20);
  assert.equal(payload.goal.dailyGap,215);
  assert.equal(payload.goal.monthRealized,1400);
  assert.equal(payload.summary.totalStores,5);
  const a = payload.responsiblePerformance[0];
  assert.equal(a.monthRealized,400);
  assert.equal(a.paidToday,50);
  assert.equal(a.conversionPending,20);
  assert.equal(a.dailyGap,15);
  assert.equal(a.dailyPercent,50/65*100);
  // The daily goal implies ten remaining days of nineteen:
  // 1000 - (400 - 50) = 650; 650/65 = 10; 65*10 - 350 = 300.
  // An unrelated frozen projection must not change this day index.
  assert.equal(a.recoveryToday,300);
  assert.equal(calculateRecoveryToday({...current.coordinators[0],paidToday:1000},19),null);
  assert.equal(calculateRecoveryToday(current.coordinators[0],null),null);
  assert.equal(payload.operationalStores[0].paidToday,50);
  assert.equal(payload.regionalPerformance,payload.responsiblePerformance);
  const delivered = daily(true);
  delivered[5][5] = 40;
  delivered[5][6] = 65;
  delivered[5][1] = 415;
  delivered[5][3] = .415;
  const row = patchPayload({},parseDailyOperational(delivered),parseProjection(projection(true))).responsiblePerformance[0];
  assert.equal(row.dailyGap,0);
  assert.equal(row.dailyPercent,100);
  assert.equal(row.conversionPending,0);
});

test('missing required operational numeric cells and headers fail explicitly; genuine zero stays zero', () => {
  for (const missing of [null,undefined,'',' ','#REF!','#N/A','—','R$',false]) {
    const rows = daily(true);
    rows[5][6] = missing;
    assert.throws(() => parseDailyOperational(rows), /linha 6.*REALIZADO NO RETRATO.*ausente ou inválido/);
  }
  const missingHeader = daily(true);
  missingHeader[4][6] = 'Desconhecido';
  assert.throws(() => parseDailyOperational(missingHeader), /linha 5.*cabeçalho ausente/);
  const missingOriginGoal = daily(true);
  missingOriginGoal[29][4] = '';
  assert.throws(() => parseDailyOperational(missingOriginGoal), /linha 30.*DIARIA NECESSARIA.*ausente ou inválido/);
  const missingMonthly = daily(true);
  missingMonthly[11] = [...missingMonthly[11]];
  missingMonthly[11][2] = 'DESCONHECIDO';
  assert.throws(() => parseDailyOperational(missingMonthly), /linha 13.*REALIZADO.*ausente ou inválido/);
  const valid = parseDailyOperational(daily(true));
  assert.equal(valid.coordinators[1].paidToday,0);
  assert.equal(valid.stores[1].soldToday,0);
});

test('no projection produces explicit null, warning and missingData rather than a zero forecast', () => {
  const p = projection(true);
  p[5][3] = '';
  const payload = patchPayload({},parseDailyOperational(daily(true)),parseProjection(p));
  assert.equal(payload.goal.monthProjectionPercent,null);
  assert.equal(payload.responsiblePerformance[0].monthProjectionPercent,null);
  assert.match(payload.warning,/Coord A/);
  assert.ok(payload.missingData.includes('PROJEÇÃO MENSAL Coord A'));
});
