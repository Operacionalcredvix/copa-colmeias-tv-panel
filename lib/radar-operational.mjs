// Pure parsers and payload builder for the visual production API.
// No Google Sheets, Supabase or network access here.
const TZ = 'America/Sao_Paulo';
// Keep the paidToday wire key for existing consumers. The new source header
// represents realized production, including authorized managerial recognition.
const TODAY_HEADERS = ['REALIZADO NO RETRATO', 'PAGO NO RETRATO', 'REALIZADO HOJE', 'PAGO HOJE'];
const DAILY_HEADERS = ['DIARIA NECESSARIA DO DIA', 'DIARIA NECESSARIA', 'DIARIA'];
const PERCENT_HEADERS = ['% ATINGIDO', '% PROJETADO', '%'];

function parseDailyOperational(values) {
  const coordinators = [];
  const stores = [];
  let summary = null;
  let currentResponsible = '';

  const flatText = values.flat().map((cell) => String(cell ?? '').trim()).filter(Boolean);
  const updateLabel = flatText.find((text) => /^Atualizado às\s+/i.test(text)) || '';
  const baseDate = findBaseDate(values);
  const businessDaysInMonth = nullableNumber(values[2]?.[7]); // DIÁRIA ESTÁTICA!H3

  for (let rowIndex = 0; rowIndex < values.length; rowIndex += 1) {
    const row = values[rowIndex] || [];
    const firstCell = String(row[0] || '').trim();
    const firstKey = normalize(firstCell);
    const headers = row.map(normalize);

    if (firstKey.startsWith('COORDENACAO')) {
      currentResponsible = firstCell.replace(/^coordenação\s*/i, '').trim();
      continue;
    }

    if (headers[0] === 'COORDENADORA') {
      assertHeader(headers, TODAY_HEADERS, rowIndex + 1);
      for (let index = rowIndex + 1; index < values.length; index += 1) {
        const data = values[index] || [];
        const name = String(data[0] || '').trim();
        const key = normalize(name);
        if (!name) break;

        const item = parseSummaryRow(headers, data, index + 1);
        if (key === 'TOTAL') {
          summary = item;
          break;
        }
        coordinators.push({ name, ...item });
      }
      continue;
    }

    if (headers[0] === 'LOJA') {
      assertHeader(headers, TODAY_HEADERS, rowIndex + 1);
      const isOrigin = normalize(currentResponsible).includes('ORIGEM DA COLMEIA');
      for (let index = rowIndex + 1; index < values.length; index += 1) {
        const data = values[index] || [];
        const rawName = String(data[0] || '').trim();
        const key = normalize(rawName);
        if (!rawName || key.startsWith('COORDENACAO') || key === 'LOJA' || key.startsWith('NOTA TECNICA')) break;
        // The Origin mirror places the two named stores after its subtotal.
        // Other blocks retain the original end-of-block behavior.
        if (key.startsWith('TOTAL')) {
          if (isOrigin) continue;
          break;
        }

        const context = `DIÁRIA ESTÁTICA linha ${index + 1} (${rawName})`;
        const monthGoal = requiredByPrefix(headers, data, 'META', context);
        const monthRealized = requiredByPrefix(headers, data, 'REALIZADO', context, TODAY_HEADERS);
        const dailyGoal = requiredValue(headers, data, DAILY_HEADERS, context);
        const soldToday = requiredValue(headers, data, ['VENDIDO HOJE'], context);
        const paidToday = requiredValue(headers, data, TODAY_HEADERS, context);
        // An explicitly zero unassigned balance is not a store. Retain any
        // nonzero residual so production is never discarded or fabricated.
        if (isOrigin && /^(?:\d+\s*-\s*)?SALDO SEM VINCULO$/.test(key) &&
            [monthGoal, monthRealized, dailyGoal, soldToday, paidToday].every(v => v === 0)) continue;
        const monthPercent = achievedPercent(headers, data, monthGoal, context);

        stores.push({
          code: /^\d{5}/.exec(rawName)?.[0] || '',
          name: cleanStoreName(rawName),
          responsible: currentResponsible,
          monthGoal,
          monthGoalFormatted: money(monthGoal),
          monthRealized,
          monthRealizedFormatted: money(monthRealized),
          monthPercent,
          dailyGoal,
          dailyGoalFormatted: money(dailyGoal),
          soldToday,
          soldTodayFormatted: money(soldToday),
          paidToday,
          paidTodayFormatted: money(paidToday),
          paidPercent: dailyGoal > 0 ? (paidToday / dailyGoal) * 100 : monthRealized >= monthGoal && monthGoal > 0 ? 100 : 0,
          conversionPending: Math.max(0, soldToday - paidToday),
          conversionPendingFormatted: money(Math.max(0, soldToday - paidToday)),
          status: text(headers, data, ['STATUS']),
          insight: text(headers, data, ['INSIGHT'])
        });
      }
    }
  }

  if (!summary) throw new Error('Linha TOTAL da DIÁRIA ESTÁTICA não encontrada.');
  if (!coordinators.length) throw new Error('Resumo de coordenadoras não encontrado na DIÁRIA ESTÁTICA.');
  if (!stores.length) throw new Error('Blocos de lojas não encontrados na DIÁRIA ESTÁTICA.');

  return { summary, coordinators, stores, updateLabel, baseDate, businessDaysInMonth };
}

