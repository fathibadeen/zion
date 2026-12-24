import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { ToastProvider } from './contexts/ToastContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { AuthProvider } from './contexts/AuthContext';
import { OrgProvider } from './contexts/OrgContext';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import AppShell from './components/layout/AppShell';
const Landing = lazy(() => import('./pages/Landing'));
import Login from './pages/Login';
import Signup from './pages/Signup';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Agents = lazy(() => import('./pages/Agents'));
const AgentBuilderPage = lazy(() => import('./pages/AgentBuilderPage'));
const AgentTestPage = lazy(() => import('./pages/AgentTestPage'));
const Calls = lazy(() => import('./pages/Calls'));
const Knowledge = lazy(() => import('./pages/Knowledge'));
const Usage = lazy(() => import('./pages/Usage'));
const Settings = lazy(() => import('./pages/Settings'));
import NotFound from './pages/NotFound';
const Numbers = lazy(() => import('./pages/Numbers'));
const WhatsAppChannels = lazy(() => import('./pages/WhatsAppChannels'));
const WhatsAppInbox = lazy(() => import('./pages/WhatsAppInbox'));
const Widget = lazy(() => import('./pages/Widget'));
const Extensions = lazy(() => import('./pages/Extensions'));
const Templates = lazy(() => import('./pages/Templates'));
const ClinicWorkspace = lazy(() => import('./pages/clinic/ClinicWorkspace'));
const ClinicWizard = lazy(() => import('./pages/clinic/ClinicWizard'));
const LogisticsWorkspace = lazy(() => import('./pages/logistics/LogisticsWorkspace'));
const WorkspaceDispatcher = lazy(() => import('./pages/WorkspaceDispatcher'));
const Billing = lazy(() => import('./pages/Billing'));
const OpsConsole = lazy(() => import('./pages/OpsConsole'));
const Workflows = lazy(() => import('./pages/Workflows'));
const Reports = lazy(() => import('./pages/Reports'));
const Invite = lazy(() => import('./pages/Invite'));
const IntegrationsHub = lazy(() => import('./pages/IntegrationsHub'));
const ExtensionWorkspace = lazy(() => import('./pages/ExtensionWorkspace'));
const DeveloperShell = lazy(() => import('./components/developers/DeveloperShell').then(m => ({ default: m.DeveloperShell })));
const DeveloperOverview = lazy(() => import('./components/developers/DeveloperSections').then((m) => ({ default: m.DeveloperOverview })));
const APIExplorer = lazy(() => import('./components/developers/DeveloperSections').then((m) => ({ default: m.APIExplorer })));
const DeveloperLogs = lazy(() => import('./components/developers/DeveloperSections').then((m) => ({ default: m.DeveloperLogs })));
const DeveloperUsage = lazy(() => import('./components/developers/DeveloperSections').then((m) => ({ default: m.DeveloperUsage })));
const DeveloperWebhooks = lazy(() => import('./components/developers/DeveloperSections').then((m) => ({ default: m.DeveloperWebhooks })));
const DeveloperDocs = lazy(() => import('./components/developers/DeveloperDocs').then((m) => ({ default: m.DeveloperDocs })));
const DeveloperSDKs = lazy(() => import('./components/developers/DeveloperDocs').then((m) => ({ default: m.DeveloperSDKs })));
const DeveloperIntegrations = lazy(() => import('./components/developers/DeveloperDocs').then((m) => ({ default: m.DeveloperIntegrations })));
const DeveloperWidgetSDK = lazy(() => import('./components/developers/DeveloperDocs').then((m) => ({ default: m.DeveloperWidgetSDK })));
const DeveloperKeys = lazy(() => import('./components/developers/DeveloperKeys').then((m) => ({ default: m.DeveloperKeys })));
import { Navigate } from 'react-router-dom';

