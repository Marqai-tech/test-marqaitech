'use client';
import { useState, useEffect, useCallback } from 'react';
import {
  Btn, PageHeader, Card, Field, Input, Select, Grid, Section, Toggle,
  Check, Radio, Tabs, Table, FormFooter, toast,
  getAuthHeaders, apiUrl, useCompanyOptions,
} from '@/components/emp-ui';
import '../emp-styles.css';

interface IdSeries {
  seriesName: string;
  prefix: string;
  startingNumber: string;
  suffix: string;
  appliesTo: string;
  departmentMapping: string; // BUG-02/BUG-03: optional department mapping
  nextId: string;
  allowManualOverride: boolean;
}

interface SettingsState {
  defaultProbationPeriod: string;
  defaultNoticePeriod: string;
  noticeInProbation: string;
  retirementAge: string;
  dateFormat: string;
  nameDisplay: string;
  autoGenerateEmail: boolean;
  probationReminders: boolean;
  allowBackDatedJoining: boolean;
  mandatoryDocCheck: boolean;
  idSeries: IdSeries[];
  selfService: { section: string; view: boolean; edit: boolean; requiresApproval: boolean; proofRequired: boolean }[];
  notifications: { event: string; description: string; enabled: boolean }[];
  privacy: { field: string; visibleTo: string; maskInExports: boolean }[];
  // BUG-12/13: Portal Access Settings
  portalAccessType: 'immediate' | 'after_approval';
  profileCompletionDeadline: boolean;
  invitationLinkValidity: number;
  firstTimePasswordReset: boolean;
  hrApprovalWorkflow: boolean;
  employeeNotificationSettings: boolean;
}

const INIT_SETTINGS: SettingsState = {
  defaultProbationPeriod: '6 months',
  defaultNoticePeriod: '30',
  noticeInProbation: '15',
  retirementAge: '58',
  dateFormat: 'DD MMM YYYY',
  nameDisplay: 'First Last',
  autoGenerateEmail: true,
  probationReminders: true,
  allowBackDatedJoining: false,
  mandatoryDocCheck: true,
  idSeries: [
    { seriesName: 'Default', prefix: 'MQ-', startingNumber: '0001', suffix: '', appliesTo: 'All employees', departmentMapping: '', nextId: 'MQ-0001', allowManualOverride: false },
    { seriesName: 'Contractors', prefix: 'MQC-', startingNumber: '001', suffix: '', appliesTo: 'Contract', departmentMapping: '', nextId: 'MQC-001', allowManualOverride: false },
    { seriesName: 'Interns', prefix: 'MQI-', startingNumber: '001', suffix: '', appliesTo: 'Intern', departmentMapping: '', nextId: 'MQI-001', allowManualOverride: false },
  ],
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
  // BUG-12/13: Portal Access Settings defaults
  portalAccessType: 'after_approval',
  profileCompletionDeadline: true,
  invitationLinkValidity: 7,
  firstTimePasswordReset: true,
  hrApprovalWorkflow: true,
  employeeNotificationSettings: true,
};

