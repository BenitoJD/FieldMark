
import React, { useState, useEffect } from 'react';
import { appConfirm } from '../utils/appConfirm';
import {
  Loader2, Save, X, RefreshCw, MapPin, Search
} from 'lucide-react';
import { useOrganization } from '../hooks/organization/useOrganization';
import { hrService } from '../services/hrService';
import { Holiday, Team, OfficeLocation, LeaveWorkflow, Shift, ShiftOverride, CustomLeaveType } from '../types';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';

// Import sub-components
import { OrgStructure } from '../components/organization/OrgStructure';
import { OrgTeams } from '../components/organization/OrgTeams';
import { OrgPlacement } from '../components/organization/OrgPlacement';
import { OrgWorkflow } from '../components/organization/OrgWorkflow';
import { OrgLeaves } from '../components/organization/OrgLeaves';
import { OrgHolidays } from '../components/organization/OrgHolidays';
import { OrgSystem } from '../components/organization/OrgSystem';
import { OrgShifts } from '../components/organization/OrgShifts';
import { OrgNotifications } from '../components/organization/OrgNotifications';
import HelpButton from '../components/onboarding/HelpButton';
import { useDialogA11y } from '../hooks/useDialogA11y';

type OrgTab = 'STRUCTURE' | 'TEAMS' | 'PLACEMENT' | 'SHIFTS' | 'WORKFLOW' | 'LEAVES' | 'HOLIDAYS' | 'NOTIFICATIONS' | 'SYSTEM';

interface OrganizationProps {
  initialTab?: string;
}

