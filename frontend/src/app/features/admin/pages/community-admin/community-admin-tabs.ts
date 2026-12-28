import type {DashboardTab} from '@ui/components/composites/dashboard-shell/dashboard-shell.component';

export const COMMUNITY_ADMIN_TABS: DashboardTab[] = [
  {id: 'pending', label: 'Pending Apps', path: '/community-admin/pending'},
  {id: 'history', label: 'App History', path: '/community-admin/history'},
  {id: 'members', label: 'Members', path: '/community-admin/members'},
  {id: 'events', label: 'Events', path: '/community-admin/events'},
  {
    id: 'magic-links',
    label: 'Magic Links',
    path: '/community-admin/magic-links',
  },
  {id: 'audit-log', label: 'Audit Log', path: '/community-admin/audit-log'},
  {
    id: 'shared-vetting',
    label: 'Shared Vetting',
    path: '/community-admin/shared-vetting',
  },
  {id: 'settings', label: 'Settings', path: '/community-admin/settings'},
];
