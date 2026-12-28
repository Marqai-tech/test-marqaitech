'use client';

/**
 * Roles master — /company/masters/role (QA v10: BUG_549, BUG_550, BUG_551)
 *
 * Backed by the RBAC Role table (NOT the generic EmployeeMasterItem list): the
 * same GET /api/rbac/roles feeds the Add Employee "Employee Role" dropdown, so a
 * role created here is selectable there immediately and controls access.
 *
 *   Roles tab        — Role key badge, name, description, data scope, Used
 *                     (real number of users: assignments + legacy role keys),
 *                     permission count, status; create / edit / delete (a role in
 *                     use cannot be deleted — the API answers 409).
 *   Permissions tab  — matrix: module rows × View / Create / Edit / Delete /
 *                     Approve / Export columns (+ the module's other actions),
 *                     data scope (Own / Team / Department / Branch / All).
 *                     Saved through PUT /api/rbac/roles/{id}/permissions.
 *
 * Super Admin calls carry the selected tenant (?tenantId=) so the request is
 * routed to that tenant's database (BUG_545).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { apiFetch } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoField, CoDrawer, CoModal, CoSearchIn, CoSeg } from '@/components/company/co-ui';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';

type DataScope = 'own' | 'team' | 'department' | 'branch' | 'all';
const SCOPES: Array<[DataScope, string]> = [
  ['own', 'Own records'],
  ['team', 'Own + team'],
  ['department', 'Department'],
  ['branch', 'Branch'],
  ['all', 'Whole company'],
];

interface RoleRow {
  id: string;
  name: string;
  key: string;
  description: string | null;
  isSystem: boolean;
  level: number;
  status: string;
  used: number;
  userCount: number;
  permissionCount: number;
  dataScope: DataScope | null;
  tenantId: string | null;
}
interface Perm {
  id: string;
  action: string;
  granted: boolean;
  explicitlyDenied: boolean;
}
interface ModuleRow {
  id: string;
  key: string;
  name: string;
  category: string;
  permissions: Perm[];
}
interface MatrixResponse {
  role: { id: string; name: string; key: string; used: number; userCount: number; dataScope: DataScope | null; isSystem: boolean };
  modules: ModuleRow[];
}

const STANDARD_ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export'];
const ACTION_LABEL: Record<string, string> = { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', approve: 'Approve', export: 'Export' };
function labelFor(action: string): string {
  if (ACTION_LABEL[action]) return ACTION_LABEL[action];
  if (action.startsWith('tab:')) return `Tab · ${action.slice(4).replace(/_/g, ' ')}`;
  return action.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}
function keyFromName(name: string): string {
  let k = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!k) k = 'role';
  if (!/^[a-z]/.test(k)) k = `r_${k}`;
  return k;
}

export default function RolesMasterPage() {
  const { user } = useAuthStore();
  const { selectedTenantId } = useCompanyContextStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');

  // BUG_545 — Super Admin carries the selected tenant on every call
  const withTenant = useCallback((url: string) => {
    if (!isSuperAdmin || !selectedTenantId) return url;
    return `${url}${url.includes('?') ? '&' : '?'}tenantId=${encodeURIComponent(selectedTenantId)}`;
  }, [isSuperAdmin, selectedTenantId]);

  const [tab, setTab] = useState<'Roles' | 'Permissions'>('Roles');
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');

  // create / edit drawer
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<RoleRow | null>(null);
  const [form, setForm] = useState({ name: '', key: '', keyTouched: false, description: '', level: '3', dataScope: 'own' as DataScope, status: 'active' });
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  // delete confirm
  const [deleteRole, setDeleteRole] = useState<RoleRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  // permission matrix
  const [matrixRole, setMatrixRole] = useState<RoleRow | null>(null);
  const [matrix, setMatrix] = useState<MatrixResponse | null>(null);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [scopeDraft, setScopeDraft] = useState<DataScope>('own');
  const [matrixQ, setMatrixQ] = useState('');
  const [matrixSaving, setMatrixSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ roles: RoleRow[] }>(withTenant('/api/rbac/roles'));
      const list = (res.roles || []).map((r) => ({
        ...r,
        used: typeof r.used === 'number' ? r.used : (typeof r.userCount === 'number' ? r.userCount : 0),
      }));
      setRoles(list);
      setMatrixRole((cur) => (cur && list.some((r) => r.id === cur.id) ? (list.find((r) => r.id === cur.id) || cur) : (cur || list[0] || null)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load roles');
    } finally {
      setLoading(false);
    }
  }, [withTenant]);

  useEffect(() => { load(); }, [load]);

  const openMatrix = useCallback(async (role: RoleRow) => {
    setMatrixRole(role);
    setMatrix(null);
    setMatrixLoading(true);
    try {
      const res = await apiFetch<MatrixResponse>(withTenant(`/api/rbac/roles/${encodeURIComponent(role.id)}/permissions`));
      setMatrix(res);
      const d: Record<string, boolean> = {};
      for (const m of res.modules || []) for (const p of m.permissions || []) d[p.id] = !!p.granted;
      setDraft(d);
      setScopeDraft(res.role?.dataScope || 'own');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load permissions');
    } finally {
      setMatrixLoading(false);
    }
  }, [withTenant]);

  useEffect(() => {
    if (tab === 'Permissions' && !matrix && matrixRole && !matrixLoading) openMatrix(matrixRole);
  }, [tab, matrixRole, matrix, matrixLoading, openMatrix]);

  const openAdd = () => {
    setEditing(null);
    setForm({ name: '', key: '', keyTouched: false, description: '', level: '3', dataScope: 'own', status: 'active' });
    setTouched(false);
    setOpen(true);
  };
  const openEdit = (r: RoleRow) => {
    setEditing(r);
    setForm({ name: r.name, key: r.key, keyTouched: true, description: r.description || '', level: String(r.level ?? 3), dataScope: r.dataScope || 'own', status: r.status || 'active' });
    setTouched(false);
    setOpen(true);
  };
  const setF = (patch: Partial<typeof form>) => setForm((o) => ({ ...o, ...patch }));

  const submit = async () => {
    setTouched(true);
    if (!form.name.trim()) return;
    if (editing && !/^[a-z][a-z0-9_]*$/.test(form.key)) { toast.error('Key must start with a lowercase letter and contain only lowercase letters, numbers and underscores'); return; }
    setSaving(true);
    try {
      if (editing) {
        await apiFetch(withTenant(`/api/rbac/roles/${encodeURIComponent(editing.id)}`), {
          method: 'PUT',
          body: JSON.stringify({ name: form.name.trim(), description: form.description || null, level: Number(form.level) || 3, status: form.status, dataScope: form.dataScope }),
        });
        toast.success('Role updated');
      } else {
        const key = form.keyTouched && form.key ? form.key : keyFromName(form.name);
        const res = await apiFetch<{ role?: RoleRow }>(withTenant('/api/rbac/roles'), {
          method: 'POST',
          body: JSON.stringify({ name: form.name.trim(), key, description: form.description || null, level: Number(form.level) || 3, dataScope: form.dataScope }),
        });
        toast.success(`Role created · ${res.role?.key || key}`);
      }
      setOpen(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteRole) return;
    setDeleting(true);
    try {
      await apiFetch(withTenant(`/api/rbac/roles/${encodeURIComponent(deleteRole.id)}`), { method: 'DELETE' });
      toast.success('Role deleted');
      if (matrixRole?.id === deleteRole.id) { setMatrixRole(null); setMatrix(null); }
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
      setDeleteRole(null);
    }
  };

  const togglePerm = (id: string) => setDraft((d) => ({ ...d, [id]: !d[id] }));

  const saveMatrix = async () => {
    if (!matrixRole || !matrix) return;
    setMatrixSaving(true);
    try {
      const permissions: Array<{ permissionId: string; granted: boolean }> = [];
      for (const m of matrix.modules) for (const p of m.permissions) permissions.push({ permissionId: p.id, granted: !!draft[p.id] });
      await apiFetch(withTenant(`/api/rbac/roles/${encodeURIComponent(matrixRole.id)}/permissions`), {
        method: 'PUT',
        body: JSON.stringify({ permissions, dataScope: scopeDraft }),
      });
      toast.success(`Permission matrix saved for ${matrix.role.name}`);
      await openMatrix({ ...matrixRole, dataScope: scopeDraft });
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setMatrixSaving(false);
    }
  };

  const ql = q.toLowerCase();
  const fRoles = roles.filter((r) => [r.name, r.key, r.description, r.dataScope || ''].filter(Boolean).join(' ').toLowerCase().includes(ql));
  const mql = matrixQ.toLowerCase();
  const fModules = (matrix?.modules || []).filter((m) => [m.name, m.category, m.key].join(' ').toLowerCase().includes(mql));
  const grantedTotal = useMemo(() => Object.values(draft).filter(Boolean).length, [draft]);
  const scopeLabel = (s: DataScope | null) => (s ? (SCOPES.find(([k]) => k === s) || [null, 'Not set'])[1] : 'Not set');

  const missing = touched && !form.name.trim();

  return (
    <div>
      <CoPageH title="Roles" sub="Role master · permission matrix, data scope and usage for the tenant">
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Create Role</button>}
      </CoPageH>

      <div className="co-toolbar">
        <CoSeg value={tab} onChange={(v) => setTab(v as 'Roles' | 'Permissions')} options={['Roles', 'Permissions']} />
        <div className="grow" />
        <CoSearchIn value={tab === 'Roles' ? q : matrixQ} onChange={tab === 'Roles' ? setQ : setMatrixQ} placeholder={tab === 'Roles' ? 'Search roles' : 'Search modules'} />
      </div>

      {tab === 'Roles' ? (
        <div className="card">
          <div className="co-card-h"><div><h4>Roles</h4><p>{fRoles.length} of {roles.length} shown · Used counts users holding the role (assignments + Add Employee role)</p></div></div>
          <table className="co-tbl flat">
            <thead><tr><th>Role</th><th>Data scope</th><th>Level</th><th>Used</th><th>Permissions</th><th>Status</th><th /></tr></thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="co-empty">Loading…</td></tr>
              ) : fRoles.length === 0 ? (
                <tr><td colSpan={7} className="co-empty">No roles yet — create the first role.</td></tr>
              ) : fRoles.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="co-who" style={{ cursor: 'pointer' }} onClick={() => { setTab('Permissions'); openMatrix(r); }} title="Open permission matrix">
                      <CoMic icon="shield" color="#0f766e" bg="#ccfbf1" />
                      <div>
                        <b>{r.name}</b>
                        {r.isSystem && <span style={{ marginLeft: 6, fontSize: 10.5, color: 'var(--mute)' }}>system</span>}
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 2 }}>
                          <span className="co-idb">{r.key}</span>
                          {r.description && <span style={{ fontSize: 12, color: 'var(--ink-2)' }}>{r.description}</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td style={{ color: 'var(--ink-2)', fontSize: 12.5 }}>{scopeLabel(r.dataScope)}</td>
                  <td><span className="co-idb">L{r.level}</span></td>
                  <td><b>{r.used}</b></td>
                  <td style={{ color: 'var(--ink-2)' }}>{r.permissionCount}</td>
                  <td><CoStatus s={r.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                  <td>
                    <div className="co-acts">
                      <button title="Permission matrix" onClick={() => { setTab('Permissions'); openMatrix(r); }}><CoIcon name="shield" className="w-3.5 h-3.5" /></button>
                      {isAdmin && !r.isSystem && <button title="Edit" onClick={() => openEdit(r)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                      {isAdmin && !r.isSystem && <button title="Delete" onClick={() => setDeleteRole(r)}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card">
          <div className="co-card-h">
            <div><h4>Permission matrix</h4><p>Module rows × actions · what each role can view or do</p></div>
            {matrixRole && <button className="btn btn-primary" disabled={matrixSaving || matrixLoading || !matrix} onClick={saveMatrix}><CoIcon name="check" className="w-4 h-4" />{matrixSaving ? 'Saving…' : 'Save matrix'}</button>}
          </div>
          <div className="co-toolbar">
            <span style={{ fontSize: 12, color: 'var(--mute)' }}>Role</span>
            <select className="inp" style={{ maxWidth: 280 }} value={matrixRole?.id || ''} onChange={(e) => { const r = roles.find((x) => x.id === e.target.value); if (r) openMatrix(r); }}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}{r.isSystem ? ' (system)' : ''}</option>)}
            </select>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--mute)' }}>Data scope
              <select className="inp" style={{ maxWidth: 180 }} value={scopeDraft} onChange={(e) => setScopeDraft(e.target.value as DataScope)}>
                {SCOPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            <div className="grow" />
            {matrix && <span style={{ fontSize: 12, color: 'var(--mute)' }}>{grantedTotal} of {Object.keys(draft).length} granted · Used <b>{matrix.role.used}</b></span>}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="co-tbl flat">
              <thead>
                <tr>
                  <th>Module</th>
                  {STANDARD_ACTIONS.map((a) => <th key={a} style={{ textAlign: 'center' }}>{ACTION_LABEL[a]}</th>)}
                  <th>Other actions</th>
                </tr>
              </thead>
              <tbody>
                {matrixLoading || !matrix ? (
                  <tr><td colSpan={8} className="co-empty">Loading…</td></tr>
                ) : fModules.length === 0 ? (
                  <tr><td colSpan={8} className="co-empty">No modules match.</td></tr>
                ) : fModules.map((m) => {
                  const others = m.permissions.filter((p) => !STANDARD_ACTIONS.includes(p.action));
                  return (
                    <tr key={m.id}>
                      <td><b>{m.name}</b><div style={{ fontSize: 11, color: 'var(--mute)' }}>{m.category}</div></td>
                      {STANDARD_ACTIONS.map((a) => {
                        const p = m.permissions.find((x) => x.action === a);
                        return (
                          <td key={a} style={{ textAlign: 'center' }}>
                            {p ? (
                              <input type="checkbox" checked={!!draft[p.id]} onChange={() => togglePerm(p.id)} disabled={!isAdmin} aria-label={`${m.name} ${a}`} />
                            ) : <span style={{ color: 'var(--mute)' }}>—</span>}
                          </td>
                        );
                      })}
                      <td>
                        {others.length === 0 ? <span style={{ color: 'var(--mute)' }}>—</span> : others.map((p) => (
                          <label key={p.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 10, fontSize: 12, whiteSpace: 'nowrap' }}>
                            <input type="checkbox" checked={!!draft[p.id]} onChange={() => togglePerm(p.id)} disabled={!isAdmin} />
                            {labelFor(p.action)}
                          </label>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!isAdmin && <div className="co-card-b" style={{ fontSize: 12, color: 'var(--mute)' }}>Read-only: your role cannot change permission matrices.</div>}
        </div>
      )}

      {/* create / edit drawer */}
      <CoDrawer
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? 'Edit Role' : 'Create Role'}
        sub="Fields marked * are mandatory · the role appears in Add Employee immediately"
        icon="shield"
        color="#0f766e"
        width={440}
        footer={
          <>
            <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={submit} disabled={saving}><CoIcon name="check" className="w-3.5 h-3.5" />{saving ? 'Saving…' : 'Save Role'}</button>
          </>
        }
      >
        <div className="co-fgrid" style={{ gridTemplateColumns: '1fr' }}>
          <CoField label="Role Name" req hint={missing ? 'This field is mandatory' : 'e.g. HR Executive'} err={missing}>
            <input className={`inp${missing ? ' err' : ''}`} maxLength={60} value={form.name}
              onChange={(e) => { const name = e.target.value; setF({ name, ...(editing ? {} : { key: form.keyTouched ? form.key : keyFromName(name) }) }); }} />
          </CoField>
          {!editing && (
            <CoField label="Role Key" hint="Used on the user account and in the API — auto-derived from the name">
              <input className="inp mono" value={form.key} maxLength={40} onChange={(e) => setF({ key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'), keyTouched: true })} />
            </CoField>
          )}
          <CoField label="Description">
            <textarea className="inp" rows={3} maxLength={240} value={form.description} onChange={(e) => setF({ description: e.target.value })} />
          </CoField>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <CoField label="Level" hint="Lower = higher privilege">
              <select className="inp" value={form.level} onChange={(e) => setF({ level: e.target.value })}>
                {['1', '2', '3', '4', '5'].map((l) => <option key={l} value={l}>Level {l}</option>)}
              </select>
            </CoField>
            {editing && (
              <CoField label="Status">
                <select className="inp" value={form.status} onChange={(e) => setF({ status: e.target.value })}>
                  <option value="active">Active</option><option value="inactive">Inactive</option>
                </select>
              </CoField>
            )}
          </div>
          <CoField label="Data scope" hint="Which records the role can see">
            <select className="inp" value={form.dataScope} onChange={(e) => setF({ dataScope: e.target.value as DataScope })}>
              {SCOPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </CoField>
        </div>
      </CoDrawer>

      {/* delete confirm */}
      <CoModal
        open={!!deleteRole}
        onClose={() => setDeleteRole(null)}
        title="Delete role?"
        sub={deleteRole ? `${deleteRole.name} (${deleteRole.key})` : ''}
        width={430}
        footer={
          <>
            <button className="btn" onClick={() => setDeleteRole(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={handleDelete} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete'}</button>
          </>
        }
      >
        <div style={{ fontSize: 13, color: 'var(--ink-2)', display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ color: '#dc2626', display: 'inline-flex' }}><CoIcon name="alert" className="w-4 h-4" /></span>
          {deleteRole && deleteRole.used > 0
            ? `This role is assigned to ${deleteRole.used} user(s) and cannot be deleted — remove the assignments first.`
            : 'The permission matrix saved for this role is removed as well.'}
        </div>
      </CoModal>
    </div>
  );
}
