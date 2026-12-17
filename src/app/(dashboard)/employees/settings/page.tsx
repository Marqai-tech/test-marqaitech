'use client';
import { useState, useEffect, useCallback } from 'react';
import {
  Icon, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Toggle, Check, Radio, Tabs, Table, toast,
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

function ToggleRow({ label, sub, on, onChange }: any) {
  return (
    <div className="tgl-row" onClick={() => onChange(!on)}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

export default function EmployeeSettingsPage() {
  const [tab, setTab] = useState('General');
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/employee-settings'), { headers: getAuthHeaders() });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.settings) {
        // Merge with defaults so new keys always exist
        setSettings({
          general: { ...DEFAULTS.general, ...(json.settings.general || {}) },
          employeeId: json.settings.employeeId || DEFAULTS.employeeId,
          selfService: json.settings.selfService || DEFAULTS.selfService,
          notifications: json.settings.notifications || DEFAULTS.notifications,
          privacy: json.settings.privacy || DEFAULTS.privacy,
        });
      }
    } catch { /* keep defaults */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const set = (path: string, value: any) => {
    setSettings(prev => {
      const next = { ...prev } as any;
      const parts = path.split('.');
      let obj = next;
      for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
      obj[parts[parts.length - 1]] = value;
      return next;
    });
    setDirty(true);
  };

  const setSsRow = (idx: number, key: string, value: any) => {
    setSettings(prev => {
      const ss = prev.selfService.map((r, i) => i === idx ? { ...r, [key]: value } : r);
      return { ...prev, selfService: ss };
    });
    setDirty(true);
  };
  const setNRow = (idx: number, value: boolean) => {
    setSettings(prev => {
      const ns = prev.notifications.map((r, i) => i === idx ? { ...r, enabled: value } : r);
      return { ...prev, notifications: ns };
    });
    setDirty(true);
  };
  const setPRow = (idx: number, key: string, value: any) => {
    setSettings(prev => {
      const ps = prev.privacy.map((r, i) => i === idx ? { ...r, [key]: value } : r);
      return { ...prev, privacy: ps };
    });
    setDirty(true);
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
              <Select options={['3 months', '6 months', 'None']} defaultValue={g.defaultProbationPeriod} onChange={(e: any) => set('general.defaultProbationPeriod', e.target.value)} />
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
              <Select options={['DD MMM YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY']} defaultValue={g.dateFormat} onChange={(e: any) => set('general.dateFormat', e.target.value)} />
            </Field>
            <Field label="Name Display">
              <Select options={['First Last', 'Last, First', 'Display name']} defaultValue={g.nameDisplay} onChange={(e: any) => set('general.nameDisplay', e.target.value)} />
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
          <Section title="ID Series" right={<Btn small icon="plus" onClick={() => toast('Add Series — coming soon', 'blue')}>Add Series</Btn>}><Grid cols={4}>
            <Field label="Series Name" req><Input defaultValue="Default" /></Field>
            <Field label="Prefix" req><Input defaultValue="MQ-" /></Field>
            <Field label="Starting Number" req><Input defaultValue="0001" /></Field>
            <Field label="Suffix"><Input /></Field>
            <Field label="Applies To"><Select options={['All employees', 'Full-time', 'Contract', 'Intern']} defaultValue="All employees" /></Field>
            <Field label="Next ID" hint="Preview"><Input value="MQ-0049" readOnly className="inp ro" /></Field>
            <Field label="Allow Manual Override"><Radio options={['No', 'Yes']} /></Field>
          </Grid></Section>
          <Table cols={[
            { k: 0, h: 'Series' },
            { k: 1, h: 'Format', r: (r: any) => <span className="mono">{r[1]}</span> },
            { k: 2, h: 'Applies To' },
            { k: 3, h: 'Last Issued', r: (r: any) => <span className="mono">{r[3]}</span> },
          ]} rows={settings.employeeId.series.map((s: any) => [s.name, `${s.prefix}####${s.suffix}`, s.appliesTo, s.lastIssued])} />
        </>}

        {tab === 'Self Service' && (
          <Section title="What employees can edit" sub="Changes go to Update Requests for approval unless marked direct">
            <Table cols={[
              { k: 0, h: 'Section', r: (r: any) => <b>{r[0]}</b> },
              { k: 1, h: 'View', r: (r: any) => <Check def={r[1]} /> },
              { k: 2, h: 'Edit', r: (r: any) => <Check def={r[2]} /> },
              { k: 3, h: 'Requires Approval', r: (r: any) => <Check def={r[3]} /> },
              { k: 4, h: 'Proof Required', r: (r: any) => <Check def={r[4]} /> },
            ]} rows={settings.selfService.map((r: any) => [r.section, r.view, r.edit, r.requiresApproval, r.proofRequired])} />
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
              { k: 0, h: 'Field', r: (r: any) => <b>{r[0]}</b> },
              { k: 1, h: 'Visible To', r: (r: any) => <Select options={['Everyone', 'Managers & HR', 'HR only', 'Self & HR']} defaultValue={r[1]} /> },
              { k: 2, h: 'Mask in Exports', r: (r: any) => <Check def={r[2]} /> },
            ]} rows={settings.privacy.map((r: any) => [r.field, r.visibleTo, r.maskInExports])} />
          </Section>
        )}

        <div className="ffoot">
          <span className="muted xs">{dirty ? 'Unsaved changes' : 'Changes apply to all new records immediately'}</span>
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
