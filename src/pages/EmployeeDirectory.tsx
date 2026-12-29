
import { todayYMD } from '../utils/date';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { appConfirm } from '../utils/appConfirm';
import {
  Search,
  UserPlus,
  Upload,
  X,
  Camera,
  Edit,
  Trash2,
  Save,
  ShieldCheck,
  BadgeCheck,
  Mail,
  RefreshCw,
  AlertCircle,
  Eye,
  EyeOff,
  Hash,
  Building2,
  Users,
  Key,
  FileSpreadsheet,
  FileDown,
  Filter,
  CheckSquare,
  Square,
  ChevronDown,
  UserX,
  UserCheck,
  AlertTriangle,
} from 'lucide-react';
import { hrService } from '../services/hrService';
import { organizationService } from '../services/organization.service';
import { Employee, Team, User, Shift } from '../types';
import { useSubscription } from '../context/SubscriptionContext';
import HelpButton from '../components/onboarding/HelpButton';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useToast } from '../context/ToastContext';
import { reportingManagerId, reportsToForTeam } from '../utils/reportingLine';
import { csvCell } from '../utils/csv';
import { downloadFile } from '../utils/downloadFile';
import { avatarSrc } from '../utils/avatar';


const getScaledLogoDims = (dataUrl: string, maxSize: number): Promise<{ w: number; h: number }> =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const ratio = Math.min(maxSize / img.naturalWidth, maxSize / img.naturalHeight);
      resolve({ w: img.naturalWidth * ratio, h: img.naturalHeight * ratio });
    };
    img.onerror = () => resolve({ w: maxSize, h: maxSize });
    img.src = dataUrl;
  });

const DirectorySkeleton = () => (
  <div className="bg-white rounded-2xl p-4 sm:p-5 shadow-sm border border-slate-100 animate-pulse space-y-5">
    <div className="flex items-start gap-4">
      <div className="w-12 h-12 sm:w-14 sm:h-14 md:w-16 md:h-16 rounded-2xl bg-slate-100"></div>
      <div className="flex-1 space-y-2">
        <div className="h-5 bg-slate-100 rounded w-3/4"></div>
        <div className="h-3 bg-slate-50 rounded w-1/2"></div>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-3">
      <div className="h-10 bg-slate-50 rounded-2xl"></div>
      <div className="h-10 bg-slate-50 rounded-2xl"></div>
    </div>
  </div>
);

interface EmployeeDirectoryProps {
  user: User;
  /** When provided, opens the employee detail modal for this employee ID on mount */
  selectedEmployeeId?: string;
}