/* ---- لوحة إدارة المنصة زيون — منفصلة تماماً عن لوحة الشركات ---- */
import AdminShell from './admin/AdminShell';
const AdminLogin = lazy(() => import('./admin/AdminShell').then((m) => ({ default: m.AdminLogin })));
const AdminOverview = lazy(() => import('./admin/pages/Overview'));
const AdminOrganizations = lazy(() => import('./admin/pages/Organizations'));
const AdminUsers = lazy(() => import('./admin/pages/People').then((m) => ({ default: m.AdminUsers })));
const AdminStaff = lazy(() => import('./admin/pages/People').then((m) => ({ default: m.AdminStaff })));
const AdminAgents = lazy(() => import('./admin/pages/People').then((m) => ({ default: m.AdminAgents })));
const AdminLiveCalls = lazy(() => import('./admin/pages/Voice').then((m) => ({ default: m.AdminLiveCalls })));
const AdminCalls = lazy(() => import('./admin/pages/Voice').then((m) => ({ default: m.AdminCalls })));
const AdminPlans = lazy(() => import('./admin/pages/Billing').then((m) => ({ default: m.AdminPlans })));
const AdminInvoices = lazy(() => import('./admin/pages/Billing').then((m) => ({ default: m.AdminInvoices })));
const AdminBillingGateway = lazy(() => import('./admin/pages/BillingGateway'));
const AdminOps = lazy(() => import('./admin/pages/AdminOps'));
const AdminCosts = lazy(() => import('./admin/pages/Costs').then((m) => ({ default: m.AdminCosts })));
const AdminAIProviders = lazy(() => import('./admin/pages/Costs').then((m) => ({ default: m.AdminAIProviders })));
const AdminSip = lazy(() => import('./admin/pages/Infra').then((m) => ({ default: m.AdminSip })));
const AdminIntegrations = lazy(() => import('./admin/pages/Infra').then((m) => ({ default: m.AdminIntegrations })));
const AdminMonitoring = lazy(() => import('./admin/pages/Infra').then((m) => ({ default: m.AdminMonitoring })));
const AdminTickets = lazy(() => import('./admin/pages/AdminOpsPage').then((m) => ({ default: m.AdminTickets })));
const AdminNotifications = lazy(() => import('./admin/pages/AdminOpsPage').then((m) => ({ default: m.AdminNotifications })));
const AdminReports = lazy(() => import('./admin/pages/AdminOpsPage').then((m) => ({ default: m.AdminReports })));
const AdminPlatformSettings = lazy(() => import('./admin/pages/AdminOpsPage').then((m) => ({ default: m.AdminPlatformSettings })));
const AdminAuditLogs = lazy(() => import('./admin/pages/AdminOpsPage').then((m) => ({ default: m.AdminAuditLogs })));

const RouteSpinner = () => (
  <div className="flex min-h-screen items-center justify-center bg-bg">
    <div className="h-8 w-8 animate-spin rounded-full border-2 border-line border-t-primary" />
  </div>
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,          // الكاش 30 ثانية: يمنع طلبات متكررة بين التبويبات
      gcTime: 5 * 60_000,         // إبقاء بيانات 5 دقائق: عودة فورية بين الصفحات
      placeholderData: (prev: unknown) => prev, // بلا وميض عند إعادة الجلب
      refetchOnReconnect: true,   // تحديث عند عودة الشبكة فقط
    },
    mutations: { retry: 0 },      // لا نكرر الإرسال تلقائياً (منع ازدواج عمليات)
  },
});

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo({ top: 0 }); }, [pathname]);
  return null;
}

/* أي خطأ داخل صفحة يعرض شاشة خطأ بدل إفراغ الشاشة، ويُعاد المحاولة تلقائيًا عند تغيير المسار */
function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  return (
    <ErrorBoundary
      label={`route:${location.pathname}`}
      resetKey={`${location.pathname}${location.search}`}
    >
      {children}
    </ErrorBoundary>
  );
}

