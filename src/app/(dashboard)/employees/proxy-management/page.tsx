'use client';

/* Proxy Management (BUG_524, HRMS_BUG_267-278) — approval proxy delegations.
 * The panel lives in ./ProxyManagementPanel so the Leave > Approval Workflows
 * page can embed it as its "Proxy Management" tab (HRMS_BUG_277).
 */
import { Card, Icon } from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import ProxyManagementPanel from './ProxyManagementPanel';
import '../emp-styles.css';

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

export default function EmployeeProxyManagementPage() {
  const { user } = useAuthStore();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');

  if (!isAdmin) {
    return (
      <div className="content-in">
        <Card>
          <div style={{ padding: 60, textAlign: 'center' }}>
            <Icon name="lock" size={28} style={{ color: '#dc2626', marginBottom: 8 }} />
            <h2 style={{ fontSize: 18, marginBottom: 4 }}>Proxy Management is available to HR / Admin roles only</h2>
            <p className="muted xs">Proxy delegations route an approver&apos;s pending approvals to a colleague while they are away.</p>
          </div>
        </Card>
      </div>
    );
  }

  return <ProxyManagementPanel />;
}