export default function SettingsPage() {
  const [tab, setTab] = useState('General');
  const [settings, setSettings] = useState<SettingsState>(INIT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const { departments } = useCompanyOptions();

  // Load persisted settings
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(apiUrl('/api/employees/settings-config'), { headers: getAuthHeaders() });
        if (res.ok) {
          const data = await res.json();
          const s = data.settings || {};
          // Merge persisted settings over defaults
          if (s.employee_general) {
            setSettings(prev => ({ ...prev, ...s.employee_general }));
          }
          if (s.employee_id_series) {
            setSettings(prev => ({ ...prev, idSeries: s.employee_id_series }));
          }
          if (s.employee_self_service) {
            setSettings(prev => ({ ...prev, selfService: s.employee_self_service }));
          }
          if (s.employee_portal_access) {
            setSettings(prev => ({ ...prev, ...s.employee_portal_access }));
          }
          if (s.employee_notifications) {
            setSettings(prev => ({ ...prev, notifications: s.employee_notifications }));
          }
          if (s.employee_privacy) {
            setSettings(prev => ({ ...prev, privacy: s.employee_privacy }));
          }
        }
      } catch {
        // Use defaults
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const saveSettings = useCallback(async () => {
    setSaving(true);
    try {
      // BUG-03: Also save the ID series in the format expected by employee-id-format.ts
      // so the Add Employee form auto-generates IDs based on the configured series.
      const idFormatConfig = {
        series: settings.idSeries.map((s, i) => ({
          key: `series_${i}`,
          label: s.seriesName,
          prefix: s.prefix,
          startingNumber: parseInt(s.startingNumber) || 1,
          suffix: s.suffix,
          padLength: s.startingNumber.length,
          appliesTo: s.appliesTo.toLowerCase().replace(/[^a-z_]/g, '_'),
          allowManualOverride: s.allowManualOverride,
          departmentMapping: s.departmentMapping || undefined,
        })),
        format: '{PREFIX}-{SEQ}',
        useContextCodes: false,
      };

      // Save each section as a separate setting key
      const saves = [
        { key: 'employee_general', value: {
          defaultProbationPeriod: settings.defaultProbationPeriod,
          defaultNoticePeriod: settings.defaultNoticePeriod,
          noticeInProbation: settings.noticeInProbation,
          retirementAge: settings.retirementAge,
          dateFormat: settings.dateFormat,
          nameDisplay: settings.nameDisplay,
          autoGenerateEmail: settings.autoGenerateEmail,
          probationReminders: settings.probationReminders,
          allowBackDatedJoining: settings.allowBackDatedJoining,
          mandatoryDocCheck: settings.mandatoryDocCheck,
        }, category: 'employee' },
        { key: 'employee_id_series', value: settings.idSeries, category: 'employee' },
        { key: 'employee_id_format', value: idFormatConfig, category: 'employee' },
        { key: 'employee_self_service', value: settings.selfService, category: 'employee' },
        { key: 'employee_portal_access', value: {
          portalAccessType: settings.portalAccessType,
          profileCompletionDeadline: settings.profileCompletionDeadline,
          invitationLinkValidity: settings.invitationLinkValidity,
          firstTimePasswordReset: settings.firstTimePasswordReset,
          hrApprovalWorkflow: settings.hrApprovalWorkflow,
          employeeNotificationSettings: settings.employeeNotificationSettings,
        }, category: 'employee' },
        { key: 'employee_notifications', value: settings.notifications, category: 'employee' },
        { key: 'employee_privacy', value: settings.privacy, category: 'employee' },
      ];

      for (const s of saves) {
        await fetch(apiUrl('/api/employees/settings-config'), {
          method: 'POST',
          headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify(s),
        });
      }
      toast('Settings saved', 'blue');
    } catch {
      toast('Failed to save settings', 'red');
    } finally {
      setSaving(false);
    }
  }, [settings]);

  if (loading) {
    return <div className="content-in"><PageHeader icon="settings" title="Employee Settings" /><Card><div style={{ padding: 40, textAlign: 'center' }} className="muted">Loading settings…</div></Card></div>;
  }

  return (
    <div className="content-in">
      <PageHeader icon="settings" title="Employee Settings"
        sub="Module-wide rules for IDs, self-service, notifications and privacy" />
      <Tabs tabs={['General', 'Employee ID', 'Self Service', 'Portal Access', 'Notifications', 'Privacy']} value={tab} onChange={setTab} />
      <Card>
        {tab === 'General' && <>
          <Section title="Defaults"><Grid cols={3}>
            <Field label="Default Probation Period" req><Select options={['3 months', '6 months', 'None']} value={settings.defaultProbationPeriod} onChange={(v: string) => setSettings(p => ({ ...p, defaultProbationPeriod: v }))} /></Field>
            <Field label="Default Notice Period (days)" req><Input type="number" value={settings.defaultNoticePeriod} onChange={(e: any) => setSettings(p => ({ ...p, defaultNoticePeriod: e.target.value }))} /></Field>
            <Field label="Notice in Probation (days)"><Input type="number" value={settings.noticeInProbation} onChange={(e: any) => setSettings(p => ({ ...p, noticeInProbation: e.target.value }))} /></Field>
            <Field label="Retirement Age" req><Input type="number" value={settings.retirementAge} onChange={(e: any) => setSettings(p => ({ ...p, retirementAge: e.target.value }))} /></Field>
            <Field label="Date Format"><Select options={['DD MMM YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY']} value={settings.dateFormat} onChange={(v: string) => setSettings(p => ({ ...p, dateFormat: v }))} /></Field>
            <Field label="Name Display"><Select options={['First Last', 'Last, First', 'Display name']} value={settings.nameDisplay} onChange={(v: string) => setSettings(p => ({ ...p, nameDisplay: v }))} /></Field>
          </Grid></Section>
          <Section title="Behaviour">
            <Toggle on={settings.autoGenerateEmail} label="Auto-generate official email" sub="Create email from first name + last initial on employee creation" onChange={() => setSettings(p => ({ ...p, autoGenerateEmail: !p.autoGenerateEmail }))} />
            <Toggle on={settings.probationReminders} label="Probation reminders" sub="Notify managers 15 days before probation end" onChange={() => setSettings(p => ({ ...p, probationReminders: !p.probationReminders }))} />
            <Toggle on={settings.allowBackDatedJoining} label="Allow back-dated joining" sub="Permit joining dates in a closed payroll period" onChange={() => setSettings(p => ({ ...p, allowBackDatedJoining: !p.allowBackDatedJoining }))} />
            <Toggle on={settings.mandatoryDocCheck} label="Mandatory document check before activation" onChange={() => setSettings(p => ({ ...p, mandatoryDocCheck: !p.mandatoryDocCheck }))} />
          </Section>
        </>}
        {tab === 'Employee ID' && <>
          <Section title="ID Series" right={<Btn small icon="plus" onClick={() => setSettings(p => ({ ...p, idSeries: [...p.idSeries, { seriesName: 'New Series', prefix: '', startingNumber: '0001', suffix: '', appliesTo: 'All employees', departmentMapping: '', nextId: '', allowManualOverride: false }] }))}>Add Series</Btn>}><p className="muted sm" style={{ marginBottom: 12 }}>Configure ID series with optional Department mapping. When an employee is created, the correct series is selected based on the employee's department.</p></Section>
          <Table
            cols={[
              { k: 0, h: 'Series Name' },
              { k: 1, h: 'Prefix' },
              { k: 2, h: 'Starting #' },
              { k: 3, h: 'Applies To' },
              { k: 4, h: 'Department Mapping' },
              { k: 5, h: 'Preview' },
              { k: 6, h: 'Manual Override' },
              { k: 7, h: '' },
            ]}
            rows={settings.idSeries.map((s, i) => [
              <input key="n" className="inp" style={{ height: 34, minWidth: 100 }} value={s.seriesName} onChange={(e) => setSettings(p => { const idSeries = [...p.idSeries]; idSeries[i] = { ...s, seriesName: e.target.value, nextId: `${s.prefix}${s.startingNumber}${s.suffix}` }; return { ...p, idSeries }; })} />,
              <input key="p" className="inp" style={{ height: 34, minWidth: 60 }} value={s.prefix} onChange={(e) => setSettings(p => { const idSeries = [...p.idSeries]; idSeries[i] = { ...s, prefix: e.target.value, nextId: `${e.target.value}${s.startingNumber}${s.suffix}` }; return { ...p, idSeries }; })} />,
              <input key="s" className="inp" style={{ height: 34, minWidth: 60 }} value={s.startingNumber} onChange={(e) => setSettings(p => { const idSeries = [...p.idSeries]; idSeries[i] = { ...s, startingNumber: e.target.value, nextId: `${s.prefix}${e.target.value}${s.suffix}` }; return { ...p, idSeries }; })} />,
              <select key="a" className="inp" style={{ height: 34, minWidth: 80 }} value={s.appliesTo} onChange={(e) => setSettings(p => { const idSeries = [...p.idSeries]; idSeries[i] = { ...s, appliesTo: e.target.value }; return { ...p, idSeries }; })}><option>All employees</option><option>Full-time</option><option>Contract</option><option>Intern</option></select>,
              <select key="d" className="inp" style={{ height: 34, minWidth: 100 }} value={s.departmentMapping} onChange={(e) => setSettings(p => { const idSeries = [...p.idSeries]; idSeries[i] = { ...s, departmentMapping: e.target.value }; return { ...p, idSeries }; })}>
                <option value="">All departments</option>
                {departments.map((d: string) => <option key={d} value={d}>{d}</option>)}
              </select>,
              <span key="pr" className="mono">{s.prefix}{s.startingNumber}{s.suffix}</span>,
              <Toggle key="m" on={s.allowManualOverride} onChange={() => setSettings(p => { const idSeries = [...p.idSeries]; idSeries[i] = { ...s, allowManualOverride: !s.allowManualOverride }; return { ...p, idSeries }; })} />,
              <Btn key="del" small variant="ghost" icon="trash" onClick={() => setSettings(p => ({ ...p, idSeries: p.idSeries.filter((_, idx) => idx !== i) }))} />,
            ])}
          />
        </>}
        {tab === 'Self Service' && (
          <Section title="What employees can edit" sub="Changes go to Update Requests for approval unless marked direct">
            <Table cols={[
              { k: 0, h: 'Section', r: (r: any) => <b>{r[0]}</b> },
              { k: 1, h: 'View', r: (r: any) => <Check def={!!r[1]} /> },
              { k: 2, h: 'Edit', r: (r: any) => <Check def={!!r[2]} /> },
              { k: 3, h: 'Requires Approval', r: (r: any) => <Check def={!!r[3]} /> },
              { k: 4, h: 'Proof Required', r: (r: any) => <Check def={!!r[4]} /> },
            ]}
              rows={settings.selfService.map(s => [s.section, s.view, s.edit, s.requiresApproval, s.proofRequired])}
            />
          </Section>
        )}
        {/* BUG-12/13: Portal Access Settings */}
        {tab === 'Portal Access' && (
          <Section title="Employee Self-Service Portal Access Settings" sub="Control when employees get access to the full ESS portal">
            <div style={{ marginBottom: 20 }}>
              <div className="strong sm" style={{ marginBottom: 12, textTransform: 'uppercase', letterSpacing: '.06em', color: '#64748b' }}>Select Portal Access Type</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                {/* Option 1 — Immediate Access */}
                <div
                  onClick={() => setSettings(p => ({ ...p, portalAccessType: 'immediate' }))}
                  style={{
                    cursor: 'pointer',
                    padding: '20px 22px',
                    borderRadius: 12,
                    border: settings.portalAccessType === 'immediate' ? '2px solid #3b82f6' : '1px solid #e2e8f0',
                    background: settings.portalAccessType === 'immediate' ? '#eff6ff' : '#fff',
                    transition: 'all 0.15s',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <span style={{
                      width: 18, height: 18, borderRadius: '50%',
                      border: settings.portalAccessType === 'immediate' ? '5px solid #3b82f6' : '2px solid #cbd5e1',
                      display: 'inline-block',
                    }} />
                    <b style={{ fontSize: 15 }}>Option 1 — Immediate Access</b>
                  </div>
                  <p className="muted sm" style={{ margin: 0, lineHeight: 1.5 }}>
                    Employee can access the full Employee Self-Service Portal immediately after account activation.
                  </p>
                </div>
                {/* Option 2 — Access After HR Approval */}
                <div
                  onClick={() => setSettings(p => ({ ...p, portalAccessType: 'after_approval' }))}
                  style={{
                    cursor: 'pointer',
                    padding: '20px 22px',
                    borderRadius: 12,
                    border: settings.portalAccessType === 'after_approval' ? '2px solid #3b82f6' : '1px solid #e2e8f0',
                    background: settings.portalAccessType === 'after_approval' ? '#eff6ff' : '#fff',
                    transition: 'all 0.15s',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <span style={{
                      width: 18, height: 18, borderRadius: '50%',
                      border: settings.portalAccessType === 'after_approval' ? '5px solid #3b82f6' : '2px solid #cbd5e1',
                      display: 'inline-block',
                    }} />
                    <b style={{ fontSize: 15 }}>Option 2 — Access After HR Approval</b>
                  </div>
                  <p className="muted sm" style={{ margin: 0, lineHeight: 1.5 }}>
                    Employee can complete onboarding details first. HR approval is required before full portal access is enabled.
                  </p>
                </div>
              </div>
            </div>

            {/* Additional configuration */}
            <div className="strong sm" style={{ marginBottom: 12, textTransform: 'uppercase', letterSpacing: '.06em', color: '#64748b' }}>Additional Configuration</div>
            <Toggle
              on={settings.profileCompletionDeadline}
              label="Enable employee profile completion deadline"
              sub="Set a deadline for employees to complete their onboarding profile"
              onChange={() => setSettings(p => ({ ...p, profileCompletionDeadline: !p.profileCompletionDeadline }))}
            />
            <Field label="Invitation Link Validity (days)" hint="How long the onboarding link stays valid">
              <Input
                type="number"
                value={String(settings.invitationLinkValidity)}
                onChange={(e: any) => setSettings(p => ({ ...p, invitationLinkValidity: parseInt(e.target.value) || 7 }))}
              />
            </Field>
            <Toggle
              on={settings.firstTimePasswordReset}
              label="Configure first-time password reset"
              sub="Force employees to change their temporary password on first login"
              onChange={() => setSettings(p => ({ ...p, firstTimePasswordReset: !p.firstTimePasswordReset }))}
            />
            <Toggle
              on={settings.hrApprovalWorkflow}
              label="Enable HR approval workflow"
              sub="Require HR to review and approve submitted information before full portal access"
              onChange={() => setSettings(p => ({ ...p, hrApprovalWorkflow: !p.hrApprovalWorkflow }))}
            />
            <Toggle
              on={settings.employeeNotificationSettings}
              label="Configure employee notification settings"
              sub="Send notifications to employees at each stage of the onboarding process"
              onChange={() => setSettings(p => ({ ...p, employeeNotificationSettings: !p.employeeNotificationSettings }))}
            />

            {/* Workflow explanation */}
            <div style={{ marginTop: 20, padding: '16px 18px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10 }}>
              <div className="strong sm" style={{ marginBottom: 10, color: '#475569' }}>Onboarding Workflow</div>
              <div className="muted sm" style={{ lineHeight: 1.8 }}>
                {settings.portalAccessType === 'immediate'
                  ? 'HR creates employee → System generates credentials → Invitation email sent → Employee logs in → Full portal access enabled immediately'
                  : 'HR creates employee → System generates credentials → Invitation email sent → Employee logs in → Employee completes onboarding → HR verifies information → Full portal access enabled'}
              </div>
            </div>
          </Section>
        )}
        {tab === 'Notifications' && (
          <Section title="Events">
            {settings.notifications.map((n, i) => <Toggle key={n.event} on={n.enabled} label={n.event} sub={n.description} onChange={() => setSettings(p => { const notifications = [...p.notifications]; notifications[i] = { ...n, enabled: !n.enabled }; return { ...p, notifications }; })} />)}
          </Section>
        )}
        {tab === 'Privacy' && (
          <Section title="Field visibility">
            <Table cols={[
              { k: 0, h: 'Field', r: (r: any) => <b>{r[0]}</b> },
              { k: 1, h: 'Visible To', r: (r: any) => <Select options={['Everyone', 'Managers & HR', 'HR only', 'Self & HR']} value={r[1]} /> },
              { k: 2, h: 'Mask in Exports', r: (r: any) => <Check def={!!r[2]} /> },
            ]}
              rows={settings.privacy.map(p => [p.field, p.visibleTo, p.maskInExports])}
            />
          </Section>
        )}
        <FormFooter primary={saving ? 'Saving…' : 'Save Settings'} secondary="Reset" note="Changes apply to all new records immediately" onSubmit={() => saveSettings()} />
      </Card>
    </div>
  );
}
