'use client';
import { useState, useEffect, useCallback } from 'react';
import {
  Icon, Btn, PageHeader, Card, Field, Input, Select,
  Grid, Section, Radio, Table, Check, Tabs, toast,
  getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

const DEFAULTS = {
  general: {
    defaultProbationPeriod: '6 months', defaultNoticePeriodDays: 30, noticeInProbationDays: 15,
    retirementAge: 58, dateFormat: 'DD MMM YYYY', nameDisplay: 'First Last',
    autoGenerateEmail: true, probationReminders: true, allowBackDatedJoining: false, mandatoryDocumentCheck: true,
  },
  employeeId: {
    series: [
      { name: 'Default', prefix: 'MQ-', startingNumber: '0001', suffix: '', appliesTo: 'All employees', lastIssued: 'MQ-0048', allowManualOverride: false },
      { name: 'Contractors', prefix: 'MQC-', startingNumber: '001', suffix: '', appliesTo: 'Contract', lastIssued: 'MQC-012', allowManualOverride: false },
      { name: 'Interns', prefix: 'MQI-', startingNumber: '001', suffix: '', appliesTo: 'Intern', lastIssued: 'MQI-007', allowManualOverride: false },
    ],
  },
  selfService: [
    { section: 'Personal Information', view: true, edit: true, requiresApproval: false, proofRequired: false },
    { section: 'Contact & Address', view: true, edit: true, requiresApproval: true, proofRequired: true },
    { section: 'Emergency Contact', view: true, edit: true, requiresApproval: false, proofRequired: false },
    { section: 'Bank Details', view: true, edit: true, requiresApproval: true, proofRequired: true },
    { section: 'Education', view: true, edit: true, requiresApproval: true, proofRequired: true },
    { section: 'Job Details', view: true, edit: false, requiresApproval: false, proofRequired: false },
    { section: 'Compensation', view: true, edit: false, requiresApproval: false, proofRequired: false },
    { section: 'Documents', view: true, edit: true, requiresApproval: true, proofRequired: false },
  ],
  notifications: [
    { event: 'New joiner announcement', description: 'Email all employees on joining day', enabled: true },
    { event: 'Birthday wishes', description: 'Post on wall and email', enabled: true },
    { event: 'Work anniversary', description: 'Notify employee and manager', enabled: false },
    { event: 'Update request submitted', description: 'Notify HR approvers', enabled: true },
    { event: 'Resignation submitted', description: 'Notify manager, HR', enabled: true },
    { event: 'Document expiry', description: 'Passport / visa — 30 days before', enabled: true },
    { event: 'Probation due', description: '15 days before end date', enabled: true },
  ],
  privacy: [
    { field: 'Date of Birth', visibleTo: 'Managers & HR', maskInExports: false },
    { field: 'Personal Mobile', visibleTo: 'Managers & HR', maskInExports: false },
    { field: 'Salary / CTC', visibleTo: 'HR only', maskInExports: true },
    { field: 'Bank Account', visibleTo: 'Self & HR', maskInExports: true },
    { field: 'PAN / Aadhaar', visibleTo: 'Self & HR', maskInExports: true },
    { field: 'Home Address', visibleTo: 'HR only', maskInExports: true },
  ],
};

type Settings = typeof DEFAULTS;
type Series = (typeof DEFAULTS.employeeId.series)[number];

function ToggleRow({ label, sub, on, onChange }: any) {
  return (
    <div className="tgl-row" onClick={() => onChange(!on)}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

// Next ID preview: lastIssued number + 1, padded to the starting-number width
function nextIdPreview(s: Partial<Series>): string {
  const start = String(s.startingNumber || '0001');
  const width = start.replace(/\D/g, '').length || 4;
  let next = parseInt(start.replace(/\D/g, '') || '1', 10);
  const m = /(\d+)\s*$/.exec(s.lastIssued || '');
  if (m) next = parseInt(m[1], 10) + 1;
  return `${s.prefix || ''}${String(next).padStart(width, '0')}${s.suffix || ''}`;
}

export default function EmployeeSettingsPage() {
  const [tab, setTab] = useState('General');
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Employee ID series editor state
  const [seriesForm, setSeriesForm] = useState<Series | null>(null);
  const [seriesEditIdx, setSeriesEditIdx] = useState<number>(-1);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employee-settings'), { headers: getAuthHeaders() });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.settings) {
        setSettings({
          general: { ...DEFAULTS.general, ...(json.settings.general || {}) },
          employeeId: { series: (json.settings.employeeId?.series || DEFAULTS.employeeId.series) },
          selfService: json.settings.selfService || DEFAULTS.selfService,
          notifications: json.settings.notifications || DEFAULTS.notifications,
          privacy: json.settings.privacy || DEFAULTS.privacy,
        });
      }
    } catch { /* keep defaults */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const touch = () => setDirty(true);

  const set = (path: string, value: any) => {
    setSettings(prev => {
      const next = { ...prev } as any;
      const parts = path.split('.');
      let obj = next;
      for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
      obj[parts[parts.length - 1]] = value;
      return next;
    });
    touch();
  };

  const setSsRow = (idx: number, key: string, value: any) => {
    setSettings(prev => ({ ...prev, selfService: prev.selfService.map((r, i) => i === idx ? { ...r, [key]: value } : r) }));
    touch();
  };
  const setNRow = (idx: number, value: boolean) => {
    setSettings(prev => ({ ...prev, notifications: prev.notifications.map((r, i) => i === idx ? { ...r, enabled: value } : r) }));
    touch();
  };
  const setPRow = (idx: number, key: string, value: any) => {
    setSettings(prev => ({ ...prev, privacy: prev.privacy.map((r, i) => i === idx ? { ...r, [key]: value } : r) }));
    touch();
  };

  // Series CRUD (applies to state; persisted with Save Settings)
  const openNewSeries = () => {
    setSeriesEditIdx(-1);
    setSeriesForm({ name: '', prefix: '', startingNumber: '0001', suffix: '', appliesTo: 'All employees', lastIssued: '', allowManualOverride: false });
  };
  const openEditSeries = (idx: number) => {
    setSeriesEditIdx(idx);
    setSeriesForm({ ...settings.employeeId.series[idx] });
  };
  const applySeries = () => {
    if (!seriesForm) return;
    if (!seriesForm.name || !seriesForm.prefix) { toast('Series Name and Prefix are required', 'red'); return; }
    setSettings(prev => {
      const list = [...prev.employeeId.series];
      if (seriesEditIdx >= 0) list[seriesEditIdx] = seriesForm;
      else list.push(seriesForm);
      return { ...prev, employeeId: { series: list } };
    });
    touch();
    toast(seriesEditIdx >= 0 ? 'Series updated — click Save Settings to apply' : 'Series added — click Save Settings to apply');
    setSeriesForm(null); setSeriesEditIdx(-1);
  };
  const deleteSeries = (idx: number) => {
    if (!window.confirm(`Delete series "${settings.employeeId.series[idx].name}"?`)) return;
    setSettings(prev => ({ ...prev, employeeId: { series: prev.employeeId.series.filter((_, i) => i !== idx) } }));
    touch();
    toast('Series removed — click Save Settings to apply', 'blue');
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/employee-settings'), {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ settings }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast('Settings saved successfully');
      setDirty(false);
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setSaving(false); }
  };

  const reset = () => { setSettings(DEFAULTS); setDirty(true); toast('Reset to defaults (not saved)', 'blue'); };

  if (loading) {
    return (
      <div className="content-in" style={{ padding: '40px 0' }}>
        <div className="center muted" style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
          Loading employee settings…
        </div>
      </div>
    );
  }

  const g = settings.general;

  return (
    <div className="content-in">
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      <PageHeader icon="settings" title="Employee Settings" sub="Module-wide rules for IDs, self-service, notifications and privacy" />
      <Tabs tabs={['General', 'Employee ID', 'Self Service', 'Notifications', 'Privacy']} value={tab} onChange={setTab} />
      <Card>
        {tab === 'General' && <>
          <Section title="Defaults"><Grid cols={3}>
            <Field label="Default Probation Period" req>
              <Select options={['3 months', '6 months', 'None']} value={g.defaultProbationPeriod} onChange={(e: any) => set('general.defaultProbationPeriod', e.target.value)} />
            </Field>
            <Field label="Default Notice Period (days)" req>
              <Input type="number" value={g.defaultNoticePeriodDays} onChange={(e: any) => set('general.defaultNoticePeriodDays', +e.target.value)} />
            </Field>
            <Field label="Notice in Probation (days)">
              <Input type="number" value={g.noticeInProbationDays} onChange={(e: any) => set('general.noticeInProbationDays', +e.target.value)} />
            </Field>
            <Field label="Retirement Age" req>
              <Input type="number" value={g.retirementAge} onChange={(e: any) => set('general.retirementAge', +e.target.value)} />
            </Field>
            <Field label="Date Format">
              <Select options={['DD MMM YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY']} value={g.dateFormat} onChange={(e: any) => set('general.dateFormat', e.target.value)} />
            </Field>
            <Field label="Name Display">
              <Select options={['First Last', 'Last, First', 'Display name']} value={g.nameDisplay} onChange={(e: any) => set('general.nameDisplay', e.target.value)} />
            </Field>
          </Grid></Section>
          <Section title="Behaviour">
            <ToggleRow label="Auto-generate official email" sub="Create email from first name + last initial on employee creation" on={g.autoGenerateEmail} onChange={(v: boolean) => set('general.autoGenerateEmail', v)} />
            <ToggleRow label="Probation reminders" sub="Notify managers 15 days before probation end" on={g.probationReminders} onChange={(v: boolean) => set('general.probationReminders', v)} />
            <ToggleRow label="Allow back-dated joining" sub="Permit joining dates in a closed payroll period" on={g.allowBackDatedJoining} onChange={(v: boolean) => set('general.allowBackDatedJoining', v)} />
            <ToggleRow label="Mandatory document check before activation" on={g.mandatoryDocumentCheck} onChange={(v: boolean) => set('general.mandatoryDocumentCheck', v)} />
          </Section>
        </>}

        {tab === 'Employee ID' && <>
          <Section title="ID Series" right={<Btn small icon="plus" onClick={openNewSeries}>Add Series</Btn>}>
            {seriesForm ? (
              <Grid cols={4}>
                <Field label="Series Name" req><Input value={seriesForm.name} onChange={(e: any) => setSeriesForm({ ...seriesForm, name: e.target.value })} /></Field>
                <Field label="Prefix" req><Input value={seriesForm.prefix} onChange={(e: any) => setSeriesForm({ ...seriesForm, prefix: e.target.value.toUpperCase() })} /></Field>
                <Field label="Starting Number" req><Input value={seriesForm.startingNumber} onChange={(e: any) => setSeriesForm({ ...seriesForm, startingNumber: e.target.value.replace(/\D/g, '') })} /></Field>
                <Field label="Suffix"><Input value={seriesForm.suffix} onChange={(e: any) => setSeriesForm({ ...seriesForm, suffix: e.target.value })} /></Field>
                <Field label="Applies To"><Select options={['All employees', 'Full-time', 'Contract', 'Intern']} value={seriesForm.appliesTo} onChange={(e: any) => setSeriesForm({ ...seriesForm, appliesTo: e.target.value })} /></Field>
                <Field label="Next ID" hint="Preview"><Input value={nextIdPreview(seriesForm)} readOnly className="inp ro" /></Field>
                <Field label="Allow Manual Override"><Radio options={['No', 'Yes']} value={seriesForm.allowManualOverride ? 'Yes' : 'No'} onChange={(v: string) => setSeriesForm({ ...seriesForm, allowManualOverride: v === 'Yes' })} /></Field>
                <Field label=" " hint="&nbsp;">
                  <div className="row g8">
                    <Btn small variant="primary" icon="check" onClick={applySeries}>{seriesEditIdx >= 0 ? 'Update Series' : 'Add'}</Btn>
                    <Btn small onClick={() => { setSeriesForm(null); setSeriesEditIdx(-1); }}>Cancel</Btn>
                  </div>
                </Field>
              </Grid>
            ) : (
              <p className="muted sm" style={{ margin: 0, padding: '6px 0 14px' }}>
                Manage the employee-ID numbering series below. Changes are saved with <b>Save Settings</b>.
              </p>
            )}
          </Section>
          <Table cols={[
            { k: 'name', h: 'Series', r: (r: any) => <b>{r.name}</b> },
            { k: 'fmt', h: 'Format', r: (r: any) => <span className="mono">{`${r.prefix}####${r.suffix || ''}`}</span> },
            { k: 'appliesTo', h: 'Applies To' },
            { k: 'lastIssued', h: 'Last Issued', r: (r: any) => <span className="mono">{r.lastIssued || '—'}</span> },
            { k: 'next', h: 'Next ID', r: (r: any) => <span className="mono">{nextIdPreview(r)}</span> },
            { k: 'x', h: '', align: 'right' as const, r: (r: any) => (
              <div className="row g6 jr">
                <Icon name="edit" size={14} style={{ cursor: 'pointer' }} onClick={() => openEditSeries(settings.employeeId.series.indexOf(r))} />
                <Icon name="trash" size={14} style={{ cursor: 'pointer', color: '#ef4444' }} onClick={() => deleteSeries(settings.employeeId.series.indexOf(r))} />
              </div>
            )},
          ]} rows={settings.employeeId.series} />
        </>}

        {tab === 'Self Service' && (
          <Section title="What employees can edit" sub="Changes go to Update Requests for approval unless marked direct">
            <Table cols={[
              { k: 'section', h: 'Section', r: (r: any) => <b>{r.section}</b> },
              { k: 'view', h: 'View', r: (r: any) => <Check on={r.view} onChange={(v: boolean) => setSsRow(settings.selfService.indexOf(r), 'view', v)} /> },
              { k: 'edit', h: 'Edit', r: (r: any) => <Check on={r.edit} onChange={(v: boolean) => setSsRow(settings.selfService.indexOf(r), 'edit', v)} /> },
              { k: 'approval', h: 'Requires Approval', r: (r: any) => <Check on={r.requiresApproval} onChange={(v: boolean) => setSsRow(settings.selfService.indexOf(r), 'requiresApproval', v)} /> },
              { k: 'proof', h: 'Proof Required', r: (r: any) => <Check on={r.proofRequired} onChange={(v: boolean) => setSsRow(settings.selfService.indexOf(r), 'proofRequired', v)} /> },
            ]} rows={settings.selfService} />
          </Section>
        )}

        {tab === 'Notifications' && (
          <Section title="Events">
            {settings.notifications.map((n, i) => (
              <ToggleRow key={n.event} label={n.event} sub={n.description} on={n.enabled} onChange={(v: boolean) => setNRow(i, v)} />
            ))}
          </Section>
        )}

        {tab === 'Privacy' && (
          <Section title="Field visibility">
            <Table cols={[
              { k: 'field', h: 'Field', r: (r: any) => <b>{r.field}</b> },
              { k: 'visibleTo', h: 'Visible To', r: (r: any) => <Select options={['Everyone', 'Managers & HR', 'HR only', 'Self & HR']} value={r.visibleTo} onChange={(e: any) => setPRow(settings.privacy.indexOf(r), 'visibleTo', e.target.value)} /> },
              { k: 'mask', h: 'Mask in Exports', r: (r: any) => <Check on={r.maskInExports} onChange={(v: boolean) => setPRow(settings.privacy.indexOf(r), 'maskInExports', v)} /> },
            ]} rows={settings.privacy} />
          </Section>
        )}

        <div className="ffoot">
          <span className="muted xs">{dirty ? 'Unsaved changes — click Save Settings to apply' : 'Changes apply to all new records immediately'}</span>
          <div className="row g8">
            <Btn onClick={reset}>Reset</Btn>
            <Btn variant="primary" icon="check" disabled={saving} onClick={save}>
              {saving ? 'Saving…' : 'Save Settings'}
            </Btn>
          </div>
        </div>
      </Card>
    </div>
  );
}