function parseSummaryRow(headers, row, rowNumber) {
  const context = `DIÁRIA ESTÁTICA linha ${rowNumber} (${row[0]})`;
  const monthRealized = requiredValue(headers, row, ['REALIZADO (PAGO + GERENCIAL)', 'REALIZADO'], context);
  const monthGoal = requiredValue(headers, row, ['META'], context);
  const dailyGoal = requiredValue(headers, row, DAILY_HEADERS, context);
  const soldToday = requiredValue(headers, row, ['VENDIDO HOJE'], context);
  const paidToday = requiredValue(headers, row, TODAY_HEADERS, context);

  return {
    monthRealized,
    monthGoal,
    monthPercent: achievedPercent(headers, row, monthGoal, context),
    dailyGoal,
    soldToday,
    paidToday,
    status: text(headers, row, ['STATUS'])
  };
}

function parseProjection(values) {
  const rows = [];
  const flatText = values.flat().map((cell) => String(cell ?? '').trim()).filter(Boolean);
  const updateLabel = flatText.find((text) => /^Atualizado às\s+/i.test(text)) || '';
  let headerIndex = -1;
  let headers = [];

  for (let index = 0; index < values.length; index += 1) {
    const candidate = (values[index] || []).map(normalize);
    if (candidate[0] === 'COORDENADORA' && candidate.includes('% PROJETADO')) {
      headerIndex = index;
      headers = candidate;
      break;
    }
  }

  if (headerIndex < 0) {
    throw new Error('Cabeçalho consolidado da PROJEÇÃO DE META não encontrado.');
  }

  for (let index = headerIndex + 1; index < values.length; index += 1) {
    const row = values[index] || [];
    const name = String(row[0] || '').trim();
    const key = normalize(name);

    if (!name || key.startsWith('COORDENACAO')) break;

    rows.push({
      name,
      monthRealized: nullableNumber(rawValue(headers, row, ['REALIZADO'])),
      monthGoal: nullableNumber(rawValue(headers, row, ['META'])),
      projectionPercent: nullablePercent(rawValue(headers, row, ['% PROJETADO'])),
      dailyGoal: nullableNumber(rawValue(headers, row, DAILY_HEADERS)),
      paidToday: nullableNumber(rawValue(headers, row, TODAY_HEADERS))
    });
  }

  if (!rows.length) {
    throw new Error('Resumo de projeção por coordenação não encontrado na PROJEÇÃO DE META.');
  }

  return { rows, updateLabel, warning: '' };
}

function emptyProjection(message = '') {
  return {
    rows: [],
    updateLabel: '',
    warning: message ? `Projeção mensal indisponível: ${message}` : ''
  };
}

