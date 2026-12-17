import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Search, X, LayoutDashboard, CalendarDays, Users, Network } from 'lucide-react';
import { useSearch } from '../../context/SearchContext';
import { hrService } from '../../services/hrService';
import { apiClient } from '../../services/api.client';

interface SearchItem {
  type: 'workspace' | 'attendance' | 'people' | 'admin';
  title: string;
  description: string;
  hash: string;
}

const TYPE_ORDER: SearchItem['type'][] = ['workspace', 'attendance', 'people', 'admin'];
const TYPE_LABELS: Record<SearchItem['type'], string> = {
  workspace: 'Workspace',
  attendance: 'Attendance',
  people: 'People',
  admin: 'Administration',
};
const TYPE_ICONS: Record<SearchItem['type'], React.FC<{ size?: number; className?: string }>> = {
  workspace: LayoutDashboard,
  attendance: CalendarDays,
  people: Users,
  admin: Network,
};

const MAX_PER_CATEGORY = 5;

// In-app destinations. This is an internal company tool — the search surface
// is the app itself, not public content.
const APP_ITEMS: SearchItem[] = [
  { type: 'workspace', title: 'Dashboard', description: 'Overview and quick actions', hash: '#/dashboard' },
  { type: 'workspace', title: 'Leave', description: 'Apply for leave, approvals and balances', hash: '#/leaves' },
  { type: 'workspace', title: 'Announcements', description: 'Company announcements', hash: '#/announcements' },
  { type: 'workspace', title: 'My Profile', description: 'Personal details and password', hash: '#/profile' },
  { type: 'attendance', title: 'Check In / Check Out', description: 'Quick attendance punch with selfie and GPS', hash: '#/attendance/quick-office' },
  { type: 'attendance', title: 'My Attendance', description: 'Your check-in history', hash: '#/attendance-logs' },
  { type: 'attendance', title: 'Overtime', description: 'Extra hours derived from attendance', hash: '#/overtime' },
  { type: 'people', title: 'Team Directory', description: 'Employees, teams and contact details', hash: '#/employees' },
  { type: 'people', title: 'Performance', description: 'Review cycles and assessments', hash: '#/reviews' },
  { type: 'admin', title: 'Attendance Audit', description: 'Organization-wide attendance records', hash: '#/attendance-audit' },
  { type: 'admin', title: 'Notifications', description: 'Send and manage notifications', hash: '#/admin-notifications' },
  { type: 'admin', title: 'Organization', description: 'Departments, teams, shifts, holidays and settings', hash: '#/organization' },
  { type: 'admin', title: 'Reports', description: 'Attendance and leave reports, CSV and PDF export', hash: '#/reports' },
  { type: 'admin', title: 'Settings', description: 'App settings and administration', hash: '#/settings' },
];

