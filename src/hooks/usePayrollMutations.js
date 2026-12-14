import { useCallback } from "react";
import { supabase } from "@/lib/supabaseClient";
import { computePayroll } from "@/lib/payrollUtils";
import { groupLoansByEmployee, deductForPeriod, allocatePayment } from "@/lib/cashAdvanceUtils";
import { toast } from "sonner";

export function usePayrollMutations(dispatch, employees, setMutationLoading, refreshPayrollData) {
  const editPayroll = useCallback(
    async (id, updatedFields, performedBy, period = "period1") => {
      setMutationLoading(true);
      try {
        const emp = employees.find((e) => e.id === id);
        const pr_period_id = emp?.[`pr_period_id_${period}`];
        if (!pr_period_id) {
          toast.error("Could not find payroll record");
          return false;
        }

        const basicpayMap = {
          daily_pay: "daily_pay",
          work_days: "work_days",
          monthly_pay: "monthly_pay",
        };
        const additionsMap = {
          holiday_days: "holiday_days",
          holiday_pay: "holiday_pay",
          snwh_days: "snwh_days",
          snwh_pay: "snwh_pay",
          wellness_allowance: "wellness_alw",
          communication_allowance: "comms_alw",
          birthday_allowance: "birthday_alw",
          commission: "commission",
          allowance: "allowance",
          bonuses: "bonus",
          thirteenth_month_pay: "thirteenth_mp",
        };
        const deductionsMap = {
          cash_advance: "cash_advance",
          sss: "sss",
          philhealth: "phil_health",
          pagibig: "pag_ibig",
          hmo: "hmo",
          others: "others",
        };

        const basicpayFields = {};
        const additionsFields = {};
        const deductionsFields = {};

        const holiday_remarks = updatedFields.holiday_remarks ?? "";
        const snwh_remarks = updatedFields.snwh_remarks ?? "";
        const commission_remarks = updatedFields.commission_remarks ?? "";
        const earnings_remarks = updatedFields.earnings_remarks ?? "";
        const deductions_remarks = updatedFields.deductions_remarks ?? "";

        Object.entries(updatedFields).forEach(([key, val]) => {
          if (basicpayMap[key]) basicpayFields[basicpayMap[key]] = val;
          else if (additionsMap[key]) additionsFields[additionsMap[key]] = val;
          else if (deductionsMap[key]) deductionsFields[deductionsMap[key]] = val;
        });

        // Auto-compute holiday_pay and snwh_pay from days when days changed and pay was not explicitly overridden
        const empPayroll = emp[`payroll_${period}`] || {};
        const dailyPay = updatedFields.daily_pay ?? empPayroll.daily_pay ?? 0;
        const dailyPayNum = Number(dailyPay) || 0;

        if (updatedFields.holiday_days !== undefined && updatedFields.holiday_pay === undefined) {
          const holidayDays = Number(updatedFields.holiday_days) || 0;
          additionsFields.holiday_pay = holidayDays * dailyPayNum;
          updatedFields.holiday_pay = additionsFields.holiday_pay;
        }
        
        // --- NEW: Auto-compute PhilHealth if monthly_pay changes ---
        const monthlyPay = updatedFields.monthly_pay ?? empPayroll.monthly_pay ?? 0;
        const monthlyPayNum = Number(monthlyPay) || 0;

        if (updatedFields.monthly_pay !== undefined && updatedFields.philhealth === undefined) {
          // If monthly pay was edited, recalculate PhilHealth
          deductionsFields.phil_health = ((monthlyPayNum / 2) * 0.05) / 2;
          updatedFields.philhealth = deductionsFields.phil_health; 
        }

        const workDays = updatedFields.work_days ?? empPayroll.work_days ?? 0;
        const workDaysNum = Number(workDays) || 0;

        // NEW: Fixed 26-day calculation. Only recalculates if monthly_pay changes.
        if (updatedFields.monthly_pay !== undefined && updatedFields.daily_pay === undefined) {
          basicpayFields.daily_pay = monthlyPayNum > 0 ? (monthlyPayNum / 26) : 0;
          updatedFields.daily_pay = basicpayFields.daily_pay;
        }

        // 1. Sanitize numeric inputs only
        const sanitizeForDB = (fields) => {
          const sanitized = {};
          Object.entries(fields).forEach(([k, v]) => {
            sanitized[k] = v === "" || Number.isNaN(Number(v)) ? 0 : Number(v);
          });
          return sanitized;
        };

        const safeBasic = sanitizeForDB(basicpayFields);
        const safeAdds = sanitizeForDB(additionsFields);
        const safeDeducts = sanitizeForDB(deductionsFields);

        // 2. Queue up all database updates
        const updates = [];
        if (Object.keys(safeBasic).length > 0)
          updates.push(
            supabase.from("payroll_basicpay")
              .upsert({ ...safeBasic, pr_period_id }, { onConflict: "pr_period_id" })
          );

        if (Object.keys(safeAdds).length > 0)
          updates.push(
            supabase.from("payroll_additions")
              .upsert({ ...safeAdds, pr_period_id }, { onConflict: "pr_period_id" })
          );

        if (Object.keys(safeDeducts).length > 0)
          updates.push(
            supabase.from("payroll_deductions")
              .upsert({ ...safeDeducts, pr_period_id }, { onConflict: "pr_period_id" })
          );

        // ALWAYS upsert the remarks using the new table
        updates.push(
          supabase.from("payroll_remarks")
            .upsert({
              pr_period_id,
              holiday_remarks,
              snwh_remarks,
              commission_remarks,
              earnings_remarks,
              deductions_remarks
            }, { onConflict: "pr_period_id" })
        );

        const changes = {};
        Object.entries(updatedFields).forEach(([key, val]) => {
          const oldVal = emp[`payroll_${period}`]?.[key];
          if (oldVal !== val) changes[key] = { from: oldVal, to: val };
        });

        // 3. Execute all updates simultaneously
        const results = await Promise.all(updates);
        const errors = results.filter((r) => r.error);
        if (errors.length > 0) {
          toast.error("Failed to save: " + errors.map((e) => e.error.message).join(", "));
          return false;
        }

        const currentPayroll = emp[`payroll_${period}`] || {};
        const merged = { ...currentPayroll, ...updatedFields };
        const computed = computePayroll(merged);

        const { error: periodError } = await supabase
          .from("payroll_period")
          .update({
            basicpay_total: computed.total_basic_pay,
            additions_total: computed.total_earnings - computed.total_basic_pay,
            deductions_total: computed.total_deductions,
            net_pay: computed.net_pay,
          })
          .eq("pr_period_id", pr_period_id);

        if (periodError) {
          toast.error("Saved fields but failed to update totals: " + periodError.message);
          return false;
        }

        const { error: auditError } = await supabase.from("audit_log").insert({
          employee_id: id,
          pr_period_id,
          action: "Payroll Edited",
          performed_by: performedBy,
          changes,
        });

        if (auditError) {
          toast.error("Saved but audit log failed: " + auditError.message);
          return false;
        }

        dispatch({ type: "EDIT_PAYROLL", payload: { id, updatedFields, period } });

        const logEntry = {
          id: crypto.randomUUID(),
          action: "Payroll Edited",
          performedBy,
          timestamp: new Date().toISOString(),
          changes,
        };
        dispatch({ type: "ADD_AUDIT_LOG", payload: { id, period, logEntry } });
        toast.success("Payroll updated");
        if (refreshPayrollData) refreshPayrollData();
        return true;
      } finally {
        setMutationLoading(false);
      }
    },
    [employees, setMutationLoading, dispatch, refreshPayrollData]
  );

  const approvePayroll = useCallback(
    async (id, performedBy, approverId, period = "period1") => {
      setMutationLoading(true);
      try {
        const emp = employees.find((e) => e.id === id);
        const pr_period_id = emp?.[`pr_period_id_${period}`];
        if (!pr_period_id) {
          toast.error("Could not find payroll record");
          return false;
        }

        const updateData = { status: "Approved" };
        if (approverId != null) updateData.approved_by = approverId;

        const { error } = await supabase
          .from("payroll_period")
          .update(updateData)
          .eq("pr_period_id", pr_period_id);

        if (error) {
          toast.error("Failed to approve: " + error.message);
          return false;
        }

        const { error: auditError } = await supabase.from("audit_log").insert({
          employee_id: id,
          pr_period_id,
          action: "Approved",
          performed_by: performedBy,
        });

        if (auditError) {
          toast.error("Approved but audit log failed: " + auditError.message);
          return false;
        }

        dispatch({ type: "APPROVE_PAYROLL", payload: { id, performedBy, period } });

        const logEntry = {
          id: crypto.randomUUID(),
          action: "Approved",
          performedBy,
          timestamp: new Date().toISOString(),
          changes: {},
        };
        dispatch({ type: "ADD_AUDIT_LOG", payload: { id, period, logEntry } });
        toast.success("Payroll approved");
        return true;
      } finally {
        setMutationLoading(false);
      }
    },
    [employees, setMutationLoading, dispatch]
  );

  const unapprovePayroll = useCallback(
    async (id, performedBy, period = "period1") => {
      setMutationLoading(true);
      try {
        const emp = employees.find((e) => e.id === id);
        const pr_period_id = emp?.[`pr_period_id_${period}`];
        if (!pr_period_id) {
          toast.error("Could not find payroll record");
          return false;
        }

        const { error } = await supabase
          .from("payroll_period")
          .update({ status: "Pending", approved_by: null })
          .eq("pr_period_id", pr_period_id);

        if (error) {
          toast.error("Failed to unapprove: " + error.message);
          return false;
        }

        const { error: auditError } = await supabase.from("audit_log").insert({
          employee_id: id,
          pr_period_id,
          action: "Unapproved",
          performed_by: performedBy,
        });

        if (auditError) {
          toast.error("Unapproved but audit log failed: " + auditError.message);
          return false;
        }

        dispatch({ type: "UNAPPROVE_PAYROLL", payload: { id, performedBy, period } });

        const logEntry = {
          id: crypto.randomUUID(),
          action: "Unapproved",
          performedBy,
          timestamp: new Date().toISOString(),
          changes: {},
        };
        dispatch({ type: "ADD_AUDIT_LOG", payload: { id, period, logEntry } });
        toast.success("Payroll unapproved");
        return true;
      } finally {
        setMutationLoading(false);
      }
    },
    [employees, setMutationLoading, dispatch]
  );

  const sendPayroll = useCallback(
    async (performedBy, period = "period1") => {
      setMutationLoading(true);
      try {
        const periodIds = employees
          .map((e) => e[`pr_period_id_${period}`])
          .filter(Boolean);

        // Cash advance deductions to record once this period is sent.
        // Skip anyone already sent so a deduction is never applied twice.
        const caPayments = employees
          .filter((e) => e[`pr_period_id_${period}`] && e[`status_${period}`] !== "Sent")
          .map((e) => ({
            emp_id: e.id,
            amount: Number(e[`payroll_${period}`]?.cash_advance) || 0,
            date_to: e[`payroll_${period}`]?.date_to,
          }))
          .filter((p) => p.amount > 0);

        const { error } = await supabase
          .from("payroll_period")
          .update({ status: "Sent" })
          .in("pr_period_id", periodIds);

        if (error) {
          toast.error("Failed to send payroll: " + error.message);
          return false;
        }

        // Apply each employee's cash advance deduction to their active
        // advances (oldest first) so the balances on the Cash Advance page drop.
        if (caPayments.length > 0) {
          const { data: openLoans, error: loanError } = await supabase
            .from("cash_advances")
            .select("id, emp_id, total_amount, present_paid, per_period_deduction, start_date, created_at")
            .in("emp_id", caPayments.map((p) => p.emp_id))
            .eq("status", "active")
            .eq("is_deleted", false)
            .order("created_at", { ascending: true });

          const loansByEmp = groupLoansByEmployee(openLoans || []);
          const loanUpdates = caPayments.flatMap((p) => allocatePayment(loansByEmp[p.emp_id], p.amount, p.date_to));
          const results = loanError
            ? [{ error: loanError }]
            : await Promise.all(
                loanUpdates.map(({ id, ...fields }) =>
                  supabase.from("cash_advances").update(fields).eq("id", id)
                )
              );
          const failed = results.find((r) => r.error);
          if (failed) {
            toast.error("Payroll sent, but cash advance balances were not fully updated: " + failed.error.message);
          }
        }

        const auditEntries = employees
          .map((e) => ({
            employee_id: e.id,
            pr_period_id: e[`pr_period_id_${period}`],
            action: "Payroll Sent",
            performed_by: performedBy,
          }))
          .filter((entry) => entry.pr_period_id);

        const { error: auditError } = await supabase.from("audit_log").insert(auditEntries);

        if (auditError) {
          toast.error("Sent but audit log failed: " + auditError.message);
          return false;
        }

        dispatch({ type: "SEND_PAYROLL", payload: { performedBy, period } });

        employees.forEach((emp) => {
          const logEntry = {
            id: crypto.randomUUID(),
            action: "Payroll Sent",
            performedBy,
            timestamp: new Date().toISOString(),
            changes: {},
          };
          dispatch({ type: "ADD_AUDIT_LOG", payload: { id: emp.id, period, logEntry } });
        });
        toast.success("Payroll sent successfully");
        return true;
      } finally {
        setMutationLoading(false);
      }
    },
    [employees, setMutationLoading, dispatch]
  );

  const createPayrollMonth = useCallback(async (yearMonth) => {
      const [year, month] = yearMonth.split("-").map(Number);

      const period1From = `${yearMonth}-01`;
      const period1To = `${yearMonth}-15`;
      const lastDay = new Date(year, month, 0).getDate();
      const period2From = `${yearMonth}-16`;
      const period2To = `${yearMonth}-${lastDay}`;

      // Check if payroll already exists
      const { data: existing } = await supabase
        .from("payroll_period")
        .select("pr_period_id")
        .eq("date_from", period1From)
        .limit(1);

      if (existing && existing.length > 0) {
        return { success: false, error: "Payroll for this month already exists." };
      }

      // Fetch all employees
      const { data: emps, error: empError } = await supabase
        .from("employee")
        .select("emp_id")
        .neq("role", "devAdmin");

      if (empError) return { success: false, error: empError.message };

      // Fetch all active cash advances ---
      const { data: activeLoans, error: loanError } = await supabase
        .from("cash_advances")
        .select("id, emp_id, total_amount, present_paid, per_period_deduction, start_date, created_at")
        .eq("status", "active")
        .eq("is_deleted", false)
        .lte("start_date", period2To) // Only fetch loans that started before the end of this month
        .order("created_at", { ascending: true });

      if (loanError) return { success: false, error: loanError.message };

      // All of each employee's active loans, oldest first, with running balances
      const loanMap = groupLoansByEmployee(activeLoans || []);

      // --- NEW: Fetch previous basic pay for all employees ---
      // We order by date_to descending so the first record we see for an employee is their most recent!
      const { data: prevPeriods } = await supabase
        .from("payroll_period")
        .select(`
          emp_id,
          date_to,
          payroll_basicpay ( monthly_pay, daily_pay, work_days )
        `)
        .lt("date_to", period1From) 
        .order("date_to", { ascending: false });

      // Build a dictionary of the most recent pay rates
      const prevBasicPayMap = {};
      prevPeriods?.forEach((p) => {
        // If we haven't logged this employee yet, this is their newest past record
        if (!prevBasicPayMap[p.emp_id] && p.payroll_basicpay) {
          // Supabase sometimes returns joins as an array or object depending on FK constraints
          const bp = Array.isArray(p.payroll_basicpay) ? p.payroll_basicpay[0] : p.payroll_basicpay;
          
          if (bp) {
            prevBasicPayMap[p.emp_id] = {
              monthly_pay: Number(bp.monthly_pay) || 0,
              daily_pay: Number(bp.daily_pay) || 0,
              work_days: Number(bp.work_days) || 0,
            };
          }
        }
      });
      // -------------------------------------------

      const periods = [];
      emps.forEach((emp) => {
        periods.push({ emp_id: emp.emp_id, date_from: period1From, date_to: period1To, status: "Pending" });
        periods.push({ emp_id: emp.emp_id, date_from: period2From, date_to: period2To, status: "Pending" });
      });

      // IMPORTANT: Added emp_id and date_to to the select so we can map deductions properly
      const { data: insertedPeriods, error: periodError } = await supabase
        .from("payroll_period")
        .insert(periods)
        .select("pr_period_id, emp_id, date_to"); 

      if (periodError) return { success: false, error: periodError.message };

      // --- UPDATED: Inject the carried-over basic pay ---
      const basicpayRows = insertedPeriods.map((p) => {
        const prevPay = prevBasicPayMap[p.emp_id] || { monthly_pay: 0, daily_pay: 0, work_days: 0 };
        const mPay = Number(prevPay.monthly_pay) || 0;
        const wDays = Number(prevPay.work_days) || 0;

        return {
          pr_period_id: p.pr_period_id, 
          monthly_pay: mPay,
          // Keep a manually edited daily rate; fall back to the 26-day rate
          daily_pay: Number(prevPay.daily_pay) > 0 ? Number(prevPay.daily_pay) : (mPay > 0 ? (mPay / 26) : 0),
          work_days: wDays,
        };
      });

      const additionsRows = insertedPeriods.map((p) => ({
        pr_period_id: p.pr_period_id, holiday_days: 0, holiday_pay: 0, snwh_days: 0,
        snwh_pay: 0, wellness_alw: 0, comms_alw: 0, birthday_alw: 0, commission: 0,
        allowance: 0, bonus: 0, thirteenth_mp: 0,
      }));

      const remarksRows = insertedPeriods.map((p) => ({
        pr_period_id: p.pr_period_id, holiday_remarks: "", snwh_remarks: "", commission_remarks: "", earnings_remarks: "", deductions_remarks: "",
      }));

      // Sort to guarantee Period 1 is processed before Period 2
      insertedPeriods.sort((a, b) => a.date_to.localeCompare(b.date_to));

      // --- UPDATED: Calculate Deductions (Cash Advance + PhilHealth) ---
      const deductionsRows = insertedPeriods.map((p) => {
        // Sum of every active loan's per-period deduction
        const autoDeduct = deductForPeriod(loanMap[p.emp_id], p.date_to);
        // Fetch the carried-over monthly pay for this employee
        const prevPay = prevBasicPayMap[p.emp_id] || { monthly_pay: 0 };
        const monthlyPayNum = Number(prevPay.monthly_pay) || 0;

        // Apply the PhilHealth formula
        const autoPhilHealth = monthlyPayNum > 0 
          ? ((monthlyPayNum / 2) * 0.05) / 2 
          : 0;

        return {
          pr_period_id: p.pr_period_id, 
          cash_advance: autoDeduct,
          sss: 0, 
          phil_health: autoPhilHealth, 
          pag_ibig: 0, 
          hmo: 0,
          others: 0,
        };
      });
      // ---------------------------------------------------------

      const [basicpayResult, additionsResult, deductionsResult, remarksResult] = await Promise.all([
        supabase.from("payroll_basicpay").insert(basicpayRows),
        supabase.from("payroll_additions").insert(additionsRows),
        supabase.from("payroll_deductions").insert(deductionsRows),
        supabase.from("payroll_remarks").insert(remarksRows),
      ]);

      if (basicpayResult.error) return { success: false, error: basicpayResult.error.message };
      if (additionsResult.error) return { success: false, error: additionsResult.error.message };
      if (deductionsResult.error) return { success: false, error: deductionsResult.error.message };
      if (remarksResult.error) return { success: false, error: remarksResult.error.message };

      return { success: true };
    }, []);

  const generatePayrollForNewEmployee = useCallback(async (empId) => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const monthStr = `${year}-${String(month).padStart(2, '0')}`;

    const period1From = `${monthStr}-01`;
    const period1To = `${monthStr}-15`;
    const lastDay = new Date(year, month, 0).getDate();
    const period2From = `${monthStr}-16`;
    const period2To = `${monthStr}-${lastDay}`;

    const { data: existingGlobal } = await supabase
      .from("payroll_period")
      .select("pr_period_id")
      .eq("date_from", period1From)
      .limit(1);

    if (!existingGlobal || existingGlobal.length === 0) {
      return { success: true, skipped: true };
    }

    // Fetch all of their active loans, oldest first
    const { data: activeLoans } = await supabase
      .from("cash_advances")
      .select("id, emp_id, total_amount, present_paid, per_period_deduction, start_date, created_at")
      .eq("emp_id", empId)
      .eq("status", "active")
      .eq("is_deleted", false)
      .lte("start_date", period2To)
      .order("created_at", { ascending: true });

    const loans = groupLoansByEmployee(activeLoans || [])[empId] || [];

    // --- NEW: Fetch previous basic pay for this specific employee ---
    const { data: prevPeriods } = await supabase
      .from("payroll_period")
      .select(`
        date_to,
        payroll_basicpay ( monthly_pay, daily_pay, work_days )
      `)
      .eq("emp_id", empId)
      .lt("date_to", period1From)
      .order("date_to", { ascending: false })
      .limit(1); // We only need the single most recent period

    let prevBasicPay = { monthly_pay: 0, daily_pay: 0, work_days: 0 };
    if (prevPeriods && prevPeriods.length > 0 && prevPeriods[0].payroll_basicpay) {
        const bp = Array.isArray(prevPeriods[0].payroll_basicpay) 
          ? prevPeriods[0].payroll_basicpay[0] 
          : prevPeriods[0].payroll_basicpay;
        if (bp) {
            prevBasicPay = {
              monthly_pay: Number(bp.monthly_pay) || 0,
              daily_pay: Number(bp.daily_pay) || 0,
              work_days: Number(bp.work_days) || 0,
            };
        }
    }
    // ----------------------------------------------------------------

    const periods = [
      { emp_id: empId, date_from: period1From, date_to: period1To, status: "Pending" },
      { emp_id: empId, date_from: period2From, date_to: period2To, status: "Pending" }
    ];

    const { data: insertedPeriods, error: periodError } = await supabase
      .from("payroll_period")
      .insert(periods)
      .select("pr_period_id, date_to"); // ADDED date_to

    if (periodError) return { success: false, error: periodError.message };

    // --- UPDATED: Inject the carried-over basic pay ---
    const basicpayRows = insertedPeriods.map((p) => {
      const mPay = Number(prevBasicPay.monthly_pay) || 0;
      const wDays = Number(prevBasicPay.work_days) || 0;

      return {
        pr_period_id: p.pr_period_id, 
        monthly_pay: mPay,
        // Keep a manually edited daily rate; fall back to the 26-day rate
        daily_pay: Number(prevBasicPay.daily_pay) > 0 ? Number(prevBasicPay.daily_pay) : (mPay > 0 ? (mPay / 26) : 0),
        work_days: wDays,
      }
    });

    const additionsRows = insertedPeriods.map((p) => ({
      pr_period_id: p.pr_period_id, holiday_days: 0, holiday_pay: 0, snwh_days: 0, 
      snwh_pay: 0, wellness_alw: 0, comms_alw: 0, birthday_alw: 0, commission: 0, 
      allowance: 0, bonus: 0, thirteenth_mp: 0,
    }));

    const remarksRows = insertedPeriods.map((p) => ({
      pr_period_id: p.pr_period_id, holiday_remarks: "", snwh_remarks: "", commission_remarks: "", earnings_remarks: "", deductions_remarks: "",
    }));

    // Sort to guarantee Period 1 is processed before Period 2
    insertedPeriods.sort((a, b) => a.date_to.localeCompare(b.date_to));

    // --- UPDATED: Calculate Deductions (Cash Advance + PhilHealth) ---
    const deductionsRows = insertedPeriods.map((p) => {
      // Sum of every active loan's per-period deduction
      const autoDeduct = deductForPeriod(loans, p.date_to);

      const monthlyPayNum = Number(prevBasicPay.monthly_pay) || 0;

      // Apply the PhilHealth formula
      const autoPhilHealth = monthlyPayNum > 0 
        ? ((monthlyPayNum / 2) * 0.05) / 2 
        : 0;

      return {
        pr_period_id: p.pr_period_id, 
        cash_advance: autoDeduct, 
        sss: 0, 
        phil_health: autoPhilHealth, 
        pag_ibig: 0, 
        hmo: 0, 
        others: 0,
      };
    });
    // ---------------------------------

    const [bRes, aRes, dRes, rRes] = await Promise.all([
      supabase.from("payroll_basicpay").insert(basicpayRows),
      supabase.from("payroll_additions").insert(additionsRows),
      supabase.from("payroll_deductions").insert(deductionsRows),
      supabase.from("payroll_remarks").insert(remarksRows),
    ]);

    if (bRes.error) return { success: false, error: bRes.error.message };
    if (aRes.error) return { success: false, error: aRes.error.message };
    if (dRes.error) return { success: false, error: dRes.error.message };
    if (rRes.error) return { success: false, error: rRes.error.message };

    return { success: true, skipped: false };
  }, []);

  return {
    editPayroll,
    approvePayroll,
    unapprovePayroll,
    sendPayroll,
    createPayrollMonth,
    generatePayrollForNewEmployee,
  };
}