function calculateRecoveryToday(item, businessDaysInMonth) {
  const { monthGoal, monthRealized, paidToday, dailyGoal } = item;
  if (
    ![monthGoal, monthRealized, paidToday, dailyGoal, businessDaysInMonth].every(Number.isFinite) ||
    monthGoal <= 0 || monthRealized < 0 || paidToday < 0 || dailyGoal < 0 ||
    !Number.isInteger(businessDaysInMonth) || businessDaysInMonth <= 0 ||
    monthRealized + 0.01 < paidToday
  ) return null;

  const realizedUntilYesterday = Math.max(0, monthRealized - paidToday);
  if (dailyGoal === 0) return realizedUntilYesterday >= monthGoal ? 0 : null;

  // The current projection is a frozen previous-day snapshot and can use a
  // different day index. The sheet's daily goal explicitly uses realized
  // through yesterday (monthRealized - realizedToday), including recognition.
  // Invert that same daily-goal formula; do not infer a day from stale projection.
  const remainingDays = (monthGoal - realizedUntilYesterday) / dailyGoal;
  const roundedRemainingDays = Math.round(remainingDays);
  if (
    Math.abs(remainingDays - roundedRemainingDays) > 0.1 ||
    roundedRemainingDays < 1 || roundedRemainingDays > businessDaysInMonth
  ) return null;
  const businessDayNumber = businessDaysInMonth - roundedRemainingDays + 1;

  return Math.max(0, dailyGoal * businessDayNumber - realizedUntilYesterday);
}