const SearchDialog: React.FC = () => {
  const { isSearchOpen, setSearchOpen } = useSearch();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [peopleItems, setPeopleItems] = useState<SearchItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // People search: directory access is role-scoped server-side (ADMIN/HR see
  // everyone, MANAGER sees their reports, EMPLOYEE sees their own team), so
  // every role can search the people it is allowed to see.
  useEffect(() => {
    if (!isSearchOpen || peopleItems.length > 0) return;
    let cancelled = false;
    const role = apiClient.getAuthRole();
    if (!role || !['ADMIN', 'HR', 'MANAGER', 'TEAM_LEAD', 'MANAGEMENT', 'EMPLOYEE'].includes(role)) return;
    hrService.getEmployees()
      .then((employees) => {
        if (cancelled) return;
        setPeopleItems((employees || [])
          .filter((e: any) => e && e.name)
          .slice(0, 500)
          .map((e: any) => ({
            type: 'people' as const,
            title: e.name,
            description: [e.designation, e.department, e.employeeId].filter(Boolean).join(' • '),
            hash: '#/employee/' + e.id,
          })));
      })
      .catch(() => { /* no directory access — page/tool search only */ });
    return () => { cancelled = true; };
  }, [isSearchOpen, peopleItems.length]);

  // Debounce query
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  // Reset highlight when results change
  useEffect(() => {
    setHighlightIndex(0);
  }, [debouncedQuery]);

  // Focus input on open
  useEffect(() => {
    if (isSearchOpen) {
      setQuery('');
      setDebouncedQuery('');
      setHighlightIndex(0);
      // Small delay for DOM to render
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isSearchOpen]);

  // Remember what had focus before opening; restore it on close so keyboard
  // users return to the search trigger instead of losing their place.
  useEffect(() => {
    if (isSearchOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      return;
    }
    const previous = previousFocusRef.current;
    if (!previous) return;
    previousFocusRef.current = null;
    const fallback = document.querySelector<HTMLElement>('button[aria-label^="Search pages and tools"]');
    window.setTimeout(() => {
      const target = previous.isConnected ? previous : fallback;
      target?.focus({ preventScroll: true });
    }, 0);
  }, [isSearchOpen]);

  // Escape must close the dialog even when focus is outside its subtree (e.g.
  // the browser moved focus to <body>): listen at the document level while open.
  useEffect(() => {
    if (!isSearchOpen) return;
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSearchOpen(false);
      }
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => document.removeEventListener('keydown', onDocumentKeyDown);
  }, [isSearchOpen, setSearchOpen]);

  // Lock body scroll when open
  useEffect(() => {
    if (isSearchOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => { document.body.style.overflow = ''; };
  }, [isSearchOpen]);

  // Filter results
  const filteredByType = useCallback((): Record<SearchItem['type'], SearchItem[]> => {
    const result: Record<SearchItem['type'], SearchItem[]> = {
      workspace: [],
      attendance: [],
      people: [],
      admin: [],
    };
    if (!debouncedQuery.trim()) return result;
    const q = debouncedQuery.toLowerCase();
    for (const item of [...APP_ITEMS, ...peopleItems]) {
      if (result[item.type].length >= MAX_PER_CATEGORY) continue;
      if (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      ) {
        result[item.type].push(item);
      }
    }
    return result;
  }, [debouncedQuery, peopleItems]);

  const grouped = filteredByType();
  const flatResults: SearchItem[] = [];
  for (const type of TYPE_ORDER) {
    flatResults.push(...grouped[type]);
  }
  const hasResults = flatResults.length > 0;
  const hasQuery = debouncedQuery.trim().length > 0;

  const navigateToResult = useCallback((item: SearchItem) => {
    setSearchOpen(false);
    window.location.hash = item.hash;
  }, [setSearchOpen]);

  // Keyboard navigation
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Tab') {
      // Trap Tab/Shift+Tab inside the dialog (aria-modal requires it).
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter(el => el.getClientRects().length > 0);
      if (focusables.length === 0) { e.preventDefault(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex(prev => Math.min(prev + 1, flatResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex(prev => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && flatResults[highlightIndex]) {
      e.preventDefault();
      navigateToResult(flatResults[highlightIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSearchOpen(false);
    }
  }, [flatResults, highlightIndex, navigateToResult, setSearchOpen]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (!resultsRef.current) return;
    const el = resultsRef.current.querySelector(`[data-index="${highlightIndex}"]`);
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex]);

  if (!isSearchOpen) return null;

  let flatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-slate-900/60 px-3 pt-[calc(0.75rem+env(safe-area-inset-top))] backdrop-blur-sm sm:px-4 sm:pt-[calc(10vh+env(safe-area-inset-top))] md:pt-[calc(16vh+env(safe-area-inset-top))]"
      onKeyDown={handleKeyDown}
      onClick={(e) => { if (e.target === e.currentTarget) setSearchOpen(false); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search pages and tools"
        className="flex h-[calc(100dvh-1.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:h-auto sm:max-h-[70vh]"
      >
        {/* Search input bar */}
        <div className="flex flex-shrink-0 items-center gap-3 border-b border-slate-100 px-3 py-2.5 dark:border-slate-700 sm:px-4 sm:py-3">
          <Search size={20} className="text-slate-400 dark:text-slate-500 flex-shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search pages and tools..." aria-label="Search pages and tools"
            className="min-w-0 flex-1 bg-transparent py-1 text-base text-slate-900 outline-none placeholder-slate-400 dark:text-slate-100 dark:placeholder-slate-500 sm:text-sm"
          />
          {/* Esc badge (desktop) / X button (mobile) */}
          <button
            type="button"
            onClick={() => setSearchOpen(false)}
            aria-label="Close search"
            className="-mr-1 flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-300 md:hidden"
          >
            <X size={20} aria-hidden="true" />
          </button>
          <kbd className="hidden items-center rounded-md border border-slate-200 bg-slate-100 px-2 py-1 text-xs font-medium text-slate-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400 md:inline-flex">
            Esc
          </kbd>
        </div>

        {/* Results area */}
        <div ref={resultsRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain sm:max-h-[52vh] sm:flex-none">
          {hasQuery && !hasResults && (
            <div className="flex h-full min-h-[12rem] flex-col items-center justify-center px-6 py-12 text-center">
              <Search size={32} className="mb-3 text-slate-300 dark:text-slate-600" aria-hidden="true" />
              <p className="break-words text-sm text-slate-500 dark:text-slate-400">No results found for "{debouncedQuery}"</p>
            </div>
          )}

          {!hasQuery && (
            <div className="flex h-full min-h-[12rem] flex-col items-center justify-center px-6 py-12 text-center">
              <Search size={32} className="mb-3 text-slate-300 dark:text-slate-600" aria-hidden="true" />
              <p className="text-sm text-slate-500 dark:text-slate-400">Start typing to search...</p>
            </div>
          )}

          {hasResults && TYPE_ORDER.map(type => {
            const items = grouped[type];
            if (items.length === 0) return null;
            const Icon = TYPE_ICONS[type];
            return (
              <div key={type} className="py-2">
                <div className="flex items-center gap-2 px-4 py-2">
                  <Icon size={14} className="flex-shrink-0 text-slate-400 dark:text-slate-500" aria-hidden="true" />
                  <span className="truncate text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {TYPE_LABELS[type]}
                  </span>
                </div>
                {items.map((item) => {
                  flatIndex++;
                  const idx = flatIndex;
                  const isHighlighted = idx === highlightIndex;
                  return (
                    <button
                      key={`${item.type}-${item.hash}-${idx}`}
                      data-index={idx}
                      onClick={() => navigateToResult(item)}
                      onMouseEnter={() => setHighlightIndex(idx)}
                      className={`flex min-h-[44px] w-full items-start gap-3 px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                        isHighlighted
                          ? 'bg-primary/10 dark:bg-primary/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <p title={item.title} className={`truncate text-sm font-medium ${
                          isHighlighted
                            ? 'text-primary'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}>
                          {item.title}
                        </p>
                        <p title={item.description} className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                          {item.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Footer hint bar: keyboard hints from md, live result count always */}
        <div className="flex flex-shrink-0 items-center gap-4 border-t border-slate-100 px-4 py-2 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <span className="hidden items-center gap-1 md:flex">
            <kbd className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium dark:border-slate-600 dark:bg-slate-800">&uarr;&darr;</kbd>
            Navigate
          </span>
          <span className="hidden items-center gap-1 md:flex">
            <kbd className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium dark:border-slate-600 dark:bg-slate-800">&crarr;</kbd>
            Select
          </span>
          <span className="hidden items-center gap-1 md:flex">
            <kbd className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium dark:border-slate-600 dark:bg-slate-800">Esc</kbd>
            Close
          </span>
          <span aria-live="polite" className="ml-auto truncate font-medium text-slate-500 dark:text-slate-400">
            {hasQuery
              ? `${flatResults.length} ${flatResults.length === 1 ? 'result' : 'results'}`
              : 'Pages, tools and people'}
          </span>
        </div>
      </div>
    </div>
  );
};

export default SearchDialog;
