/**
 * Cash advance helpers shared by payroll creation, payroll sending,
 * and the Cash Advance page. An employee can have several active
 * advances; they are always handled together, oldest first.
 */

const remainingOf = (loan) =>
  Math.max(0, (Number(loan.total_amount) || 0) - (Number(loan.present_paid) || 0));

/**
 * Combined figures for one employee's advances, used by the Cash Advance
 * list and its details modal. Active advances are paid down in parallel,
 * so the longest one decides how many paydays are left.
 */
export function summarizeAdvances(records = []) {
  const active = records.filter((r) => r.status === "active");
  const total = records.reduce((s, r) => s + (Number(r.total_amount) || 0), 0);
  const paid = records.reduce((s, r) => s + (Number(r.present_paid) || 0), 0);
  const balance = records.reduce((s, r) => s + remainingOf(r), 0);
  const perPeriod = active.reduce(
    (s, r) => s + Math.min(Number(r.per_period_deduction) || 0, remainingOf(r)),
    0
  );
  const periodsLeft = Math.max(
    0,
    ...active.map((r) =>
      r.per_period_deduction > 0 ? Math.ceil(remainingOf(r) / r.per_period_deduction) : 0
    )
  );
  return {
    activeCount: active.length,
    total,
    paid,
    balance,
    perPeriod,
    progress: total > 0 ? Math.min(100, (paid / total) * 100) : 0,
    periodsLeft,
    monthsLeft: Math.ceil(periodsLeft / 2),
  };
}

export { remainingOf as advanceBalance };

/**
 * Group loans by employee, keeping each group oldest first and adding a
 * running `remaining` balance to each loan (copies, input is not mutated).
 */
export function groupLoansByEmployee(loans = []) {
  const map = {};
  [...loans]
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))
    .forEach((loan) => {
      (map[loan.emp_id] ||= []).push({ ...loan, remaining: remainingOf(loan) });
    });
  return map;
}

/**
 * Total cash advance to deduct for one pay period. Every active advance that
 * has started by `dateTo` deducts its own per-period amount (capped at what is
 * left). Mutates each loan's `remaining` so a second period continues from it.
 */
export function deductForPeriod(loans = [], dateTo) {
  let total = 0;
  loans.forEach((loan) => {
    if (loan.remaining <= 0) return;
    if (loan.start_date && dateTo && loan.start_date > dateTo) return;
    const amount = Math.min(Number(loan.per_period_deduction) || 0, loan.remaining);
    loan.remaining -= amount;
    total += amount;
  });
  return Number(total.toFixed(2));
}

/**
 * Spread a paid amount across an employee's advances. Each advance first gets
 * its own per-period amount (oldest first, same as deductForPeriod), so an
 * unedited deduction lands exactly where it was planned. Anything left over,
 * e.g. an admin raised the deduction, then goes to the oldest balance first.
 * Returns the row updates to save: [{ id, present_paid, status }].
 */
export function allocatePayment(loans = [], amount, dateTo) {
  let left = Number(amount) || 0;
  const paid = new Map();
  const balance = (loan) => remainingOf(loan) - (paid.get(loan.id) || 0);
  const give = (loan, cap) => {
    const pay = Math.min(left, cap, balance(loan));
    if (pay <= 0) return;
    paid.set(loan.id, (paid.get(loan.id) || 0) + pay);
    left -= pay;
  };

  const started = loans.filter((l) => !l.start_date || !dateTo || l.start_date <= dateTo);
  started.forEach((loan) => give(loan, Number(loan.per_period_deduction) || 0));
  loans.forEach((loan) => give(loan, Infinity));

  return loans
    .filter((loan) => paid.get(loan.id) > 0)
    .map((loan) => {
      const present_paid = Number(((Number(loan.present_paid) || 0) + paid.get(loan.id)).toFixed(2));
      return {
        id: loan.id,
        present_paid,
        status: present_paid >= Number(loan.total_amount) ? "completed" : "active",
      };
    });
}