function patchPayload(base, operational, projection) {
  const total = operational.summary;
  const paidToday = total.paidToday;
  const soldToday = total.soldToday;
  const dailyGoal = total.dailyGoal;
  const dailyGap = Math.max(0, dailyGoal - paidToday);
  const soldGap = Math.max(0, dailyGoal - soldToday);
  // Net operational gap, not an account-level pending-payment reconciliation:
  // realizedToday can include prior sales and authorized managerial recognition.
  const pending = Math.max(0, soldToday - paidToday);
  const actualMonthDelta = total.monthRealized - total.monthGoal;
  const projectionByName = new Map(projection.rows.map((item) => [normalize(item.name), item]));

  const projectionMatches = operational.coordinators.map((item) => ({
    operational: item,
    projection: projectionByName.get(normalize(item.name)) || null
  }));
  const missingProjectionNames = projectionMatches
    .filter(({ projection: item }) => !item || !Number.isFinite(item.projectionPercent))
    .map(({ operational: item }) => item.name);
  const hasCompleteProjection = projectionMatches.length > 0 && missingProjectionNames.length === 0;
  const projectedMonthAmount = hasCompleteProjection
    ? projectionMatches.reduce((sum, { operational: item, projection: projected }) => sum + (item.monthGoal * projected.projectionPercent / 100), 0)
    : null;
  const monthProjectionPercent = hasCompleteProjection && total.monthGoal > 0
    ? (projectedMonthAmount / total.monthGoal) * 100
    : null;
  const monthProjectionGap = monthProjectionPercent === null ? null : projectedMonthAmount - total.monthGoal;

  const zeroStores = operational.stores
    .filter((store) => store.soldToday <= 0)
    .sort((a, b) => b.dailyGoal - a.dailyGoal)
    .map((store) => ({
      name: store.name,
      responsible: store.responsible,
      responsibleLabel: 'COORDENADORA',
      reason: 'Sem venda hoje',
      dailyGoal: store.dailyGoal,
      dailyGoalFormatted: money(store.dailyGoal),
      monthGoal: store.monthGoal,
      monthGoalFormatted: money(store.monthGoal)
    }));

  const responsiblePerformance = operational.coordinators.map((item) => {
    const coordinatorStores = operational.stores.filter((store) => normalize(store.responsible) === normalize(item.name));
    const zeroCount = coordinatorStores.filter((store) => store.soldToday <= 0).length;
    const dailyPercent = item.dailyGoal > 0
      ? (item.paidToday / item.dailyGoal) * 100
      : item.monthPercent >= 100 ? 100 : 0;
    const actualDelta = item.monthRealized - item.monthGoal;
    const projectionRow = projectionByName.get(normalize(item.name));
    const projectionPercent = Number.isFinite(projectionRow?.projectionPercent) ? projectionRow.projectionPercent : null;
    const projectionAmount = projectionPercent === null ? null : item.monthGoal * projectionPercent / 100;
    const projectionGap = projectionAmount === null ? null : projectionAmount - item.monthGoal;
    const projectionRisk = projectionPercent === null ? true : projectionPercent < 85;
    const recoveryToday = calculateRecoveryToday(item, operational.businessDaysInMonth);

    return {
      name: item.name,
      responsibleLabel: 'COORDENADORA',
      productionToday: item.paidToday,
      productionTodayFormatted: money(item.paidToday),
      paidToday: item.paidToday,
      paidTodayFormatted: money(item.paidToday),
      soldToday: item.soldToday,
      soldTodayFormatted: money(item.soldToday),
      conversionPending: Math.max(0, item.soldToday - item.paidToday),
      conversionPendingFormatted: money(Math.max(0, item.soldToday - item.paidToday)),
      dailyGoal: item.dailyGoal,
      dailyGoalFormatted: money(item.dailyGoal),
      dailyGap: Math.max(0, item.dailyGoal - item.paidToday),
      dailyGapFormatted: money(Math.max(0, item.dailyGoal - item.paidToday)),
      dailyPercent,
      monthGoal: item.monthGoal,
      monthGoalFormatted: money(item.monthGoal),
      monthRealized: item.monthRealized,
      monthRealizedFormatted: money(item.monthRealized),
      recoveryToday,
      monthPercent: projectionPercent,
      monthAchievedPercent: item.monthPercent,
      monthProjectionPercent: projectionPercent,
      monthProjectionAmount: projectionAmount,
      monthProjectionAmountFormatted: projectionAmount === null ? '' : money(projectionAmount),
      monthProjectionGap: projectionGap,
      monthProjectionGapFormatted: projectionGap === null ? '' : signedMoney(projectionGap),
      monthDelta: item.monthPercent,
      monthDeltaFormatted: `${formatPercent(item.monthPercent)} cumprido`,
      monthActualGap: actualDelta,
      monthActualGapFormatted: signedMoney(actualDelta),
      projectionGapFormatted: projectionGap === null ? '' : signedMoney(projectionGap),
      zeroCount,
      storeCount: coordinatorStores.length,
      status: item.status,
      risk: projectionRisk || zeroCount >= 3 ? 'Risco elevado' : zeroCount > 0 || dailyPercent < 100 ? 'Atenção' : 'Controlado',
      priority: zeroCount ? 'Atuar nas lojas zeradas' : 'Acompanhar operação',
      diagnosis: projectionPercent === null
        ? `${zeroCount} loja(s) zerada(s), ${formatPercent(item.monthPercent)} da meta cumprida e projeção indisponível.`
        : `${zeroCount} loja(s) zerada(s), ${formatPercent(item.monthPercent)} cumprido e projeção mensal de ${formatPercent(projectionPercent)}.`
    };
  });

  const paidPercent = dailyGoal > 0 ? (paidToday / dailyGoal) * 100 : 0;
  const soldPercent = dailyGoal > 0 ? (soldToday / dailyGoal) * 100 : 0;
  const rhythmLabel = paidToday >= dailyGoal
    ? 'DIÁRIA ENTREGUE'
    : pending > 0
      ? 'CONVERSÃO É A PRIORIDADE'
      : 'ACELERAR PRODUÇÃO';
  const rhythmDescription = paidToday >= dailyGoal
    ? `${money(paidToday)} realizados contra diária de ${money(dailyGoal)}`
    : `${money(pending)} de saldo vendido x realizado • ${money(soldGap)} ainda faltam em vendas para a diária`;
  const warnings = [projection.warning];

  if (missingProjectionNames.length) {
    warnings.push(`Sem projeção mensal para: ${missingProjectionNames.join(', ')}.`);
  }

  const warning = warnings.filter(Boolean).join(' ');
  const updatedAt = latestUpdateHour(operational.updateLabel, projection.updateLabel) || base.updatedAt;

  return {
    ...base,
    ok: true,
    source: 'gestao-preditiva-diaria-estatica+projecao-meta',
    version: 'RADAR_V1_6_PROJECAO_E_CUMPRIMENTO',
    viewVersion: 'RADAR_V1_6',
    updatedAt,
    date: operational.baseDate || base.date,
    summary: {
      ...(base.summary || {}),
      productionToday: paidToday,
      productionTodayFormatted: money(paidToday),
      paidToday,
      paidTodayFormatted: money(paidToday),
      soldToday,
      soldTodayFormatted: money(soldToday),
      conversionPending: pending,
      conversionPendingFormatted: money(pending),
      activeStores: operational.stores.filter((store) => store.soldToday > 0).length,
      paidActiveStores: operational.stores.filter((store) => store.paidToday > 0).length,
      totalStores: operational.stores.length,
      zeroStores: zeroStores.length,
      zeroPaidStores: operational.stores.filter((store) => store.paidToday <= 0).length
    },
    goal: {
      ...(base.goal || {}),
      dailyGoal,
      dailyGoalFormatted: money(dailyGoal),
      dailyGap,
      dailyGapFormatted: money(dailyGap),
      dailyPercent: paidPercent,
      soldGap,
      soldGapFormatted: money(soldGap),
      soldPercent,
      conversionPending: pending,
      conversionPendingFormatted: money(pending),
      monthGoal: total.monthGoal,
      monthGoalFormatted: money(total.monthGoal),
      monthRealized: total.monthRealized,
      monthRealizedFormatted: money(total.monthRealized),
      monthPercent: monthProjectionPercent,
      monthAchievedPercent: total.monthPercent,
      monthGap: Math.max(0, total.monthGoal - total.monthRealized),
      monthGapFormatted: money(Math.max(0, total.monthGoal - total.monthRealized)),
      monthProjectionPercent,
      monthProjectionAmount: projectedMonthAmount,
      monthProjectionAmountFormatted: projectedMonthAmount === null ? '' : money(projectedMonthAmount),
      monthProjectionGap,
      monthProjectionGapFormatted: monthProjectionGap === null ? '' : signedMoney(monthProjectionGap),
      projectionFormatted: monthProjectionPercent === null ? '' : formatPercent(monthProjectionPercent),
      projectionGap: monthProjectionGap,
      projectionGapFormatted: monthProjectionPercent === null ? '' : `+${formatPercent(total.monthPercent)} cumprido`,
      actualGap: actualMonthDelta,
      actualGapFormatted: signedMoney(actualMonthDelta)
    },
    rhythm: {
      label: rhythmLabel,
      tone: paidToday >= dailyGoal ? 'positive' : 'attention',
      percent: Math.round(paidPercent),
      description: rhythmDescription
    },
    responsiblePerformance,
    regionalPerformance: responsiblePerformance,
    operationalStores: operational.stores,
    zeroStores,
    aiReading: {
      status: 'DETERMINISTIC',
      generatedAt: updatedAt,
      text: buildDiagnosis(responsiblePerformance),
      priorityResponsible: highestRisk(responsiblePerformance)?.name || ''
    },
    ticker: [
      `Realizado hoje: ${money(paidToday)}`,
      `Vendido hoje: ${money(soldToday)}`,
      `Falta hoje: ${money(dailyGap)}`,
      monthProjectionPercent === null
        ? `Meta cumprida: ${formatPercent(total.monthPercent)}`
        : `Projeção do mês: ${formatPercent(monthProjectionPercent)} • cumprido: ${formatPercent(total.monthPercent)}`
    ],
    counts: {
      ...(base.counts || {}),
      zeroStores: zeroStores.length,
      operationalStores: operational.stores.length,
      soldActiveStores: operational.stores.filter((store) => store.soldToday > 0).length,
      paidActiveStores: operational.stores.filter((store) => store.paidToday > 0).length
    },
    missingData: missingProjectionNames.map((name) => `PROJEÇÃO MENSAL ${name}`),
    warning
  };
}

