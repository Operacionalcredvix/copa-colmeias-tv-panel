// Narrow business rule for December 2026. No production values or DB access.
export function canReconcileDecemberCalendar(row, calendar) {
  const old = row?.calendar || {};
  const priorCalculation = old.calculationDays ?? old.businessDays;
  return row?.competence === '2026-12' &&
    (old.businessDays === 22 || old.businessDays === 20) &&
    priorCalculation === old.businessDays &&
    calendar?.businessDays === 20 && calendar.calculationDays === 19 &&
    old.start === '2026-12-01' && old.end === '2026-12-31' &&
    old.start === calendar.start && old.end === calendar.end &&
    old.elapsedPrevious === calendar.elapsedPrevious && old.elapsedToday === calendar.elapsedToday;
}

export function isUnreconciledDecemberCalendar(competence, calendar) {
  return competence === '2026-12' && calendar?.businessDays === 20 &&
    calendar.calculationDays !== 19;
}
