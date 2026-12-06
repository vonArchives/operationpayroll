import { supabase } from "@/lib/supabaseClient";
import { groupLoansByEmployee, deductForPeriod } from "@/lib/cashAdvanceUtils";

/**
 * Recalculate the cash advance deduction on an employee's Pending payroll
 * periods from their current active advances.
 *
 * Deductions are first set when a payroll month is created, so without this
 * an advance added, edited, paid or deleted afterwards would never reach the
 * periods that already exist. Approved and Sent periods are left alone so an
 * approved payslip never changes underneath the approver.
 *
 * @returns {Promise<{ updated: number, error?: string }>}
 */
export async function syncCashAdvanceDeductions(empId) {
  const [loansRes, periodsRes] = await Promise.all([
    supabase
      .from("cash_advances")
      .select("id, emp_id, total_amount, present_paid, per_period_deduction, start_date, created_at")
      .eq("emp_id", empId)
      .eq("status", "active")
      .eq("is_deleted", false)
      .order("created_at", { ascending: true }),
    supabase
      .from("payroll_period")
      .select("pr_period_id, date_to, status, payroll_deductions ( cash_advance )")
      .eq("emp_id", empId)
      .neq("status", "Sent")
      .order("date_to", { ascending: true }),
  ]);

  if (loansRes.error) return { updated: 0, error: loansRes.error.message };
  if (periodsRes.error) return { updated: 0, error: periodsRes.error.message };

  // Running balances, continued period by period (oldest first). Approved
  // periods keep their amount but still use up balance so later Pending
  // periods don't deduct money that is already planned.
  const loans = groupLoansByEmployee(loansRes.data || [])[empId] || [];
  const updates = [];

  for (const period of periodsRes.data || []) {
    const planned = deductForPeriod(loans, period.date_to);
    if (period.status !== "Pending") continue;

    const ded = Array.isArray(period.payroll_deductions)
      ? period.payroll_deductions[0]
      : period.payroll_deductions;
    const current = Number(ded?.cash_advance) || 0;
    if (Math.abs(current - planned) < 0.005) continue;

    updates.push(
      supabase
        .from("payroll_deductions")
        .update({ cash_advance: planned })
        .eq("pr_period_id", period.pr_period_id)
    );
  }

  const results = await Promise.all(updates);
  const failed = results.find((r) => r.error);
  return failed ? { updated: 0, error: failed.error.message } : { updated: updates.length };
}