function buildDiagnosis(rows) {
  const risk = highestRisk(rows);
  if (!risk) return 'Sem leitura consolidada por coordenação nesta atualização.';

  if (!Number.isFinite(risk.monthProjectionPercent)) {
    return `${risk.name} concentra o maior risco por ${risk.zeroCount} loja(s) zerada(s); projeção mensal indisponível.`;
  }

  return `${risk.name} concentra o maior risco: projeção de ${formatPercent(risk.monthProjectionPercent)}, ${formatPercent(risk.monthAchievedPercent)} da meta cumprida e ${risk.zeroCount} loja(s) zerada(s).`;
}

function highestRisk(rows) {
  return [...rows].sort((a, b) => riskScore(b) - riskScore(a))[0];
}

function riskScore(row) {
  const projectionPenalty = Number.isFinite(row.monthProjectionPercent)
    ? Math.max(0, 100 - row.monthProjectionPercent) * 10
    : 1500;
  return projectionPenalty + row.zeroCount * 100 + Math.max(0, 100 - row.dailyPercent);
}

function findBaseDate(values) {
  for (const row of values) {
    if (normalize(row?.[0]) === 'DATA BASE') return formatDate(row?.[1]);
  }
  return '';
}

function rawValue(headers, row, names) {
  for (const name of names) {
    const index = headers.indexOf(name);
    if (index >= 0) return row[index];
  }
  return null;
}