const Organization: React.FC<OrganizationProps> = ({ initialTab }) => {
  const {
      departments, designations, holidays, teams, employees, leavePolicy, config, workflows, shiftOverrides, notificationConfig,
      isLoading, isSaving,
      updateDepartments, updateDesignations, updateHolidays, saveTeam, deleteTeam,
      updateLeavePolicy, saveConfig, updateWorkflows, updateShiftOverrides, saveNotificationConfig
  } = useOrganization();

  // Shifts managed locally with dedicated collection CRUD
  const [shifts, setShifts] = useState<Shift[]>([]);

  useEffect(() => {
    const loadShifts = async () => {
      const shiftsData = await hrService.getShifts();
      setShifts(shiftsData);
    };
    loadShifts();
    hrService.getLeaveTypes().then(setLeaveTypes).catch((err) => {
      console.error('Failed to load leave types:', err);
    });
  }, []);

  // Subscription check
  const { canPerformAction } = useSubscription();
  const canWrite = canPerformAction('write');
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<OrgTab>((initialTab as OrgTab) || 'STRUCTURE');

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab as OrgTab);
  }, [initialTab]);

  // Modals Local State
  const [showModal, setShowModal] = useState(false);
  const [modalType, setModalType] = useState<'DEPT' | 'DESIG' | 'HOLIDAY' | 'TEAM' | 'LOCATION' | 'OVERRIDE' | 'SHIFT' | 'SHIFT_OVERRIDE'>('DEPT');
  const [editIndex, setEditIndex] = useState<number | null>(null);
  
  // Forms Local State
  const [modalValue, setModalValue] = useState('');
  const [holidayForm, setHolidayForm] = useState<Partial<Holiday>>({ name: '', date: '', type: 'FESTIVAL', isGovernment: true });
  const [teamForm, setTeamForm] = useState<Partial<Team>>({ name: '', leaderId: '', department: '' });
  const [locationForm, setLocationForm] = useState<Partial<OfficeLocation>>({ name: '', lat: 0, lng: 0, radius: 500 });
  const [leaveTypes, setLeaveTypes] = useState<CustomLeaveType[]>([]);
  const [overrideForm, setOverrideForm] = useState<Record<string, any>>({ employeeId: '' });
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<string>>(new Set());
  const [shiftForm, setShiftForm] = useState<Partial<Shift>>({ name: '', startTime: '09:00', endTime: '18:00', lateGracePeriod: 5, earlyOutGracePeriod: 15, earliestCheckIn: '06:00', autoSessionCloseTime: '23:59', workingDays: ['Monday','Tuesday','Wednesday','Thursday','Sunday'], isDefault: false });
  const [shiftOverrideForm, setShiftOverrideForm] = useState({ employeeId: '', shiftId: '', startDate: '', endDate: '', reason: '' });
  const [memberSearch, setMemberSearch] = useState('');

  const dialog = useDialogA11y({ open: showModal, onClose: () => setShowModal(false) });

  // --- Handlers ---

  const openModal = (type: typeof modalType, index: number | null = null) => {
    setModalType(type);
    setEditIndex(index);
    if (type === 'HOLIDAY') {
      setHolidayForm(index !== null ? holidays[index] : { name: '', date: '', type: 'FESTIVAL', isGovernment: true });
    } else if (type === 'TEAM') {
      const team = index !== null ? teams[index] : { name: '', leaderId: '', department: '' };
      setTeamForm(team);
      const targetTeamId = index !== null ? teams[index].id : '';
      const existingMembers = employees.filter(e => e.teamId === targetTeamId).map(e => e.id);
      setSelectedEmployeeIds(new Set(existingMembers));
      setMemberSearch('');
    } else if (type === 'LOCATION') {
      const loc = (config.officeLocations && index !== null) ? config.officeLocations[index] : { name: '', lat: 23.8103, lng: 90.4125, radius: 500 };
      setLocationForm(loc);
    } else if (type === 'OVERRIDE') {
      const balanceTypes = leaveTypes.filter(t => t.hasBalance);
      const form: Record<string, any> = { employeeId: '' };
      balanceTypes.forEach(lt => { form[lt.id] = leavePolicy.defaults[lt.id] || 0; });
      setOverrideForm(form);
    } else if (type === 'SHIFT') {
      if (index !== null) {
        setShiftForm({ ...shifts[index] });
      } else {
        setShiftForm({ name: '', startTime: '09:00', endTime: '18:00', lateGracePeriod: 5, earlyOutGracePeriod: 15, earliestCheckIn: '06:00', autoSessionCloseTime: '23:59', workingDays: ['Monday','Tuesday','Wednesday','Thursday','Sunday'], isDefault: false });
      }
    } else if (type === 'SHIFT_OVERRIDE') {
      setShiftOverrideForm({ employeeId: '', shiftId: shifts[0]?.id || '', startDate: '', endDate: '', reason: '' });
    } else {
      setModalValue(index !== null ? (type === 'DEPT' ? departments[index] : designations[index]) : '');
    }
    setShowModal(true);
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) {
      showToast('Your subscription does not allow modifications. Please upgrade to continue.', 'warning');
      return;
    }
    try {
      if (modalType === 'HOLIDAY') {
        const next = [...holidays];
        if (editIndex !== null) next[editIndex] = { ...holidayForm, id: next[editIndex].id } as Holiday;
        else next.push({ ...holidayForm, id: 'h-' + Date.now() } as Holiday);
        await updateHolidays(next);
      } else if (modalType === 'TEAM') {
        const teamId = editIndex !== null ? teams[editIndex].id : null;
        await saveTeam(teamId, teamForm, selectedEmployeeIds);
      } else if (modalType === 'DEPT') {
        const next = [...departments];
        if (editIndex !== null) next[editIndex] = modalValue.trim();
        else next.push(modalValue.trim());
        await updateDepartments(next);
      } else if (modalType === 'DESIG') {
        const next = [...designations];
        if (editIndex !== null) next[editIndex] = modalValue.trim();
        else next.push(modalValue.trim());
        await updateDesignations(next);
      } else if (modalType === 'LOCATION') {
        const next = [...(config.officeLocations || [])];
        if (editIndex !== null) next[editIndex] = locationForm as OfficeLocation;
        else next.push(locationForm as OfficeLocation);
        await saveConfig({ ...config, officeLocations: next });
      } else if (modalType === 'OVERRIDE') {
        if (!overrideForm.employeeId) return;
        const next = { ...leavePolicy };
        const balanceTypes = leaveTypes.filter(t => t.hasBalance);
        const overrideValues: Record<string, number> = {};
        balanceTypes.forEach(lt => { overrideValues[lt.id] = overrideForm[lt.id] || 0; });
        next.overrides[overrideForm.employeeId] = overrideValues;
        await updateLeavePolicy(next);
      } else if (modalType === 'SHIFT') {
        if (editIndex !== null) {
          const shiftId = shifts[editIndex].id;
          await hrService.updateShift(shiftId, shiftForm);
        } else {
          await hrService.createShift(shiftForm);
        }
        const updatedShifts = await hrService.getShifts();
        setShifts(updatedShifts);
      } else if (modalType === 'SHIFT_OVERRIDE') {
        if (!shiftOverrideForm.employeeId || !shiftOverrideForm.shiftId) return;
        const next = [...shiftOverrides];
        next.push({ ...shiftOverrideForm, id: 'so_' + Date.now() } as ShiftOverride);
        await updateShiftOverrides(next);
      }
      setShowModal(false);
      showToast(editIndex !== null ? 'Changes saved successfully.' : 'Created successfully.', 'success');
    } catch (err) { showToast('Operation failed.', 'error'); }
  };

  const handleDelete = async (type: typeof modalType, index: number) => {
    if (!(await appConfirm({ title: 'Confirm Deletion', message: 'Delete this item? This action cannot be undone.', confirmText: 'Delete', danger: true }))) return;
    try {
      if (type === 'DEPT') {
        const next = departments.filter((_, idx) => idx !== index);
        await updateDepartments(next);
      } else if (type === 'DESIG') {
        const next = designations.filter((_, idx) => idx !== index);
        await updateDesignations(next);
      } else if (type === 'TEAM') {
        await deleteTeam(teams[index].id);
      } else if (type === 'HOLIDAY') {
        const next = holidays.filter((_, idx) => idx !== index);
        await updateHolidays(next);
      } else if (type === 'LOCATION') {
        const next = (config.officeLocations || []).filter((_, idx) => idx !== index);
        await saveConfig({ ...config, officeLocations: next });
      } else if (type === 'SHIFT' as any) {
        const shiftId = shifts[index].id;
        await hrService.deleteShift(shiftId);
        const updatedShifts = await hrService.getShifts();
        setShifts(updatedShifts);
      } else if (type === 'SHIFT_OVERRIDE' as any) {
        const next = shiftOverrides.filter((_, idx) => idx !== index);
        await updateShiftOverrides(next);
      }
      showToast('Deleted successfully.', 'success');
    } catch (err) { showToast('Delete failed.', 'error'); }
  };

  const deleteOverride = async (empId: string) => {
    if (!(await appConfirm({ title: 'Remove Custom Policy', message: 'Remove this custom policy? The employee returns to the global leave quotas.', confirmText: 'Remove', danger: true }))) return;
    const next = { ...leavePolicy };
    delete next.overrides[empId];
    await updateLeavePolicy(next);
    showToast('Custom policy removed.', 'success');
  };

  const updateWorkflowRole = async (dept: string, role: LeaveWorkflow['approverRole']) => {
    const next = [...workflows];
    const existingIdx = next.findIndex(w => w.department === dept);
    if (existingIdx >= 0) {
      next[existingIdx].approverRole = role;
    } else {
      next.push({ department: dept, approverRole: role });
    }
    await updateWorkflows(next);
  };

  if (isLoading) return <div className="flex flex-col items-center justify-center h-64 text-slate-400"><Loader2 className="w-8 h-8 text-primary animate-spin mb-4" /><p className="text-xs font-semibold uppercase tracking-widest">Initialising Organization Data...</p></div>;

  return (
    <div className="space-y-6 md:space-y-8 animate-in fade-in duration-500 overflow-x-hidden">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight">Organization & Setup</h1>
            <p className="text-sm text-slate-500 font-medium">Core structural and policy configurations</p>
          </div>
          <HelpButton helpPointId={`org.${activeTab.toLowerCase()}`} />
        </div>
      </header>

      <div className="space-y-2">
        {/* Row 1 — Structure & Teams */}
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1 px-1">Structure</p>
          <div className="flex gap-2 p-1 bg-slate-100 rounded-xl overflow-x-auto no-scrollbar">
            {(['STRUCTURE', 'TEAMS', 'PLACEMENT', 'SHIFTS'] as OrgTab[]).map(tab => (
              <div key={tab} className="relative flex-1 min-w-[90px] flex">
                <button onClick={() => setActiveTab(tab)} aria-pressed={activeTab === tab} className={`w-full py-3 px-2 pr-8 rounded-lg text-[10px] md:text-xs font-semibold uppercase tracking-widest transition-all whitespace-nowrap flex items-center justify-center ${activeTab === tab ? 'bg-white text-primary shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                  {tab.replace('_', ' ')}
                </button>
                {activeTab === tab && (
                  <span className="absolute right-1.5 top-1/2 -translate-y-1/2">
                    <HelpButton helpPointId={`org.${tab.toLowerCase()}`} size={12} variant="inline" />
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
        {/* Row 2 — Policies & Config */}
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1 px-1">Policies</p>
          <div className="flex gap-2 p-1 bg-slate-100 rounded-xl overflow-x-auto no-scrollbar">
            {(['WORKFLOW', 'LEAVES', 'HOLIDAYS', 'NOTIFICATIONS', 'SYSTEM'] as OrgTab[]).map(tab => (
              <div key={tab} className="relative flex-1 min-w-[100px] flex">
                <button onClick={() => setActiveTab(tab)} aria-pressed={activeTab === tab} className={`w-full py-3 px-2 pr-8 rounded-lg text-[10px] md:text-xs font-semibold uppercase tracking-widest transition-all whitespace-nowrap flex items-center justify-center ${activeTab === tab ? 'bg-white text-primary shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                  {tab.replace('_', ' ')}
                </button>
                {activeTab === tab && (
                  <span className="absolute right-1.5 top-1/2 -translate-y-1/2">
                    <HelpButton helpPointId={`org.${tab.toLowerCase()}`} size={12} variant="inline" />
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="animate-in fade-in duration-300 w-full pb-20">
        {/* Section heading so the tab content h3s do not skip a level after the page h1. */}
        <h2 className="sr-only">Organization configuration</h2>
        {activeTab === 'STRUCTURE' && (
          <OrgStructure 
            departments={departments} designations={designations}
            onAdd={openModal} onEdit={openModal} onDelete={handleDelete}
          />
        )}
        
        {activeTab === 'TEAMS' && (
          <OrgTeams 
            teams={teams} employees={employees}
            onAdd={() => openModal('TEAM')} onEdit={(i) => openModal('TEAM', i)} onDelete={(i) => handleDelete('TEAM', i)}
          />
        )}

        {activeTab === 'PLACEMENT' && (
           <OrgPlacement 
             locations={config.officeLocations || []}
             onAdd={() => openModal('LOCATION')}
             onEdit={(i) => openModal('LOCATION', i)}
             onDelete={(i) => handleDelete('LOCATION', i)}
           />
        )}

        {activeTab === 'SHIFTS' && (
           <OrgShifts
             shifts={shifts}
             overrides={shiftOverrides}
             employees={employees}
             onAddShift={() => openModal('SHIFT')}
             onEditShift={(i) => openModal('SHIFT', i)}
             onDeleteShift={(i) => handleDelete('SHIFT' as any, i)}
             onAddOverride={() => openModal('SHIFT_OVERRIDE')}
             onDeleteOverride={(i) => handleDelete('SHIFT_OVERRIDE' as any, i)}
           />
        )}

        {activeTab === 'WORKFLOW' && (
           <OrgWorkflow 
             departments={departments} 
             workflows={workflows} 
             onUpdateRole={updateWorkflowRole} 
           />
        )}

        {activeTab === 'LEAVES' && (
           <OrgLeaves 
             policy={leavePolicy} 
             employees={employees} 
             onUpdatePolicy={updateLeavePolicy}
             onAddOverride={() => openModal('OVERRIDE')}
             onDeleteOverride={deleteOverride}
           />
        )}

        {activeTab === 'HOLIDAYS' && (
           <OrgHolidays 
             holidays={holidays}
             onAdd={() => openModal('HOLIDAY')}
             onEdit={(i) => openModal('HOLIDAY', i)}
             onDelete={(i) => handleDelete('HOLIDAY', i)}
           />
        )}

        {activeTab === 'NOTIFICATIONS' && (
           <OrgNotifications config={notificationConfig} onSave={saveNotificationConfig} />
        )}

        {activeTab === 'SYSTEM' && (
           <OrgSystem config={config} onSave={saveConfig} />
        )}
      </div>

      {/* Shared Modal Logic */}
      {showModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
          <div ref={dialog.ref} {...dialog.dialogProps} className={`bg-white rounded-xl w-full shadow-2xl overflow-hidden animate-in zoom-in ${modalType === 'TEAM' || modalType === 'LOCATION' || modalType === 'OVERRIDE' || modalType === 'SHIFT' || modalType === 'SHIFT_OVERRIDE' ? 'max-w-xl' : 'max-w-md'}`}>
            <div className="bg-primary p-6 flex justify-between items-center text-white">
               <h2 id={dialog.titleId} className="text-sm font-semibold uppercase tracking-widest">{modalType} Configuration</h2>
               <button onClick={() => setShowModal(false)} aria-label="Close configuration dialog" title="Close"><X size={24} /></button>
            </div>
            <form onSubmit={handleModalSubmit} className="p-6 md:p-8 space-y-6 max-h-[85vh] overflow-y-auto no-scrollbar">
              
              {(modalType === 'DEPT' || modalType === 'DESIG') && (
                <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Entry Name</label><input autoFocus required aria-label="Entry name" className="w-full px-5 py-3.5 bg-slate-50 border border-slate-200 rounded-xl font-bold outline-none focus:ring-4 focus:ring-primary-light transition-all" value={modalValue} onChange={e => setModalValue(e.target.value)} /></div>
              )}

              {modalType === 'HOLIDAY' && (
                 <div className="space-y-4">
                    <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Holiday Name</label><input required aria-label="Holiday name" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold focus:ring-4 focus:ring-primary-light transition-all" value={holidayForm.name} onChange={e => setHolidayForm({...holidayForm, name: e.target.value})} /></div>
                    <div className="grid grid-cols-2 gap-4">
                       <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Date</label><input type="date" required aria-label="Holiday date" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={holidayForm.date} onChange={e => setHolidayForm({...holidayForm, date: e.target.value})} /></div>
                       <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Type</label><select aria-label="Holiday type" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={holidayForm.type} onChange={e => setHolidayForm({...holidayForm, type: e.target.value as any})}><option value="NATIONAL">National</option><option value="FESTIVAL">Festival</option><option value="ISLAMIC">Islamic</option></select></div>
                    </div>
                 </div>
              )}

              {modalType === 'LOCATION' && (
                 <div className="space-y-4">
                    <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Office Name</label><input required aria-label="Office name" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={locationForm.name} onChange={e => setLocationForm({...locationForm, name: e.target.value})} /></div>
                    <div className="grid grid-cols-2 gap-4">
                       <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Latitude</label><input type="number" step="any" required aria-label="Latitude" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={locationForm.lat} onChange={e => setLocationForm({...locationForm, lat: parseFloat(e.target.value)})} /></div>
                       <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Longitude</label><input type="number" step="any" required aria-label="Longitude" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={locationForm.lng} onChange={e => setLocationForm({...locationForm, lng: parseFloat(e.target.value)})} /></div>
                    </div>
                    <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Radius (Meters)</label><input type="number" required aria-label="Radius in meters" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={locationForm.radius} onChange={e => setLocationForm({...locationForm, radius: parseInt(e.target.value)})} /></div>
                    <a href="https://www.google.com/maps" target="_blank" rel="noreferrer" className="text-[10px] text-primary font-bold hover:underline flex items-center gap-1 justify-end"><MapPin size={10}/> Open Google Maps to find Lat/Lng</a>
                 </div>
              )}

              {modalType === 'OVERRIDE' && (
                 <div className="space-y-4">
                    <div className="space-y-1">
                       <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Select Employee</label>
                       <select required aria-label="Employee for leave override" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm" value={overrideForm.employeeId} onChange={e => setOverrideForm({...overrideForm, employeeId: e.target.value})}>
                          <option value="">-- Choose Staff --</option>
                          {employees.map(e => <option key={e.id} value={e.id}>{e.name} ({e.employeeId})</option>)}
                       </select>
                    </div>
                    <div className={`grid gap-3 ${[,'grid-cols-1','grid-cols-2','grid-cols-3','grid-cols-4'][Math.min(leaveTypes.filter(t => t.hasBalance).length, 4)] || 'grid-cols-4'}`}>
                       {leaveTypes.filter(t => t.hasBalance).map(lt => (
                         <div key={lt.id} className="space-y-1">
                           <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">{lt.name.replace(' Leave', '')}</label>
                           <input type="number" aria-label={`${lt.name} override days`} className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-center" value={overrideForm[lt.id] || 0} onChange={e => setOverrideForm({...overrideForm, [lt.id]: parseInt(e.target.value)})} />
                         </div>
                       ))}
                    </div>
                 </div>
              )}

              {modalType === 'TEAM' && (
                 <div className="space-y-4">
                    <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Team Name</label><input required aria-label="Team name" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold focus:ring-4 focus:ring-primary-light transition-all" value={teamForm.name} onChange={e => setTeamForm({...teamForm, name: e.target.value})} /></div>
                    <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Department</label><select aria-label="Team department" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={teamForm.department} onChange={e => setTeamForm({...teamForm, department: e.target.value})}>{departments.map(d => <option key={d} value={d}>{d}</option>)}</select></div>
                    <div className="space-y-1"><label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Team Lead</label><select aria-label="Team lead" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={teamForm.leaderId} onChange={e => setTeamForm({...teamForm, leaderId: e.target.value})}><option value="">-- Assign Lead --</option>{employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select><p className="text-[10px] text-slate-400 px-1">Members report to the lead. The lead's own leave goes to the person set in Reports To on their employee profile, or to HR if none is set.</p></div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Members ({selectedEmployeeIds.size})</label>
                      <div className="relative mb-2">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          placeholder="Search employees..."
                          aria-label="Search employees for team membership"
                          value={memberSearch}
                          onChange={e => setMemberSearch(e.target.value)}
                          className="w-full pl-9 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium outline-none focus:ring-4 focus:ring-primary-light transition-all"
                        />
                      </div>
                      <div className="h-40 overflow-y-auto border border-slate-200 rounded-xl p-2 grid grid-cols-2 gap-2 bg-slate-50/50">
                        {employees
                          .filter(e => !memberSearch || e.name.toLowerCase().includes(memberSearch.toLowerCase()) || (e.employeeId && e.employeeId.toLowerCase().includes(memberSearch.toLowerCase())))
                          .map(e => (
                            <button key={e.id} type="button" aria-pressed={selectedEmployeeIds.has(e.id)} onClick={() => { const next = new Set(selectedEmployeeIds); if (next.has(e.id)) next.delete(e.id); else next.add(e.id); setSelectedEmployeeIds(next); }} className={`p-2 rounded-lg text-xs font-bold cursor-pointer border text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${selectedEmployeeIds.has(e.id) ? 'bg-primary-light border-primary text-primary' : 'bg-white border-slate-100 text-slate-500'}`}>{e.name}</button>
                          ))}
                      </div>
                    </div>
                 </div>
              )}

              {modalType === 'SHIFT' && (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Shift Name</label>
                    <input required aria-label="Shift name" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold focus:ring-4 focus:ring-primary-light transition-all" value={shiftForm.name} onChange={e => setShiftForm({...shiftForm, name: e.target.value})} />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Start Time</label>
                      <input type="time" required aria-label="Shift start time" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftForm.startTime} onChange={e => setShiftForm({...shiftForm, startTime: e.target.value})} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">End Time</label>
                      <input type="time" required aria-label="Shift end time" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftForm.endTime} onChange={e => setShiftForm({...shiftForm, endTime: e.target.value})} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Late Grace (min)</label>
                      <input type="number" aria-label="Late grace period minutes" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftForm.lateGracePeriod} onChange={e => setShiftForm({...shiftForm, lateGracePeriod: parseInt(e.target.value) || 0})} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Early Out Grace (min)</label>
                      <input type="number" aria-label="Early out grace period minutes" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftForm.earlyOutGracePeriod} onChange={e => setShiftForm({...shiftForm, earlyOutGracePeriod: parseInt(e.target.value) || 0})} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Earliest Check-In</label>
                      <input type="time" aria-label="Earliest check-in time" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftForm.earliestCheckIn} onChange={e => setShiftForm({...shiftForm, earliestCheckIn: e.target.value})} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Auto Session Close</label>
                      <input type="time" aria-label="Auto session close time" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftForm.autoSessionCloseTime} onChange={e => setShiftForm({...shiftForm, autoSessionCloseTime: e.target.value})} />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Working Days</label>
                    <div className="flex flex-wrap gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                      {['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map(day => (
                        <button
                          key={day}
                          type="button"
                          onClick={() => {
                            const days = shiftForm.workingDays || [];
                            setShiftForm({
                              ...shiftForm,
                              workingDays: days.includes(day) ? days.filter(d => d !== day) : [...days, day]
                            });
                          }}
                          className={`px-3 py-1.5 rounded-lg text-[10px] font-semibold transition-all ${(shiftForm.workingDays || []).includes(day) ? 'bg-emerald-500 text-white' : 'bg-white text-slate-400 border border-slate-200'}`}
                        >
                          {day.slice(0, 3)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="flex items-center gap-3 p-3 bg-amber-50 rounded-xl border border-amber-100 cursor-pointer">
                    <input type="checkbox" checked={shiftForm.isDefault || false} onChange={e => setShiftForm({...shiftForm, isDefault: e.target.checked})} className="w-4 h-4 accent-amber-500" />
                    <span className="text-xs font-bold text-amber-700">Set as Default Shift (auto-assigned to new employees)</span>
                  </label>
                </div>
              )}

              {modalType === 'SHIFT_OVERRIDE' && (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Select Employee</label>
                    <select required aria-label="Employee for shift override" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm" value={shiftOverrideForm.employeeId} onChange={e => setShiftOverrideForm({...shiftOverrideForm, employeeId: e.target.value})}>
                      <option value="">-- Choose Staff --</option>
                      {employees.map(e => <option key={e.id} value={e.id}>{e.name} ({e.employeeId})</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Assign to Shift</label>
                    <select required aria-label="Shift to assign" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-sm" value={shiftOverrideForm.shiftId} onChange={e => setShiftOverrideForm({...shiftOverrideForm, shiftId: e.target.value})}>
                      {shifts.map(s => <option key={s.id} value={s.id}>{s.name} ({s.startTime}-{s.endTime})</option>)}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Start Date</label>
                      <input type="date" required aria-label="Shift override start date" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftOverrideForm.startDate} onChange={e => setShiftOverrideForm({...shiftOverrideForm, startDate: e.target.value})} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">End Date</label>
                      <input type="date" required aria-label="Shift override end date" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" value={shiftOverrideForm.endDate} onChange={e => setShiftOverrideForm({...shiftOverrideForm, endDate: e.target.value})} />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-400 uppercase px-1">Reason (Optional)</label>
                    <input aria-label="Shift override reason" className="w-full px-5 py-3 bg-slate-50 border border-slate-200 rounded-xl font-bold" placeholder="e.g. Ramadan shift" value={shiftOverrideForm.reason} onChange={e => setShiftOverrideForm({...shiftOverrideForm, reason: e.target.value})} />
                  </div>
                </div>
              )}

              <div className="flex gap-3 pt-4 border-t border-slate-50">
                <button type="button" disabled={isSaving} onClick={() => setShowModal(false)} className="flex-1 py-4 bg-slate-100 rounded-2xl font-semibold uppercase text-[10px] tracking-widest transition-colors hover:bg-slate-200">Cancel</button>
                <button type="submit" disabled={isSaving} className="flex-1 py-4 bg-primary text-white rounded-2xl font-semibold uppercase text-[10px] tracking-widest flex items-center justify-center gap-2 shadow-lg transition-colors hover:bg-primary-hover">{isSaving ? <RefreshCw className="animate-spin" size={16} /> : <><Save size={16} /> Confirm</>}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
export default Organization;