export default function App({ children }: { children?: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <OrgProvider>
            <BrowserRouter>
              <ScrollToTop />
              <RouteErrorBoundary>
              <Routes>
                {/* لوحة العميل (الشركات) */}
                <Route path="/" element={<Landing />} />
                <Route path="/templates" element={<Templates />} />
                <Route path="/login" element={<Login />} />
                <Route path="/signup" element={<Signup />} />
                <Route path="/invite" element={<Suspense fallback={<RouteSpinner />}><Invite /></Suspense>} />
                {/* Developer Portal — بوابة المطورين المستقلة */}
                <Route path="/developers" element={
                  <Suspense fallback={<RouteSpinner />}>
                    <ProtectedRoute><DeveloperShell /></ProtectedRoute>
                  </Suspense>
                }>
                  <Route index element={<DeveloperOverview />} />
                  <Route path="docs" element={<DeveloperDocs />} />
                  <Route path="keys" element={<DeveloperKeys />} />
                  <Route path="webhooks" element={<DeveloperWebhooks />} />
                  <Route path="explorer" element={<APIExplorer />} />
                  <Route path="logs" element={<DeveloperLogs />} />
                  <Route path="sdks" element={<DeveloperSDKs />} />
                  <Route path="integrations" element={<DeveloperIntegrations />} />
                  <Route path="widget" element={<DeveloperWidgetSDK />} />
                  <Route path="extensions" element={<DeveloperDocs />} />
                  <Route path="voice" element={<DeveloperDocs />} />
                  <Route path="usage" element={<DeveloperUsage />} />
                </Route>
                <Route path="/app/developers" element={<Navigate to="/developers" replace />} />
                <Route path="/app/developers/*" element={<Navigate to="/developers" replace />} />

                <Route path="/app" element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
                  <Route index element={<Dashboard />} />
                  <Route path="agents" element={<Agents />} />
                  <Route path="agents/new" element={<AgentBuilderPage />} />
                  <Route path="agents/edit" element={<AgentBuilderPage />} />
                  <Route path="agents/test" element={<AgentTestPage />} />
                  <Route path="templates" element={<Templates />} />
                  <Route path="clinic" element={<ClinicWorkspace />} />
                  <Route path="clinic/setup" element={<ClinicWizard />} />
                  <Route path="logistics" element={<LogisticsWorkspace />} />
                  <Route path="workspace" element={<WorkspaceDispatcher />} />
                  <Route path="calls" element={<Calls />} />
                  <Route path="knowledge" element={<Knowledge />} />
                  <Route path="usage" element={<Usage />} />
                  <Route path="numbers" element={<Numbers />} />
                  <Route path="whatsapp" element={<WhatsAppChannels />} />
                  <Route path="whatsapp/inbox" element={<WhatsAppInbox />} />
                  <Route path="widget" element={<Widget />} />
                  <Route path="extensions" element={<Extensions />} />
                  <Route path="billing" element={<Billing />} />
                  <Route path="ops" element={<OpsConsole />} />
                  <Route path="workflows" element={<Workflows />} />
                  <Route path="reports" element={<Reports />} />
                  <Route path="integrations" element={<IntegrationsHub tab="overview" />} />
                  <Route path="integrations/connections" element={<IntegrationsHub tab="connections" />} />
                  <Route path="integrations/google-sheets" element={<IntegrationsHub tab="google_sheets" />} />
                  <Route path="integrations/excel-online" element={<IntegrationsHub tab="excel_online" />} />
                  <Route path="integrations/custom-api" element={<IntegrationsHub tab="custom_api" />} />
                  <Route path="integrations/mapping" element={<IntegrationsHub tab="mapping" />} />
                  <Route path="integrations/history" element={<IntegrationsHub tab="history" />} />
                  <Route path="integrations/logs" element={<IntegrationsHub tab="logs" />} />
                  <Route path="extensions/workspace" element={<ExtensionWorkspace />} />
                  <Route path="settings" element={<Settings />} />
                </Route>

                {/* لوحة إدارة المنصة — زيون ZION SUPER ADMIN CONTROL CENTER */}
                <Route path="/admin/login" element={<AdminLogin />} />
                <Route path="/admin" element={<Suspense fallback={<RouteSpinner />}><ProtectedRoute><AdminShell /></ProtectedRoute></Suspense>}>
                  <Route index element={<AdminOverview />} />
                  <Route path="organizations" element={<AdminOrganizations />} />
                  <Route path="users" element={<AdminUsers />} />
                  <Route path="staff" element={<AdminStaff />} />
                  <Route path="agents" element={<AdminAgents />} />
                  <Route path="live" element={<AdminLiveCalls />} />
                  <Route path="calls" element={<AdminCalls />} />
                  <Route path="plans" element={<AdminPlans />} />
                  <Route path="billing" element={<AdminBillingGateway />} />
                  <Route path="ops" element={<AdminOps />} />
                  <Route path="invoices" element={<AdminInvoices />} />
                  <Route path="costs" element={<AdminCosts />} />
                  <Route path="providers" element={<AdminAIProviders />} />
                  <Route path="sip" element={<AdminSip />} />
                  <Route path="integrations" element={<AdminIntegrations />} />
                  <Route path="monitoring" element={<AdminMonitoring />} />
                  <Route path="tickets" element={<AdminTickets />} />
                  <Route path="notifications" element={<AdminNotifications />} />
                  <Route path="reports" element={<AdminReports />} />
                  <Route path="settings" element={<AdminPlatformSettings />} />
                  <Route path="audit" element={<AdminAuditLogs />} />
                </Route>

                <Route path="*" element={<NotFound />} />
              </Routes>
              </RouteErrorBoundary>
              {children}
            </BrowserRouter>
          </OrgProvider>
        </AuthProvider>
      </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