function assertHeader(headers, names, rowNumber) {
  if (!names.some(name => headers.includes(name))) {
    throw new Error(`DIÁRIA ESTÁTICA linha ${rowNumber}: cabeçalho ausente (${names.join(' / ')}).`);
  }
}

function requiredByPrefix(headers, row, prefix, context, excluded = []) {
  const index = headers.findIndex(header => !excluded.includes(header) &&
    (header === prefix || header.startsWith(prefix + ' ')));
  return requiredNumber(index < 0 ? null : row[index], `${context}: ${index < 0 ? prefix : headers[index]}`);
}

function requiredValue(headers, row, names, context) {
  return requiredNumber(rawValue(headers, row, names), `${context}: ${names.join(' / ')}`);
}

function requiredNumber(input, context) {
  const parsed = nullableNumber(input);
  if (parsed === null) throw new Error(`${context}: valor numérico ausente ou inválido.`);
  return parsed;
}

function achievedPercent(headers, row, monthGoal, context) {
  const raw = rawValue(headers, row, PERCENT_HEADERS);
  const parsed = nullablePercent(raw);
  if (parsed !== null) return parsed;
  // A zero monthly target has no meaningful percentage. Do not invent a zero.
  if (monthGoal === 0 && (raw === null || raw === undefined || raw === '')) return null;
  throw new Error(`${context}: percentual atingido ausente ou inválido.`);
}

function text(headers, row, names) {
  const result = rawValue(headers, row, names);
  return result === null || result === undefined ? '' : String(result).trim();
}

function nullableNumber(input) {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  if (typeof input !== 'string') return null;
  const raw = input.trim().replace(/^R\$\s*/, '').replace(/\s*%$/, '').trim();
  if (!raw) return null;
  // Google returns numbers for UNFORMATTED_VALUE. Accept numeric strings
  // from legacy fixtures, but never coerce an error, dash or blank into zero.
  let normalized;
  if (/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+),\d+$/.test(raw)) {
    normalized = raw.replace(/\./g, '').replace(',', '.');
  } else if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
    normalized = raw;
  } else {
    return null;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function nullablePercent(input) {
  const parsed = nullableNumber(input);
  if (parsed === null) return null;
  if (typeof input === 'string' && input.trim().endsWith('%')) return parsed;
  return Math.abs(parsed) <= 2 ? parsed * 100 : parsed;
}

function money(input) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(input || 0));
}

function signedMoney(input) {
  const numericValue = Number(input || 0);
  if (Math.abs(numericValue) < 0.005) return 'R$ 0,00';
  return `${numericValue > 0 ? '+' : '-'}${money(Math.abs(numericValue))}`;
}

function formatPercent(input) {
  if (!Number.isFinite(input)) return 'indisponível';
  return `${input.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

function cleanStoreName(input) {
  return String(input || '')
    .replace(/^\d+\s*-\s*/i, '')
    .replace(/^help!\s*-?\s*/i, '')
    .replace(/^([A-Z]{2})\s*-\s*/i, '')
    .replace(/^([A-Z]{2})\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalize(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function extractHour(input) {
  const match = String(input || '').match(/(\d{1,2})h(\d{2})/i);
  return match ? `${match[1].padStart(2, '0')}h${match[2]}` : '';
}

function latestUpdateHour(...inputs) {
  return inputs
    .map(extractHour)
    .filter(Boolean)
    .sort((a, b) => hourToMinutes(b) - hourToMinutes(a))[0] || '';
}

function hourToMinutes(input) {
  const match = String(input || '').match(/(\d{2})h(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
}

function formatDate(input) {
  if (typeof input === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(input.trim())) return input.trim();
  if (typeof input === 'number') {
    const date = new Date(Date.UTC(1899, 11, 30) + input * 86400000);
    return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ }).format(date);
  }
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('pt-BR', { timeZone: TZ }).format(date);
}

export { parseDailyOperational, parseSummaryRow, parseProjection, emptyProjection, patchPayload, calculateRecoveryToday, formatDate, requiredNumber };