const EmployeeDirectory: React.FC<EmployeeDirectoryProps> = ({ user, selectedEmployeeId }) => {
  const { showToast } = useToast();
  // Keeps the search hint readable at 320px without shortening it on desktop.
  const isNarrow = useMediaQuery('(max-width: 479px)', false);
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'HR';
  const isManager = user?.role === 'MANAGER' || user?.role === 'TEAM_LEAD' || user?.role === 'MANAGEMENT';
  // Every role now has a (server-scoped) directory: ADMIN/HR see the org,
  // managerial roles see their team, EMPLOYEE sees "My Teammates".
  const isEmployee = user?.role === 'EMPLOYEE';
  const canListDirectory = isAdmin || isManager || isEmployee;

  // Subscription check
  const { canPerformAction } = useSubscription();
  const canWrite = canPerformAction('write');

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState<Employee | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const [depts, setDepts] = useState<string[]>([]);
  const [desigs, setDesigs] = useState<string[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [isGeneratingCSV, setIsGeneratingCSV] = useState(false);
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  const [selectedExportDepts, setSelectedExportDepts] = useState<string[]>([]);
  const [showDeptFilter, setShowDeptFilter] = useState(false);
  const [orgInfo, setOrgInfo] = useState<{ name: string; address: string; logoDataUrl: string | null }>({ name: '', address: '', logoDataUrl: null });

  // Confirmation dialog state for delete / offboard / reactivate
  const [confirmAction, setConfirmAction] = useState<{ type: 'delete' | 'offboard' | 'reactivate'; employee: Employee } | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // Dialog semantics / focus management for the three directory overlays.
  const viewDialog = useDialogA11y({
    open: showViewModal !== null,
    onClose: () => setShowViewModal(null),
  });
  const formDialog = useDialogA11y({
    open: showModal,
    onClose: () => setShowModal(false),
  });
  const confirmDialog = useDialogA11y({
    open: confirmAction !== null,
    onClose: () => handleCancelAction(),
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const fetchEmployees = async () => {
    if (!canListDirectory) {
      // Unknown/unauthorised role: do not fire a directory request.
      setEmployees([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const data = await hrService.getEmployees();
      const teamsList = await hrService.getTeams();
      setTeams(teamsList);

      let filteredData = data;

      if (!isAdmin) {
        if (isManager) {
          // STRICT MANAGER LOGIC:
          // 1. Find teams where I am the Leader
          const myLedTeamIds = teamsList.filter(t => t.leaderId === user.id).map(t => t.id);

          // 2. Show employees who are in those teams OR report directly to me
          filteredData = data.filter(e =>
            (e.teamId && myLedTeamIds.includes(e.teamId)) ||
            (e.lineManagerId === user.id)
          );
        } else {
          // EMPLOYEE LOGIC: self + teammates (the API already scopes to the
          // team, but filtering here also keeps the UI honest if that ever
          // changes). With no team assigned, at least the employee's own card
          // is shown instead of an empty page.
          filteredData = data.filter(e => e.id === user.id || (!!user.teamId && e.teamId === user.teamId));
        }
      }
      setEmployees(filteredData);
    } catch (err: any) {
      // 403 is an expected authorization outcome for lower roles — quiet.
      if (err?.status !== 403) console.error("Error fetching employees:", err);
      setEmployees([]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    const loadInitialData = async () => {
      await fetchEmployees();
      if (isAdmin) {
        const [departmentsList, designationsList, shiftsList] = await Promise.all([
          hrService.getDepartments(),
          hrService.getDesignations(),
          hrService.getShifts()
        ]);
        setDepts(departmentsList);
        setDesigs(designationsList);
        setShifts(shiftsList);

        try {
          const branding = await organizationService.getOrgBranding();
          setOrgInfo(branding);
        } catch (e) { console.warn("Failed to fetch org info for PDF header"); }
      }
    };
    loadInitialData();

    const unsubscribe = hrService.subscribe(() => {
      fetchEmployees();
    });
    return () => { unsubscribe(); };
  }, [isAdmin, isManager, canListDirectory, user?.teamId, user?.id]);

  // Deep link: open employee detail modal when selectedEmployeeId is provided
  useEffect(() => {
    if (selectedEmployeeId && employees.length > 0 && !isLoading) {
      const emp = employees.find(e => e.id === selectedEmployeeId);
      if (emp) {
        setShowViewModal(emp);
      }
    }
  }, [selectedEmployeeId, employees, isLoading]);

  const initialNewEmpState = {
    name: '',
    email: '',
    employeeId: '',
    username: '',
    password: '',
    nid: '',
    role: 'EMPLOYEE' as any,
    department: '',
    designation: '',
    avatar: '',
    joiningDate: todayYMD(),
    mobile: '',
    emergencyContact: '',
    salary: 0,
    employmentType: 'PERMANENT' as any,
    location: 'Nagercoil',
    workType: 'OFFICE' as any,
    lineManagerId: '',
    teamId: '',
    shiftId: ''
  };

  const [formState, setFormState] = useState(initialNewEmpState);

  const filtered = useMemo(() => {
    return employees.filter(emp =>
      (emp.name || '').toLowerCase().includes(debouncedSearch.toLowerCase()) ||
      (emp.employeeId || '').toLowerCase().includes(debouncedSearch.toLowerCase()) ||
      (emp.department || '').toLowerCase().includes(debouncedSearch.toLowerCase()) ||
      (emp.designation || '').toLowerCase().includes(debouncedSearch.toLowerCase()) ||
      (emp.email || '').toLowerCase().includes(debouncedSearch.toLowerCase())
    );
  }, [employees, debouncedSearch]);

  const toggleExportDept = (dept: string) => {
    setSelectedExportDepts(prev => prev.includes(dept) ? prev.filter(d => d !== dept) : [...prev, dept]);
  };

  const exportData = useMemo(() => {
    if (selectedExportDepts.length === 0) return filtered;
    return filtered.filter(emp => selectedExportDepts.includes(emp.department || 'Unassigned'));
  }, [filtered, selectedExportDepts]);

  const getExportFilename = (ext: string) => {
    if (selectedExportDepts.length === 0 || selectedExportDepts.length === depts.length) return `Grace Wood Industry_Employee_Directory.${ext}`;
    if (selectedExportDepts.length === 1) return `Grace Wood Industry_${selectedExportDepts[0].replace(/\s+/g, '_')}_Directory.${ext}`;
    return `Grace Wood Industry_${selectedExportDepts.length}_Departments_Directory.${ext}`;
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setFormState({ ...formState, avatar: reader.result as string });
      };
      reader.readAsDataURL(file);
    }
  };

  const handleOpenAdd = () => {
    if (!isAdmin) return;
    setEditingId(null);
    setFormError(null);
    const defaultShift = shifts.find(s => s.isDefault);
    const newFormState = {
      ...initialNewEmpState,
      department: depts[0] || 'Unassigned',
      designation: desigs[0] || 'New Employee',
      shiftId: defaultShift?.id || ''
    };
    setFormState(newFormState);
    setShowModal(true);
  };

  const handleOpenEdit = (emp: Employee) => {
    if (!isAdmin) return;
    setEditingId(emp.id);
    setFormError(null);

    setFormState({
      name: emp.name || '',
      email: emp.email || '',
      employeeId: emp.employeeId || '',
      username: emp.username || '',
      password: '', // Password intentionally empty on edit load
      nid: emp.nid || '',
      role: (emp.role || 'EMPLOYEE') as any,
      department: emp.department || '',
      designation: emp.designation || '',
      avatar: emp.avatar || '',
      joiningDate: emp.joiningDate || todayYMD(),
      mobile: emp.mobile || '',
      emergencyContact: emp.emergencyContact || '',
      salary: emp.salary || 0,
      employmentType: emp.employmentType || 'PERMANENT',
      location: emp.location || '',
      workType: emp.workType || 'OFFICE',
      lineManagerId: reportingManagerId(emp.id, emp.lineManagerId) || '',
      teamId: emp.teamId || '',
      shiftId: emp.shiftId || ''
    });
    setShowModal(true);
  };

  // The server rejects self-delete (and self-offboard would revoke your own
  // login), so the current user's own card must never offer those actions.
  const isOwnCard = (emp: Employee) => emp.id === user.id;

  const handleDelete = (emp: Employee) => {
    if (!isAdmin) return;
    if (isOwnCard(emp)) {
      showToast('You cannot delete your own account. Ask another administrator.', 'error');
      return;
    }
    setConfirmAction({ type: 'delete', employee: emp });
  };

  const handleOffboard = (emp: Employee) => {
    if (!isAdmin) return;
    if (isOwnCard(emp)) {
      showToast('You cannot offboard your own account. Ask another administrator.', 'error');
      return;
    }
    setConfirmAction({ type: 'offboard', employee: emp });
  };

  const handleReactivate = (emp: Employee) => {
    if (!isAdmin) return;
    setConfirmAction({ type: 'reactivate', employee: emp });
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    setIsProcessing(true);
    try {
      const { type, employee } = confirmAction;
      if (type === 'delete') {
        await hrService.deleteEmployee(employee.id);
        showToast(`${employee.name} has been permanently deleted`, 'success');
      } else if (type === 'offboard') {
        await hrService.offboardEmployee(employee.id);
        showToast(`${employee.name} has been offboarded — login access revoked`, 'success');
      } else if (type === 'reactivate') {
        await hrService.reactivateEmployee(employee.id);
        showToast(`${employee.name} has been reactivated`, 'success');
      }
      setConfirmAction(null);
    } catch (err: any) {
      showToast(err.message || 'Action failed', 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCancelAction = () => {
    setConfirmAction(null);
  };

  const handleActivate = async (emp: Employee) => {
    if (!isAdmin) return;
    if (!(await appConfirm({ title: 'Activate Account', message: `Activate ${emp.name}'s account? This confirms their email so they can log in immediately.`, confirmText: 'Activate', danger: false }))) return;
    const result = await hrService.activateUser(emp.id);
    if (result.success) {
      showToast(`${emp.name} activated`, 'success');
      await fetchEmployees();
    } else {
      showToast(result.message, 'error');
    }
  };

  const failSubmit = (message: string) => {
    setFormError(message);
    showToast(message, 'error');
    // The form body scrolls (max-h-80vh); reset it so the error is visible.
    formRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isAdmin) return;

    // Explicit validation (the form is noValidate) so failures are always
    // surfaced as a visible, human-readable message instead of a native
    // tooltip that can be scrolled out of view in this tall modal.
    const name = String(formState.name || '').trim();
    const email = String(formState.email || '').trim().toLowerCase();
    const employeeId = String(formState.employeeId || '').trim();
    const password = String((formState as any).password || '');

    const missing: string[] = [];
    if (!name) missing.push('Full name');
    if (!employeeId) missing.push('Official employee ID');
    if (!email) missing.push('Work email');
    if (!editingId && !password) missing.push('Initial password');
    if (missing.length > 0) {
      failSubmit('Please fill in: ' + missing.join(', ') + '.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      failSubmit('Work email doesn\'t look valid — e.g. name@company.com.');
      return;
    }
    if (!editingId && password.length < 8) {
      failSubmit('Initial password must be at least 8 characters.');
      return;
    }
    if (!editingId) {
      const emailTaken = employees.some((emp) => String(emp.email || '').trim().toLowerCase() === email);
      if (emailTaken) {
        failSubmit('An employee with this work email already exists.');
        return;
      }
      const idTaken = employees.some((emp) => String(emp.employeeId || '').trim().toLowerCase() === employeeId.toLowerCase());
      if (idTaken) {
        failSubmit('This Official Employee ID is already used by another employee.');
        return;
      }
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      if (editingId) {
        await hrService.updateProfile(editingId, formState as any);
        showToast('Profile updated successfully.', 'success');
      } else {
        await hrService.addEmployee(formState as any);
        showToast('Employee provisioned successfully.', 'success');
      }
      setShowModal(false);
      fetchEmployees().catch(() => {});
    } catch (err: any) {
      // Validation failures are user-correctable — warn, don't log as errors.
      console.warn('[EmployeeDirectory] Submit error:', err?.message || err);
      failSubmit(err?.message || 'Could not save. Please check the details and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const getTeamName = (teamId?: string) => {
    if (!teamId) return 'No Team';
    return teams.find(t => t.id === teamId)?.name || 'Unknown Team';
  };

  const getShiftName = (shiftId?: string) => {
    if (!shiftId) return 'No Shift Assigned';
    const shift = shifts.find(s => s.id === shiftId);
    if (!shift) return 'Unknown Shift';
    return `${shift.name} (${shift.startTime}-${shift.endTime})`;
  };

  const downloadCSV = async () => {
    if (exportData.length === 0) return;
    setIsGeneratingCSV(true);
    try {
      const headers = ['Employee ID', 'Name', 'Email', 'Department', 'Designation', 'Role', 'Team', 'Status', 'Employment Type', 'Joining Date', 'Mobile', 'Location', 'Work Type'];
      const rows = exportData.map(emp => [
        emp.employeeId || '',
        emp.name || '',
        emp.email || '',
        emp.department || '',
        emp.designation || '',
        emp.role || '',
        getTeamName(emp.teamId),
        emp.status || '',
        emp.employmentType || '',
        emp.joiningDate || '',
        emp.mobile || '',
        emp.location || '',
        emp.workType || ''
      ]);

      // csvCell also neutralizes spreadsheet formula injection (=, +, -, @)
      const csvContent = '\uFEFF' + [headers.map(csvCell).join(','), ...rows.map(row => row.map(csvCell).join(','))].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const savedPath = await downloadFile(getExportFilename('csv'), blob, 'text/csv;charset=utf-8;');
      showToast(savedPath ? `Saved to ${savedPath}` : 'CSV downloaded', 'success');
    } catch (err) {
      console.error('CSV generation failed:', err);
    } finally {
      setIsGeneratingCSV(false);
    }
  };

  const downloadPDF = async () => {
    if (exportData.length === 0) return;
    setIsGeneratingPDF(true);
    try {
      const jsPDFModule = await import('jspdf');
      const autoTableModule = await import('jspdf-autotable');
      const jsPDF = jsPDFModule.default || jsPDFModule.jsPDF;
      if (autoTableModule.applyPlugin) autoTableModule.applyPlugin(jsPDF);

      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();

      // --- Header ---
      let cursorY = 15;
      const logoSize = 20;
      let textStartX = 14;

      if (orgInfo.logoDataUrl) {
        try {
          const logoDims = await getScaledLogoDims(orgInfo.logoDataUrl, logoSize);
          doc.addImage(orgInfo.logoDataUrl, 'PNG', 14, cursorY - 5, logoDims.w, logoDims.h);
          textStartX = 14 + logoDims.w + 6;
        } catch { /* skip logo on error */ }
      }

      if (orgInfo.name) {
        doc.setFontSize(16);
        doc.setFont('helvetica', 'bold');
        doc.text(orgInfo.name, textStartX, cursorY + 2);
      }
      if (orgInfo.address) {
        doc.setFontSize(9);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(100, 100, 100);
        doc.text(orgInfo.address, textStartX, cursorY + 9);
      }

      cursorY += Math.max(logoSize, 14) + 6;

      // --- Title ---
      doc.setFontSize(14);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 41, 59);
      const deptLabel = selectedExportDepts.length === 0 || selectedExportDepts.length === depts.length
        ? 'Employee Directory'
        : selectedExportDepts.length === 1
          ? `${selectedExportDepts[0]} Department`
          : `${selectedExportDepts.length} Departments`;
      doc.text(`${deptLabel} (${exportData.length} employees)`, 14, cursorY);
      cursorY += 8;

      // --- Summary Stats ---
      const activeCount = exportData.filter(e => e.status === 'ACTIVE').length;
      const inactiveCount = exportData.filter(e => e.status !== 'ACTIVE').length;
      const deptCounts: Record<string, number> = {};
      exportData.forEach(e => { const d = e.department || 'Unassigned'; deptCounts[d] = (deptCounts[d] || 0) + 1; });
      const deptSummary = Object.entries(deptCounts).map(([k, v]) => `${k}: ${v}`).join('    ');

      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(30, 41, 59);
      doc.text('Summary', 14, cursorY);
      cursorY += 5;
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`Total: ${exportData.length}    Active: ${activeCount}    Inactive: ${inactiveCount}`, 14, cursorY);
      cursorY += 4;
      doc.text(deptSummary, 14, cursorY);
      cursorY += 8;

      // --- Table ---
      const tableHeaders = ['ID', 'Name', 'Email', 'Department', 'Designation', 'Role', 'Team', 'Status', 'Type', 'Joining Date', 'Mobile', 'Location', 'Work Type'];
      const tableRows = exportData.map(emp => [
        emp.employeeId || '', emp.name || '', emp.email || '', emp.department || '',
        emp.designation || '', emp.role || '', getTeamName(emp.teamId), emp.status || '',
        emp.employmentType || '', emp.joiningDate || '', emp.mobile || '', emp.location || '', emp.workType || ''
      ]);

      (doc as any).autoTable({
        startY: cursorY,
        head: [tableHeaders],
        body: tableRows,
        theme: 'grid',
        headStyles: { fillColor: [79, 70, 229], textColor: 255, fontStyle: 'bold', fontSize: 7 },
        bodyStyles: { fontSize: 7, textColor: [30, 41, 59] },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        margin: { left: 14, right: 14 },
        styles: { cellPadding: 2, overflow: 'linebreak' },
      });

      // --- Footer ---
      const totalPages = (doc as any).internal.getNumberOfPages();
      const now = new Date().toLocaleString();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        const pageHeight = doc.internal.pageSize.getHeight();
        doc.setFontSize(7);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(148, 163, 184);
        doc.text(`Generated by Grace Wood Industry on ${now}`, 14, pageHeight - 8);
        doc.text(`Page ${i} of ${totalPages}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
      }

      const pdfBlob = doc.output('blob');
      const savedPath = await downloadFile(getExportFilename('pdf'), pdfBlob, 'application/pdf');
      showToast(savedPath ? `Saved to ${savedPath}` : 'PDF downloaded', 'success');
    } catch (err: any) {
      console.error('PDF generation failed:', err);
      showToast('Failed to generate PDF: ' + (err?.message || err), 'error');
    } finally {
      setIsGeneratingPDF(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6 animate-in fade-in duration-500 pb-20">
      <header className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <h1 className="min-w-0 text-2xl font-semibold leading-tight text-slate-900 tracking-tight sm:text-3xl">
              {isAdmin ? 'Organization Directory' : (isManager ? 'My Team & Reports' : 'My Teammates')}
            </h1>
            <HelpButton helpPointId="employees.directory" className="mt-0.5" />
          </div>
          <p className="mt-1 text-sm text-slate-500 font-medium tracking-tight">
            {isAdmin ? `Managing ${employees.length} personnel accounts.` : `Viewing ${employees.length} members within your scope.`}
          </p>
        </div>
        {isAdmin && (
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center xl:w-auto xl:justify-end">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setShowDeptFilter(!showDeptFilter)}
                aria-expanded={showDeptFilter}
                className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-semibold uppercase tracking-widest shadow-sm transition-all sm:px-4 ${
                  selectedExportDepts.length > 0 ? 'bg-primary/10 text-primary border border-primary/20' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <Filter size={14} className="shrink-0" />
                <span className="whitespace-nowrap">{selectedExportDepts.length > 0 ? `${selectedExportDepts.length} Dept${selectedExportDepts.length > 1 ? 's' : ''}` : 'Depts'}</span>
                <ChevronDown size={12} className={`shrink-0 transition-transform ${showDeptFilter ? 'rotate-180' : ''}`} />
              </button>
              <button
                onClick={downloadCSV}
                disabled={exportData.length === 0 || isGeneratingCSV}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-100 px-3.5 text-xs font-semibold uppercase tracking-widest text-slate-700 shadow-sm transition-all hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
              >
                {isGeneratingCSV ? <RefreshCw size={14} className="animate-spin" /> : <FileSpreadsheet size={14} className="shrink-0" />} CSV
              </button>
              <button
                onClick={downloadPDF}
                disabled={exportData.length === 0 || isGeneratingPDF}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-100 px-3.5 text-xs font-semibold uppercase tracking-widest text-slate-700 shadow-sm transition-all hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
              >
                {isGeneratingPDF ? <RefreshCw size={14} className="animate-spin" /> : <FileDown size={14} className="shrink-0" />} PDF
              </button>
            </div>
            <button
              onClick={handleOpenAdd}
              disabled={!canWrite}
              className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-xs font-semibold uppercase tracking-widest shadow-xl transition-all sm:w-auto md:px-6 ${
                canWrite
                  ? 'bg-primary text-white hover:bg-primary-hover'
                  : 'bg-slate-300 text-slate-500 cursor-not-allowed'
              }`}
            >
              <UserPlus size={16} className="shrink-0" />
              <span className="whitespace-nowrap">Provision New User</span>
            </button>
          </div>
        )}
      </header>

      {isAdmin && showDeptFilter && depts.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4 sm:p-6 animate-in slide-in-from-top-2 duration-300">
          <div className="mb-3 flex flex-col gap-2 px-1 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[10px] font-semibold uppercase text-slate-400 tracking-widest">
              Export Departments ({selectedExportDepts.length}/{depts.length})
            </p>
            <div className="flex items-center gap-1">
              <button onClick={() => setSelectedExportDepts([...depts])} className="inline-flex min-h-9 items-center rounded-lg px-2 text-[10px] font-semibold uppercase text-indigo-600 transition-colors hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Select All</button>
              <button onClick={() => setSelectedExportDepts([])} className="inline-flex min-h-9 items-center rounded-lg px-2 text-[10px] font-semibold uppercase text-rose-500 transition-colors hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Clear All</button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 p-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {depts.map(dept => {
              const isSelected = selectedExportDepts.includes(dept);
              const count = filtered.filter(e => e.department === dept).length;
              return (
                <button key={dept} onClick={() => toggleExportDept(dept)} aria-pressed={isSelected} className={`flex min-h-11 items-center gap-3 rounded-2xl border p-3 text-left transition-all ${isSelected ? 'bg-white border-primary/30 shadow-sm' : 'bg-slate-50/50 border-transparent opacity-60'}`}>
                  <div className={`p-1 rounded-md flex-shrink-0 ${isSelected ? 'bg-primary text-white' : 'bg-slate-200 text-slate-400'}`}>
                    {isSelected ? <CheckSquare size={14} /> : <Square size={14} />}
                  </div>
                  <span className={`min-w-0 flex-1 break-words text-[11px] font-bold leading-snug ${isSelected ? 'text-slate-900' : 'text-slate-500'}`}>{dept}</span>
                  <span className={`text-[10px] ml-auto flex-shrink-0 ${isSelected ? 'text-primary font-bold' : 'text-slate-400'}`}>{count}</span>
                </button>
              );
            })}
          </div>
          {selectedExportDepts.length > 0 && (
            <p className="text-[10px] text-slate-400 mt-3 px-1">
              {exportData.length} employee{exportData.length !== 1 ? 's' : ''} will be exported
            </p>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 rounded-xl border border-slate-100 bg-white p-3 shadow-sm sm:gap-3 sm:p-4">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} aria-hidden="true" />
          <input
            type="text"
            placeholder={isNarrow ? 'Search name or ID…' : 'Search by name, ID, or designation...'}
            aria-label="Search employees by name, ID, department or designation"
            className="w-full min-h-12 pl-12 pr-3 py-3 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-bold outline-none focus:ring-4 focus:ring-primary-light transition-all"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        <button onClick={fetchEmployees} aria-label="Refresh employee directory" title="Refresh directory" className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 text-slate-500 hover:bg-white transition-all">
          <RefreshCw size={18} className={isLoading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 xl:grid-cols-3 2xl:grid-cols-4">
        {isLoading ? (
          <>
            <DirectorySkeleton />
            <DirectorySkeleton />
            <DirectorySkeleton />
          </>
        ) : filtered.map((emp) => (
          <div key={emp.id} className="bg-white rounded-2xl p-4 sm:p-5 shadow-sm border border-slate-100 transition-all group relative h-full flex flex-col hover:shadow-md">
            {/* The whole card is one native button (stretched over the card). A
                role="button" wrapper was rejected: the action buttons inside it
                would be nested interactive controls (WCAG 4.1.2 / axe
                nested-interactive). They stay real buttons above this layer. */}
            <button
              type="button"
              onClick={() => setShowViewModal(emp)}
              aria-label={`View profile for ${emp.name}`}
              className="absolute inset-0 z-0 w-full rounded-2xl cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            />
            {/* Header: Avatar, Name & Quick Actions */}
            <div className="flex items-start gap-3 sm:gap-4">
              <div className="relative flex-shrink-0">
                <img src={avatarSrc(emp.avatar, emp.name)} alt={`${emp.name || 'Employee'} avatar`} className="w-12 h-12 sm:w-14 sm:h-14 md:w-16 md:h-16 rounded-2xl object-cover bg-slate-100 shadow-sm" />
                <div className={`absolute -bottom-1 -right-1 w-5 h-5 rounded-lg border-2 border-white flex items-center justify-center ${emp.role === 'ADMIN' ? 'bg-rose-500' : emp.role === 'HR' ? 'bg-indigo-500' : 'bg-emerald-500'}`}>
                  <ShieldCheck size={10} className="text-white" />
                </div>
              </div>

              <div className="flex-1 flex flex-col min-w-0">
                {/* Name and designation — full width */}
                <div className="min-w-0">
                  <h2 className="font-semibold text-slate-900 text-[15px] sm:text-base leading-snug break-words" title={emp.name}>
                    {emp.name}
                  </h2>
                  <p className="text-[10px] font-semibold text-primary uppercase tracking-wide mt-1 leading-snug break-words">
                    {emp.designation || 'Staff'}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    {!emp.verified && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-700">Unverified</span>
                    )}
                    {emp.status === 'INACTIVE' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-rose-100 text-rose-700">Inactive</span>
                    )}
                    {emp.status === 'ON_LEAVE' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-blue-100 text-blue-700">On Leave</span>
                    )}
                    <span className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider ${emp.role === 'ADMIN' ? 'bg-rose-100 text-rose-700' : 'bg-primary-light text-primary'}`}>
                      {emp.role}
                    </span>
                  </div>
                </div>
                {/* Action buttons on their own row so names never break */}
                {isAdmin && (
                  <div className="relative z-10 flex flex-wrap gap-0.5 mt-2 bg-slate-50/80 p-1 rounded-xl self-start">
                    {!emp.verified && (
                      <button onClick={() => handleActivate(emp)} aria-label={`Verify and activate ${emp.name}`} title="Verify & activate account" className="inline-flex h-10 w-10 items-center justify-center text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-all"><BadgeCheck size={16} /></button>
                    )}
                    <button onClick={() => handleOpenEdit(emp)} aria-label={`Edit ${emp.name}`} title="Edit employee" className="inline-flex h-10 w-10 items-center justify-center text-slate-400 hover:text-primary hover:bg-white rounded-lg transition-all"><Edit size={16} /></button>
                    {emp.status === 'INACTIVE' ? (
                      <button onClick={() => handleReactivate(emp)} aria-label={`Reactivate ${emp.name}`} title="Reactivate employee" className="inline-flex h-10 w-10 items-center justify-center text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-all"><UserCheck size={16} /></button>
                    ) : isOwnCard(emp) ? (
                      <button
                        type="button"
                        disabled
                        aria-disabled="true"
                        aria-label={`Offboard ${emp.name}`}
                        title="You cannot offboard your own account. Ask another administrator."
                        className="inline-flex h-10 w-10 items-center justify-center text-slate-300 rounded-lg cursor-not-allowed"
                      ><UserX size={16} /></button>
                    ) : (
                      <button onClick={() => handleOffboard(emp)} aria-label={`Offboard ${emp.name}`} title="Offboard employee" className="inline-flex h-10 w-10 items-center justify-center text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-all"><UserX size={16} /></button>
                    )}
                    {isOwnCard(emp) ? (
                      <button
                        type="button"
                        disabled
                        aria-disabled="true"
                        aria-label={`Delete ${emp.name}`}
                        title="You cannot delete your own account. Ask another administrator."
                        className="inline-flex h-10 w-10 items-center justify-center text-slate-300 rounded-lg cursor-not-allowed"
                      ><Trash2 size={16} /></button>
                    ) : (
                      <button onClick={() => handleDelete(emp)} aria-label={`Delete ${emp.name}`} title="Delete employee" className="inline-flex h-10 w-10 items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-all"><Trash2 size={16} /></button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Details Grid */}
            <div className="mt-4 sm:mt-5 grid grid-cols-2 gap-2 sm:gap-3">
              <div className="min-w-0 bg-slate-50/50 p-2.5 sm:p-3 rounded-2xl border border-slate-100/50">
                <p className="text-[10px] text-slate-400 uppercase font-semibold tracking-widest mb-1">Team</p>
                <p className="text-[10px] font-semibold text-slate-700 leading-snug break-words" title={getTeamName(emp.teamId)}>{getTeamName(emp.teamId)}</p>
              </div>
              <div className="min-w-0 bg-slate-50/50 p-2.5 sm:p-3 rounded-2xl border border-slate-100/50">
                <p className="text-[10px] text-slate-400 uppercase font-semibold tracking-widest mb-1">Department</p>
                <p className="text-[10px] font-semibold text-slate-700 uppercase leading-snug break-words" title={emp.department || 'N/A'}>{emp.department || 'N/A'}</p>
              </div>
            </div>

            {/* Keeps every card's footer aligned to the bottom of the tallest
                card in the row without stretching the detail tiles. */}
            <div className="flex-1" aria-hidden="true" />

            {/* Email — full width so long addresses wrap instead of collapsing */}
            <div className="mt-3 sm:mt-4 pt-3 sm:pt-4 border-t border-slate-50 flex items-center gap-1.5 text-slate-400">
              <Mail size={10} className="flex-shrink-0" />
              <span className="break-all text-[10px] sm:text-[10px] font-bold leading-snug" title={emp.email}>{emp.email}</span>
            </div>
          </div>
        ))}
        {!isLoading && filtered.length === 0 && (
          <div className="col-span-full py-20 text-center space-y-4">
             <AlertCircle size={48} className="mx-auto text-slate-200" />
             <p className="text-slate-400 font-bold uppercase text-xs tracking-widest">No matching personnel found.</p>
          </div>
        )}
      </div>

      {/* View Modal */}
      {showViewModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-3 sm:p-4">
          <div ref={viewDialog.ref} {...viewDialog.dialogProps} className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl animate-in zoom-in duration-300">
            <div className="flex shrink-0 items-center justify-between gap-3 bg-primary px-4 py-3 text-white sm:px-6 sm:py-4">
              <h2 id={viewDialog.titleId} className="min-w-0 text-base font-semibold uppercase tracking-tight sm:text-xl">Personnel Profile</h2>
              <button onClick={() => setShowViewModal(null)} aria-label="Close personnel profile" title="Close" className="-mr-1.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all hover:bg-white/10"><X size={22} /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4 no-scrollbar sm:space-y-8 sm:p-6">
              <div className="flex flex-col items-center text-center space-y-3 sm:space-y-4">
                <div className="relative">
                  <img src={avatarSrc(showViewModal.avatar, showViewModal.name)} alt={`${showViewModal.name || 'Employee'} avatar`} className="h-24 w-24 rounded-2xl object-cover bg-slate-100 shadow-xl border-4 border-white sm:h-32 sm:w-32" />
                  <div className={`absolute -bottom-2 -right-2 w-8 h-8 rounded-xl border-2 border-white flex items-center justify-center ${showViewModal.role === 'ADMIN' ? 'bg-rose-500' : 'bg-primary shadow-lg'}`}>
                    <ShieldCheck size={16} className="text-white" />
                  </div>
                </div>
                <div className="min-w-0">
                  <h3 className="break-words text-xl font-semibold text-slate-900 sm:text-2xl">{showViewModal.name}</h3>
                  <p className="mt-1 break-words text-[11px] font-semibold text-primary uppercase tracking-[0.15em] sm:text-xs">{showViewModal.designation}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:gap-6 md:grid-cols-2 gap-3">
                <div className="min-w-0 bg-slate-50 p-4 sm:p-5 rounded-2xl border border-slate-100 space-y-1">
                   <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest flex items-center gap-2"><Hash size={12} className="text-primary" /> Employee ID</p>
                   <p className="break-words font-semibold text-slate-700">{showViewModal.employeeId}</p>
                </div>
                <div className="min-w-0 bg-slate-50 p-4 sm:p-5 rounded-2xl border border-slate-100 space-y-1">
                   <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest flex items-center gap-2"><Building2 size={12} className="text-primary" /> Department</p>
                   <p className="break-words font-semibold text-slate-700">{showViewModal.department}</p>
                </div>
                <div className="min-w-0 bg-slate-50 p-4 sm:p-5 rounded-2xl border border-slate-100 space-y-1">
                   <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest flex items-center gap-2"><Mail size={12} className="text-primary" /> Work Email</p>
                   <p className="break-all text-sm font-semibold text-slate-700" title={showViewModal.email}>{showViewModal.email}</p>
                </div>
                <div className="min-w-0 bg-slate-50 p-4 sm:p-5 rounded-2xl border border-slate-100 space-y-1">
                   <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest flex items-center gap-2"><Users size={12} className="text-primary" /> Team Name</p>
                   <p className="break-words font-semibold text-slate-700">{getTeamName(showViewModal.teamId)}</p>
                </div>
                {shifts.length > 0 && (
                  <div className="min-w-0 bg-slate-50 p-4 sm:p-5 rounded-2xl border border-slate-100 space-y-1 md:col-span-2">
                     <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest flex items-center gap-2">
                       <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                       Assigned Shift
                     </p>
                     <p className="break-words font-semibold text-slate-700">{getShiftName(showViewModal.shiftId)}</p>
                  </div>
                )}
              </div>

              <button
                onClick={() => setShowViewModal(null)}
                className="w-full min-h-12 py-3.5 bg-slate-900 text-white rounded-xl font-semibold uppercase text-[11px] tracking-widest shadow-xl"
              >
                Close Profile
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Management Modal */}
      {showModal && isAdmin && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-3 sm:p-4">
          <div ref={formDialog.ref} {...formDialog.dialogProps} className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl animate-in zoom-in duration-300">
            <div className="flex shrink-0 items-center justify-between gap-3 bg-primary px-4 py-3 text-white sm:px-6 sm:py-4">
              <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                <div className="p-2 sm:p-3 bg-white/10 rounded-2xl"><UserPlus size={20}/></div>
                <h2 id={formDialog.titleId} className="min-w-0 text-base font-semibold uppercase tracking-tight sm:text-xl">{editingId ? 'Modify Account' : 'Provision Account'}</h2>
              </div>
              <button onClick={() => setShowModal(false)} aria-label={editingId ? 'Close modify account dialog' : 'Close provision account dialog'} title="Close" className="-mr-1.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all hover:bg-white/10"><X size={22} /></button>
            </div>

            <form ref={formRef} noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-6 no-scrollbar sm:p-6 sm:space-y-8">
              {formError && (
                <div role="alert" className="p-5 bg-rose-50 border border-rose-100 rounded-2xl flex items-start gap-4 text-rose-700 animate-in shake">
                  <AlertCircle size={20} className="mt-0.5 flex-shrink-0" />
                  <p className="text-xs font-bold leading-relaxed">{formError}</p>
                </div>
              )}

              <div className="flex flex-col md:flex-row gap-5 md:gap-8 items-center pb-6 md:pb-8 border-b border-slate-100">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={formState.avatar ? 'Change employee avatar' : 'Upload employee avatar'}
                  title="Upload or change avatar"
                  className="h-28 w-28 sm:h-32 sm:w-32 md:h-40 md:w-40 rounded-xl bg-slate-50 border-4 border-slate-100 shadow-inner flex items-center justify-center relative overflow-hidden cursor-pointer group flex-shrink-0 focus:outline-none focus:ring-4 focus:ring-primary-light"
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                >
                  {formState.avatar
                    ? <img src={formState.avatar} alt="Selected employee avatar preview" className="w-full h-full object-cover" />
                    : <Camera size={40} className="text-slate-300" />}

                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                    <Upload className="text-white" size={24} />
                  </div>
                </div>
                <input type="file" ref={fileInputRef} hidden accept="image/*" aria-label="Employee avatar image file" onChange={handleFileChange} />

                <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6 w-full min-w-0">
                  <div className="md:col-span-2 space-y-1.5">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Full Name</label>
                    <input type="text" required aria-label="Full name" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light" value={formState.name} onChange={e => setFormState({...formState,name:e.target.value})} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 flex items-center gap-1"><Hash size={10} /> Official Employee ID</label>
                    <input type="text" placeholder="e.g. EMP-2024-001" required aria-label="Official employee ID" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light border-indigo-100" value={formState.employeeId} onChange={e => setFormState({...formState, employeeId: e.target.value})} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Access Level</label>
                    <select aria-label="Access level / role" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light" value={formState.role} onChange={e => setFormState({...formState, role: e.target.value as any})}>
                      <option value="EMPLOYEE">Employee</option>
                      <option value="MANAGER">Manager</option>
                      <option value="TEAM_LEAD">Team Leader</option>
                      <option value="MANAGEMENT">Management</option>
                      <option value="HR">HR Specialist</option>
                      <option value="ADMIN">Administrator</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-8">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Work Email</label>
                  <input type="email" required disabled={!!editingId} aria-label="Work email" className="w-full px-5 py-4 bg-slate-100 border border-slate-200 rounded-2xl font-bold text-sm outline-none disabled:opacity-50" value={formState.email} onChange={e => setFormState({...formState, email: e.target.value})} />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1 flex items-center gap-1">
                    <Key size={10} /> {editingId ? 'Reset Password' : 'Initial Password'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? "text" : "password"}
                      required={!editingId} // Required only on creation
                      aria-label={editingId ? 'Reset employee password' : 'Initial login password'}
                      placeholder={editingId ? "Leave blank to keep current" : "Set login password"}
                      className="w-full px-5 py-4 pr-14 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                      value={formState.password}
                      onChange={e => setFormState({...formState, password: e.target.value})}
                    />
                    <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide password' : 'Show password'} className="absolute right-1.5 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100">
                      {showPassword ? <EyeOff size={16}/> : <Eye size={16}/>}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Assigned Team</label>
                  <select
                    aria-label="Assigned team"
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={formState.teamId}
                    onChange={e => {
                      const selectedTeamId = e.target.value;
                      const selectedTeam = teams.find(t => t.id === selectedTeamId);
                      const lineManagerId = reportsToForTeam(editingId, formState.lineManagerId, selectedTeam?.leaderId);
                      setFormState({...formState, teamId: selectedTeamId, lineManagerId});
                    }}
                  >
                    <option value="">No Team Assigned</option>
                    {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Reports To</label>
                  <select
                    aria-label="Reports to (line manager)"
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={formState.lineManagerId}
                    onChange={e => setFormState({...formState, lineManagerId: e.target.value})}
                  >
                    <option value="">No One (leave goes to HR)</option>
                    {employees.filter(emp => emp.id !== editingId).map(emp => <option key={emp.id} value={emp.id}>{emp.name}</option>)}
                  </select>
                  <p className="text-[10px] text-slate-400 px-1">Reviews this person's leave first, then HR gives final approval.</p>
                </div>
                {shifts.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Assigned Shift</label>
                    <select
                      aria-label="Assigned shift"
                      className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                      value={formState.shiftId}
                      onChange={e => setFormState({...formState, shiftId: e.target.value})}
                    >
                      <option value="">No Shift Assigned</option>
                      {shifts.map(s => <option key={s.id} value={s.id}>{s.name} ({s.startTime}-{s.endTime}){s.isDefault ? ' *' : ''}</option>)}
                    </select>
                  </div>
                )}
                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Department</label>
                  <select aria-label="Department" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light" value={formState.department} onChange={e => setFormState({...formState, department: e.target.value})}>
                    {depts.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Designation</label>
                  <select aria-label="Designation" className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light" value={formState.designation} onChange={e => setFormState({...formState, designation: e.target.value})}>
                    {desigs.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="emp-joining-date" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Joining Date</label>
                  <input
                    id="emp-joining-date"
                    type="date"
                    aria-label="Joining date"
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={formState.joiningDate}
                    onChange={e => setFormState({...formState, joiningDate: e.target.value})}
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="emp-mobile" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Mobile Number</label>
                  <input
                    id="emp-mobile"
                    type="tel"
                    inputMode="tel"
                    placeholder="+91 98765 43210"
                    aria-label="Mobile number"
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={formState.mobile}
                    onChange={e => setFormState({...formState, mobile: e.target.value})}
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="emp-employment-type" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Employment Type</label>
                  <select
                    id="emp-employment-type"
                    aria-label="Employment type"
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={formState.employmentType}
                    onChange={e => setFormState({...formState, employmentType: e.target.value as any})}
                  >
                    <option value="PERMANENT">Permanent</option>
                    <option value="CONTRACT">Contract</option>
                    <option value="TEMPORARY">Temporary</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="emp-location" className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-1">Location</label>
                  <input
                    id="emp-location"
                    type="text"
                    placeholder="e.g. Nagercoil"
                    aria-label="Work location"
                    className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-sm outline-none focus:ring-4 focus:ring-primary-light"
                    value={formState.location}
                    onChange={e => setFormState({...formState, location: e.target.value})}
                  />
                </div>
              </div>

              </div>

              {/* Pinned action bar: the body scrolls, the primary CTA never
                  falls below the fold on short screens. */}
              <div className="shrink-0 border-t border-slate-100 bg-white p-4 sm:px-6 sm:py-5">
              {/* Error summary repeated next to the action buttons — the form body
                  scrolls, so the top-of-form error can be off-screen when the
                  user clicks Provision/Update. */}
              {formError && (
                <div role="alert" className="mb-3 p-4 bg-rose-50 border border-rose-100 rounded-2xl flex items-start gap-3 text-rose-700">
                  <AlertCircle size={16} className="mt-0.5 flex-shrink-0" />
                  <p className="text-xs font-bold leading-relaxed">{formError}</p>
                </div>
              )}

              <div className="flex flex-col gap-3 sm:flex-row sm:gap-4">
                <button type="button" disabled={isSubmitting} onClick={() => setShowModal(false)} className="min-h-12 flex-1 rounded-xl bg-slate-100 py-3.5 font-semibold uppercase text-[11px] tracking-widest text-slate-600">Cancel</button>
                <button type="submit" disabled={isSubmitting} className="flex min-h-12 flex-1 items-center justify-center gap-3 rounded-xl bg-primary py-3.5 font-semibold uppercase text-[11px] tracking-widest text-white shadow-xl hover:bg-primary-hover">
                   {isSubmitting ? <RefreshCw className="animate-spin" size={18} /> : <Save size={18} />}
                   {editingId ? 'Update Profile' : 'Provision User'}
                </button>
              </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation Dialog — delete / offboard / reactivate */}
      {confirmAction && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[120] flex items-center justify-center p-3 sm:p-4">
          <div ref={confirmDialog.ref} {...confirmDialog.dialogProps} className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-xl animate-in zoom-in duration-300">
            <div className={`flex shrink-0 items-center justify-between gap-3 px-4 py-3 text-white sm:px-6 sm:py-4 ${
              confirmAction.type === 'delete' ? 'bg-rose-600' :
              confirmAction.type === 'offboard' ? 'bg-amber-500' :
              'bg-emerald-600'
            }`}>
              <div className="flex min-w-0 items-center gap-3">
                <div className="p-2 sm:p-3 bg-white/10 rounded-2xl">
                  <AlertTriangle size={20} />
                </div>
                <h2 id={confirmDialog.titleId} className="min-w-0 text-base font-semibold uppercase tracking-tight sm:text-xl">
                  {confirmAction.type === 'delete' ? 'Delete Employee' :
                   confirmAction.type === 'offboard' ? 'Offboard Employee' :
                   'Reactivate Employee'}
                </h2>
              </div>
              <button onClick={handleCancelAction} aria-label="Close confirmation dialog" title="Close" className="-mr-1.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all hover:bg-white/10">
                <X size={22} />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 no-scrollbar sm:space-y-6 sm:p-6">
              {confirmAction.type === 'delete' && (
                <div className="space-y-4">
                  <p className="text-sm text-slate-700 leading-relaxed">
                    Are you sure you want to permanently delete <strong className="text-slate-900">{confirmAction.employee.name}</strong>?
                  </p>
                  <div className="bg-rose-50 border border-rose-100 rounded-2xl p-5 space-y-3">
                    <p className="text-xs font-bold text-rose-700 uppercase tracking-widest">⚠ This action will permanently remove:</p>
                    <ul className="text-xs text-rose-600 space-y-1.5 list-disc pl-4">
                      <li>The employee's login account and email from the system</li>
                      <li>All profile data, avatar, and settings</li>
                      <li>Attendance records tied to this employee</li>
                      <li>Leave requests and balances</li>
                      <li>Performance reviews and ratings</li>
                      <li>Notifications assigned to this user</li>
                    </ul>
                    <p className="text-xs font-semibold text-rose-700 pt-2 border-t border-rose-200">
                      This is irreversible. No data can be recovered after deletion.
                    </p>
                  </div>
                </div>
              )}

              {confirmAction.type === 'offboard' && (
                <div className="space-y-4">
                  <p className="text-sm text-slate-700 leading-relaxed">
                    Offboard <strong className="text-slate-900">{confirmAction.employee.name}</strong>? Their login access will be revoked immediately.
                  </p>
                  <div className="bg-amber-50 border border-amber-100 rounded-2xl p-5 space-y-3">
                    <p className="text-xs font-bold text-amber-700 uppercase tracking-widest">What offboarding does:</p>
                    <ul className="text-xs text-amber-600 space-y-1.5 list-disc pl-4">
                      <li><strong>Revokes login access</strong> — the employee cannot sign in</li>
                      <li>Sets their account status to Inactive</li>
                    </ul>
                    <p className="text-xs font-bold text-amber-700 uppercase tracking-widest mt-3">What is preserved:</p>
                    <ul className="text-xs text-amber-600 space-y-1.5 list-disc pl-4">
                      <li>All attendance records remain intact</li>
                      <li>All leave history is kept</li>
                      <li>Performance reviews are preserved</li>
                      <li>You can reactivate their account at any time</li>
                    </ul>
                  </div>
                </div>
              )}

              {confirmAction.type === 'reactivate' && (
                <div className="space-y-4">
                  <p className="text-sm text-slate-700 leading-relaxed">
                    Reactivate <strong className="text-slate-900">{confirmAction.employee.name}</strong>'s account? They will be able to log in again.
                  </p>
                  <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-5">
                    <p className="text-xs text-emerald-700 leading-relaxed">
                      This restores the employee's login access. Their account status will be set back to <strong>Active</strong>. All historical data (attendance, leaves, reviews) is already preserved and will remain available.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:gap-4">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleCancelAction}
                  className="min-h-12 flex-1 rounded-xl bg-slate-100 py-3.5 font-semibold uppercase text-[11px] tracking-widest text-slate-600 transition-all hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleConfirmAction}
                  className={`flex min-h-12 flex-1 items-center justify-center gap-3 rounded-xl py-3.5 font-semibold uppercase text-[11px] tracking-widest text-white shadow-xl transition-all ${
                    confirmAction.type === 'delete' ? 'bg-rose-600 hover:bg-rose-700' :
                    confirmAction.type === 'offboard' ? 'bg-amber-500 hover:bg-amber-600' :
                    'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {isProcessing ? (
                    <RefreshCw className="animate-spin" size={18} />
                  ) : (
                    confirmAction.type === 'delete' ? <Trash2 size={18} /> :
                    confirmAction.type === 'offboard' ? <UserX size={18} /> :
                    <UserCheck size={18} />
                  )}
                  {confirmAction.type === 'delete' ? 'Delete Permanently' :
                   confirmAction.type === 'offboard' ? 'Confirm Offboard' :
                   'Confirm Reactivation'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmployeeDirectory;
