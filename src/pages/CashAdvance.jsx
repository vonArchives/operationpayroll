import { useState, useMemo } from "react";
import { useCashAdvances } from "@/hooks/useCashAdvances";
import { formatCurrency } from "@/lib/payrollUtils";
import { summarizeAdvances } from "@/lib/cashAdvanceUtils";
import CashAdvanceDetailsModal from "@/components/cashadvance/CashAdvanceDetailsModal";
import CashAdvanceModal from "@/components/cashadvance/CashAdvanceModal";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard, ProgressBar } from "@/components/ui/stat-card";
import { EmptyState } from "@/components/ui/empty-state";
import { StatCardsSkeleton } from "@/components/ui/page-skeletons";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, X, Plus, Wallet, Loader2, HandCoins, TrendingUp, AlertCircle, ChevronRight } from "lucide-react";

export default function CashAdvance() {
  const {
    records,
    employees,
    loading,
    mutationLoading,
    createRecord,
    updateRecord,
    recordPayment,
    deleteRecord,
  } = useCashAdvances();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState("new");
  const [selectedRecord, setSelectedRecord] = useState(null);

  const filteredRecords = useMemo(() => {
    let data = [...records];

    const term = search.trim().toLowerCase();
    if (term) {
      data = data.filter((r) =>
        r.employee_name.toLowerCase().includes(term)
      );
    }

    if (statusFilter !== "all") {
      data = data.filter((r) => r.status === statusFilter);
    }

    return data;
  }, [records, search, statusFilter]);

  // One card per employee, holding all of their advances (oldest first).
  // Employees with an outstanding balance come first, then by name.
  const employeeGroups = useMemo(() => {
    const map = new Map();
    filteredRecords.forEach((r) => {
      if (!map.has(r.emp_id)) {
        map.set(r.emp_id, { emp_id: r.emp_id, employee_name: r.employee_name, position: r.position, records: [] });
      }
      map.get(r.emp_id).records.push(r);
    });
    const groups = [...map.values()];
    groups.forEach((g) =>
      g.records.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    );
    const hasActive = (g) => g.records.some((r) => r.status === "active");
    return groups.sort(
      (a, b) => hasActive(b) - hasActive(a) || a.employee_name.localeCompare(b.employee_name)
    );
  }, [filteredRecords]);

  // Employee whose details modal is open. Derived from the latest groups so
  // it refreshes after an edit/payment, and closes if their advances are gone.
  const [detailsEmpId, setDetailsEmpId] = useState(null);
  const detailsGroup = employeeGroups.find((g) => g.emp_id === detailsEmpId) || null;

  const summary = useMemo(() => {
    const active = records.filter((r) => r.status === "active");
    return {
      totalLoans: records.length,
      activeLoans: active.length,
      activeEmployees: new Set(active.map((r) => r.emp_id)).size,
      totalAmount: records.reduce((s, r) => s + r.total_amount, 0),
      totalPaid: records.reduce((s, r) => s + r.present_paid, 0),
      totalBalance: records.reduce(
        (s, r) => s + (r.total_amount - r.present_paid),
        0
      ),
    };
  }, [records]);

  const handleNew = () => {
    setSelectedRecord(null);
    setModalMode("new");
    setModalOpen(true);
  };

  const handleEdit = (record) => {
    setSelectedRecord(record);
    setModalMode("edit");
    setModalOpen(true);
  };

  const handlePayment = (record) => {
    setSelectedRecord(record);
    setModalMode("payment");
    setModalOpen(true);
  };

  const handleComplete = async (record) => {
    await updateRecord(record.id, {
      ...record,
      status: "completed",
      present_paid: record.total_amount,
    });
  };

  const handleModalSubmit = async (data) => {
    let success = false;

    if (modalMode === "new") {
      success = await createRecord(data);
    } else if (modalMode === "edit" && selectedRecord) {
      success = await updateRecord(selectedRecord.id, data);
    } else if (modalMode === "payment" && selectedRecord) {
      success = await recordPayment(selectedRecord.id, data.amount);
    }

    if (success) setModalOpen(false);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Cash Advance"
        description="Track employee loans and payment progress."
        actions={
          <Button onClick={handleNew}>
            <Plus />
            New cash advance
          </Button>
        }
      />

      {/* Summary Cards */}
      {loading ? (
        <StatCardsSkeleton />
      ) : (
      <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active loans" value={summary.activeLoans} icon={Wallet} tone="primary" hint={`${summary.activeEmployees} ${summary.activeEmployees === 1 ? "employee" : "employees"} · ${summary.totalLoans} total`} />
        <StatCard label="Total loaned" value={formatCurrency(summary.totalAmount)} icon={HandCoins} />
        <StatCard
          label="Total collected"
          value={formatCurrency(summary.totalPaid)}
          icon={TrendingUp}
          tone="success"
          hint={summary.totalAmount ? `${Math.round((summary.totalPaid / summary.totalAmount) * 100)}% repaid` : undefined}
        >
          <ProgressBar value={summary.totalAmount ? (summary.totalPaid / summary.totalAmount) * 100 : 0} />
        </StatCard>
        <StatCard label="Outstanding" value={formatCurrency(summary.totalBalance)} icon={AlertCircle} tone="danger" />
      </div>
      )}

      {/* Controls */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            type="text"
            placeholder="Search by employee..."
            className="pl-9 pr-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground transition-colors"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex w-fit rounded-lg border bg-card p-0.5 shadow-sm">
          {["all", "active", "completed"].map((f) => (
            <button
              key={f}
              onClick={() => setStatusFilter(f)}
              className={`rounded-md px-3 py-1 text-sm font-medium capitalize transition-colors ${
                statusFilter === f
                  ? "bg-secondary text-secondary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Employee list */}
      {loading ? (
        <Card>
          <CardContent className="space-y-3 p-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4">
                <Skeleton className="h-9 w-48" />
                <Skeleton className="h-5 flex-1" />
                <Skeleton className="h-5 w-24" />
              </div>
            ))}
          </CardContent>
        </Card>
      ) : filteredRecords.length === 0 ? (
        <Card>
          <EmptyState
            icon={Wallet}
            title="No cash advances found"
            hint={
              records.length === 0
                ? "Create a new cash advance to get started."
                : "Try adjusting your search or filters."
            }
            action={
              records.length === 0 && (
                <Button variant="outline" onClick={handleNew}>
                  <Plus />
                  New cash advance
                </Button>
              )
            }
            className="py-14"
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Total Loan</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Per Period</TableHead>
                  <TableHead className="hidden text-right lg:table-cell">Paid</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead className="hidden w-40 sm:table-cell">Progress</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {employeeGroups.map((group) => {
                  const s = summarizeAdvances(group.records);
                  const open = () => setDetailsEmpId(group.emp_id);
                  return (
                    <TableRow
                      key={group.emp_id}
                      tabIndex={0}
                      role="button"
                      aria-label={`View cash advances for ${group.employee_name}`}
                      className="cursor-pointer"
                      onClick={open}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          open();
                        }
                      }}
                    >
                      <TableCell>
                        <p className="font-medium text-foreground">{group.employee_name}</p>
                        <p className="text-xs text-muted-foreground">{group.position}</p>
                      </TableCell>
                      <TableCell>
                        <Badge variant={s.activeCount > 0 ? "default" : "success"}>
                          {s.activeCount > 0 ? `${s.activeCount} active` : "Completed"}
                        </Badge>
                        {group.records.length > 1 && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {group.records.length} advances
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="hidden text-right md:table-cell">{formatCurrency(s.total)}</TableCell>
                      <TableCell className="hidden text-right md:table-cell">{formatCurrency(s.perPeriod)}</TableCell>
                      <TableCell className="hidden text-right text-green-600 lg:table-cell">
                        {formatCurrency(s.paid)}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-red-600">
                        {formatCurrency(s.balance)}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <div className="flex items-center gap-2">
                          <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-primary" style={{ width: `${s.progress}%` }} />
                          </div>
                          <span className="w-9 text-right text-xs text-muted-foreground">
                            {Math.round(s.progress)}%
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}

      {/* Details for the clicked employee */}
      <CashAdvanceDetailsModal
        group={detailsGroup}
        open={!!detailsGroup}
        onClose={() => setDetailsEmpId(null)}
        onEdit={handleEdit}
        onPayment={handlePayment}
        onComplete={handleComplete}
        onDelete={deleteRecord}
      />

      {/* Modal */}
      <CashAdvanceModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        mode={modalMode}
        record={selectedRecord}
        employees={employees}
        onSubmit={handleModalSubmit}
        loading={mutationLoading}
      />
    </div>
  );
}
