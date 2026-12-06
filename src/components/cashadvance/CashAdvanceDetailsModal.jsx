import { useState } from "react";
import { formatCurrency } from "@/lib/payrollUtils";
import { summarizeAdvances, advanceBalance } from "@/lib/cashAdvanceUtils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { Pencil, PlusCircle, CheckCircle, Trash2 } from "lucide-react";

const STATUS = {
  active: { variant: "default", label: "Active" },
  completed: { variant: "success", label: "Completed" },
  cancelled: { variant: "secondary", label: "Cancelled" },
};

const formatDate = (d) =>
  new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** One advance in the modal, with its own actions. */
function AdvanceRow({ record, onEdit, onPayment, onComplete, onDelete }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { variant, label } = STATUS[record.status] || STATUS.active;
  const isCompleted = record.status === "completed";

  return (
    <div className="rounded-lg border bg-background p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-base font-semibold text-foreground">
            {formatCurrency(record.total_amount)}
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              · {formatCurrency(record.per_period_deduction)}/payday
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            {record.start_date ? `Started ${formatDate(record.start_date)} · ` : ""}
            Paid {formatCurrency(record.present_paid)} · Balance{" "}
            <span className={isCompleted ? "" : "font-medium text-red-600"}>
              {formatCurrency(advanceBalance(record))}
            </span>
          </p>
        </div>
        <Badge variant={variant}>{label}</Badge>
      </div>

      {record.remarks && (
        <p className="mt-2 border-l-2 border-border pl-3 text-xs italic text-muted-foreground">
          {record.remarks}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => onEdit(record)}>
          <Pencil className="h-3 w-3" />
          Edit
        </Button>
        {!isCompleted && (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => onPayment(record)}>
            <PlusCircle className="h-3 w-3" />
            Payment
          </Button>
        )}
        {!isCompleted && (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => onComplete(record)}>
            <CheckCircle className="h-3 w-3" />
            Complete
          </Button>
        )}
        {confirmDelete ? (
          <>
            <Button
              variant="destructive"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                onDelete(record.id);
                setConfirmDelete(false);
              }}
            >
              Confirm
            </Button>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="h-3 w-3" />
            Delete
          </Button>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, className }) {
  return (
    <div className="rounded-lg bg-muted p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-xl font-bold ${className || "text-foreground"}`}>{value}</p>
    </div>
  );
}

/**
 * All of one employee's cash advances: combined totals on top, then each
 * advance (oldest first) with its own actions.
 */
export default function CashAdvanceDetailsModal({
  group,
  open,
  onClose,
  onEdit,
  onPayment,
  onComplete,
  onDelete,
}) {
  if (!group) return null;
  const { employee_name, position, records } = group;
  const s = summarizeAdvances(records);
  const allPaid = s.balance <= 0;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90vh] w-[95vw] max-w-5xl gap-6 overflow-y-auto p-6 sm:p-8">
        <DialogHeader>
          <div className="flex items-center gap-3 pr-6">
            <DialogTitle className="text-2xl">{employee_name}</DialogTitle>
            <Badge variant={s.activeCount > 0 ? "default" : "success"}>
              {s.activeCount > 0 ? `${s.activeCount} active` : "Completed"}
            </Badge>
          </div>
          <DialogDescription>{position}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-6 lg:grid-cols-[340px_1fr] lg:gap-8">
        {/* Left: combined summary */}
        <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <Metric label="Total Loan" value={formatCurrency(s.total)} />
          <Metric label="Per Period" value={formatCurrency(s.perPeriod)} />
          <Metric label="Paid So Far" value={formatCurrency(s.paid)} className="text-green-600" />
          <Metric label="Balance" value={formatCurrency(s.balance)} className="text-red-600" />
        </div>

        {/* Progress */}
        <div>
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              {allPaid ? (
                <span className="font-medium text-green-600">Fully paid</span>
              ) : s.periodsLeft > 0 ? (
                <>
                  <span className="font-medium text-foreground">{s.periodsLeft} paydays</span> left (~
                  {s.monthsLeft} months)
                </>
              ) : (
                "Progress"
              )}
            </span>
            <span className="font-medium">{Math.round(s.progress)}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${s.progress}%` }} />
          </div>
        </div>
        </div>

        {/* Right: individual advances */}
        <div className="space-y-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {records.length === 1 ? "1 advance" : `${records.length} advances`}
          </p>
          {records.map((record) => (
            <AdvanceRow
              key={record.id}
              record={record}
              onEdit={onEdit}
              onPayment={onPayment}
              onComplete={onComplete}
              onDelete={onDelete}
            />
          ))}
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
