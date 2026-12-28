export type AdminPermissionKey =
  | 'dashboard'
  | 'users'
  | 'payments'
  | 'withdrawals'
  | 'wallets'
  | 'qr_upi'
  | 'bookings'
  | 'winners'
  | 'notifications'
  | 'campaigns'
  | 'referrals'
  | 'support'
  | 'reports'
  | 'market_control'
  | 'apk_management'
  | 'settings'
  | 'sql_management';

export type AdminPermissions = Record<AdminPermissionKey, boolean>;

export type AdminRole = 'super_admin' | 'sub_admin' | 'admin';

export const MAX_SUB_ADMINS = 10;
export const PROTECTED_SUPER_ADMIN_ID = 'a2163b72-9f0a-4352-9472-b574858e500e';
export const VERIFIED_MERCHANT_UPI_ID = 'Q164166564@ybl';

export const ADMIN_PERMISSION_META: {
  key: AdminPermissionKey;
  label: string;
  description: string;
}[] = [
  { key: 'dashboard', label: 'Dashboard', description: 'View live KPIs, financial health, recent activity, and presence' },
  { key: 'users', label: 'User Management', description: 'Inspect APK users, search IDs, add admin notes, activate/deactivate/suspend' },
  { key: 'payments', label: 'Deposits', description: 'Verify UTR screenshots and atomically approve/reject deposit requests' },
  { key: 'withdrawals', label: 'Withdrawals / Payouts', description: 'Review payout requests, record UTRs, complete or refund withdrawals' },
  { key: 'wallets', label: 'Wallets & Ledger', description: 'Inspect wallet transaction ledger and perform audited adjustments' },
  { key: 'qr_upi', label: 'QR & UPI Gateway', description: 'Manage QR code uploads, merchant UPI ID, limits, and instructions' },
  { key: 'bookings', label: 'Bookings (180 Seats)', description: 'Manage 180-seat grid, view seat history, confirm or release seats' },
  { key: 'winners', label: 'Winners', description: 'Create, edit, publish/unpublish winners & broadcast announcements' },
  { key: 'notifications', label: 'Push Notifications', description: 'Compose targeted APK push broadcasts & inspect delivery results' },
  { key: 'campaigns', label: 'Campaigns', description: 'Create, edit, activate/deactivate promotional banners & offers' },
  { key: 'referrals', label: 'Referrals', description: 'Monitor referral invitations, rewards ledger & payout statuses' },
  { key: 'support', label: 'Help Desk / Support', description: 'Assign tickets, reply to APK inquiries, and resolve issues' },
  { key: 'reports', label: 'Reports & Export', description: 'Generate filtered financial/operational reports and export CSVs' },
  { key: 'market_control', label: 'Live Market Control', description: 'Configure and control simulated live market sessions, speed, and direction' },
  { key: 'apk_management', label: 'APK Upload & Releases', description: 'Super Admin Only (enforced by database & Storage RLS)' },
  { key: 'settings', label: 'App Settings', description: 'Configure global draw price, event status, limits & maintenance mode' },
  { key: 'sql_management', label: 'SQL & Schema Inspector', description: 'Inspect live Supabase schema and review SQL migration proposals' },
];

export const FULL_ADMIN_PERMISSIONS: AdminPermissions = {
  dashboard: true,
  users: true,
  payments: true,
  withdrawals: true,
  wallets: true,
  qr_upi: true,
  bookings: true,
  winners: true,
  notifications: true,
  campaigns: true,
  referrals: true,
  support: true,
  reports: true,
  market_control: true,
  apk_management: true,
  settings: true,
  sql_management: true,
};

export const DEFAULT_SUBADMIN_PERMISSIONS: AdminPermissions = {
  dashboard: false,
  users: false,
  payments: false,
  withdrawals: false,
  wallets: false,
  qr_upi: false,
  bookings: false,
  winners: false,
  notifications: false,
  campaigns: false,
  referrals: false,
  support: false,
  reports: false,
  market_control: false,
  apk_management: false,
  settings: false,
  sql_management: false,
};

export interface AdminAccount {
  id: string;
  user_id?: string | null;
  email: string;
  full_name: string;
  role: AdminRole;
  is_active: boolean;
  permissions: AdminPermissions;
  created_by?: string | null;
  created_at: string;
  updated_at?: string;
  last_login_at?: string | null;
}

export interface AdminActivityLog {
  id: string;
  admin_email: string;
  admin_name?: string | null;
  admin_role: AdminRole;
  action: string;
  module: string;
  target_id?: string | null;
  details: string;
  before_data?: Record<string, unknown> | null;
  after_data?: Record<string, unknown> | null;
  result?: 'success' | 'error';
  error_message?: string | null;
  client_info?: string | null;
  created_at: string;
}

export type AuthenticatorAssuranceLevel = 'aal1' | 'aal2';

export interface MfaFactorSummary {
  id: string;
  friendlyName: string;
  factorType: string;
  status: 'verified' | 'unverified';
  createdAt: string;
  updatedAt: string;
}

export interface MfaRecoveryCodesStatus {
  supported: boolean;
  configured: boolean;
  total: number;
  remaining: number;
  disabledReason?: string;
}

export interface MfaAssuranceStatus {
  currentLevel: AuthenticatorAssuranceLevel | null;
  nextLevel: AuthenticatorAssuranceLevel | null;
  verifiedTotpFactors: MfaFactorSummary[];
  unverifiedTotpFactors: MfaFactorSummary[];
  allFactors: MfaFactorSummary[];
  recoveryCodes: MfaRecoveryCodesStatus;
  lastMfaVerifiedAt?: number | null;
  lastPasswordVerifiedAt?: number | null;
}

export interface AdminMfaOverview {
  userId: string;
  hasVerifiedTotp: boolean;
  verifiedTotpCount: number;
  unverifiedCount: number;
  factors: MfaFactorSummary[];
}

export interface AuthenticatedAdminContext {
  email: string;
  userId: string;
  fullName: string;
  role: AdminRole;
  permissions: AdminPermissions;
  isActive: boolean;
  roleSource: string;
  sessionExpiresAt: number;
  aal: AuthenticatorAssuranceLevel;
  mfaVerifiedAt?: number;
}

export type UserActivityState = 'online' | 'active' | 'inactive' | 'deactivated' | 'suspended';

export interface UserProfile {
  id: string;
  customer_id?: string;
  email?: string;
  phone?: string;
  full_name?: string;
  wallet_balance: number;
  total_earning?: number;
  bonus_balance?: number;
  is_blocked: boolean;
  is_deactivated?: boolean;
  account_status?: UserActivityState;
  admin_notes?: string;
  referral_code?: string;
  referred_by?: string;
  referred_by_user_id?: string | null;
  is_root_user?: boolean;
  is_legacy_user?: boolean;
  referral_status?: 'active' | 'disabled';
  auth_user_id?: string | null;
  role?: string;
  bio?: string | null;
  address?: string | null;
  nominee_name?: string | null;
  nominee_address?: string | null;
  nominee_relation?: string | null;
  profile_photo_base64?: string | null;
  cover_photo_base64?: string | null;
  created_at: string;
  last_login_at?: string;
  last_active_at?: string;
  heartbeat_source?: string;
  is_online?: boolean;
  wallet_balance_available?: boolean;
  bonus_balance_available?: boolean;
  referral_code_available?: boolean;
  auth_user_id_available?: boolean;
  presence_available?: boolean;
  is_blocked_available?: boolean;
  is_deactivated_available?: boolean;
  is_active_available?: boolean;
  admin_notes_available?: boolean;
}

export interface ReferralTreeNode {
  user: UserProfile;
  depth: number;
  sponsor: UserProfile | null;
  directCount: number;
  indirectCount: number;
  children: ReferralTreeNode[];
}

export interface ReferralHierarchyMetrics {
  totalUsers: number;
  rootUsers: number;
  legacyUsers: number;
  referredUsers: number;
  directReferrals: number;
  indirectReferrals: number;
  activeUsers: number;
  inactiveUsers: number;
}

export interface SeatBooking {
  id: string;
  seat_number: number; // 1 to 180
  user_id: string;
  customer_id?: string;
  user_name?: string;
  user_phone?: string;
  amount: number;
  status: 'confirmed' | 'pending' | 'cancelled' | 'expired' | 'rejected';
  booking_date: string;
  utr_reference?: string;
  sender_upi_id?: string;
  qr_payload?: string;
  proof_image_base64?: string;
  png_uploaded_at?: string;
  payment_submitted_at?: string;
  expires_at?: string;
  confirmed_count_for_seat?: number;
  payment_method?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface Winner {
  id: string;
  draw_month: string; // e.g. "November 2026"
  seat_number: number;
  booking_id?: string | null;
  user_id: string;
  user_name: string;
  user_phone?: string;
  prize_title: string;
  prize_amount: number;
  winner_date?: string;
  is_published: boolean;
  published_at?: string;
  broadcast_status?: 'not_sent' | 'queued' | 'sent' | 'failed';
  broadcast_error?: string | null;
  broadcast_at?: string | null;
  created_at: string;
}

export type PaymentStatus = 'pending' | 'approved' | 'processing' | 'completed' | 'rejected';

export interface PaymentTransaction {
  id: string;
  user_id: string;
  customer_id?: string;
  seat_number?: number;
  user_name?: string;
  user_phone?: string;
  type: 'deposit' | 'withdrawal' | 'booking' | 'bonus' | 'refund';
  amount: number;
  utr_id?: string;
  upi_id?: string;
  bank_account?: string;
  ifsc_code?: string;
  account_holder?: string;
  payout_destination_masked?: string;
  payout_reference?: string;
  payment_method?: string;
  screenshot_url?: string;
  source_table?: string;
  status: PaymentStatus;
  admin_notes?: string;
  rejection_reason?: string;
  verified_by?: string;
  verified_at?: string;
  processed_at?: string;
  duplicate_utr_count?: number;
  seat_confirmed_count?: number;
  created_at: string;
  updated_at?: string;
}

export interface WalletLedgerEntry {
  id: string;
  user_id: string;
  user_name?: string;
  user_phone?: string;
  type: 'credit' | 'debit' | 'deposit' | 'withdrawal' | 'booking' | 'refund' | 'bonus' | 'referral';
  amount: number;
  balance_before?: number | null;
  balance_after?: number | null;
  description: string;
  reference_id?: string | null;
  admin_email?: string | null;
  created_at: string;
}

export interface PaymentQrSettings {
  id: string;
  upi_id: string;
  payee_name: string;
  qr_image_url: string;
  payment_instructions?: string;
  supported_methods?: string[];
  min_deposit?: number;
  max_deposit?: number;
  preset_amounts?: number[];
  is_active: boolean;
  updated_by?: string;
  updated_at: string;
}

export interface Campaign {
  id: string;
  title: string;
  description: string;
  banner_url?: string;
  discount_percentage?: number;
  target_audience?: 'all' | 'active' | 'inactive' | 'booked_users';
  start_date: string;
  end_date: string;
  is_active: boolean;
  created_at: string;
  updated_at?: string;
}

export interface ReferralRecord {
  id: string;
  referrer_id: string;
  referrer_name?: string;
  referrer_phone?: string;
  referred_user_id: string;
  referred_user_name?: string;
  referred_user_phone?: string;
  reward_amount: number;
  status: 'pending' | 'paid' | 'cancelled';
  created_at: string;
  paid_at?: string;
}

export interface ReferralCommissionSettings {
  id: number;
  is_enabled: boolean;
  commission_amount: number;
  updated_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ReferralCommissionSummary {
  is_enabled: boolean;
  commission_amount: number;
  updated_by?: string | null;
  updated_at?: string | null;
  total_commission_paid: number;
  total_successful_rewards: number;
  pending_referred_users: number;
  pending_deposit_reviews: number;
  total_pending_rewards: number;
}

export interface ReferralCommissionRecord {
  id: string;
  referrer_user_id: string;
  referrer_name: string;
  referrer_referral_id: string;
  referred_user_id: string;
  referred_user_name: string;
  referred_user_code: string;
  deposit_id: string;
  first_approved_deposit_amount: number;
  commission_amount: number;
  deposit_verification_status: 'pending' | 'approved' | 'rejected';
  commission_status: 'credited' | 'reversed' | 'pending';
  approved_by?: string | null;
  created_at: string;
}

export interface UserReferralDashboardHistoryItem {
  referred_user_name: string;
  referred_user_referral_id: string;
  joined_at: string;
  first_deposit_status: 'approved' | 'pending_review' | 'awaiting_deposit';
  commission_amount: number;
  commission_status: 'credited' | 'pending' | 'disabled' | 'reversed' | 'not_eligible';
  commission_date?: string | null;
}

export interface UserReferralDashboardData {
  user_id: string;
  full_name: string;
  my_referral_id: string;
  referral_status: 'active' | 'disabled';
  commission_enabled: boolean;
  active_commission_amount: number;
  total_referred_users: number;
  pending_referred_users: number;
  pending_referral_rewards: number;
  successful_referral_rewards: number;
  total_earned_commission: number;
  history: UserReferralDashboardHistoryItem[];
}

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  notification_type?: 'general' | 'winner' | 'payment' | 'update' | 'promo' | 'alert';
  target_audience: 'all' | 'active_users' | 'inactive_users' | 'booked_users' | 'winners' | 'selected';
  target_user_ids?: string[];
  scheduled_at?: string | null;
  delivery_status?: 'queued' | 'sent' | 'partial' | 'failed';
  failed_count?: number;
  failed_reason?: string | null;
  sent_by: string;
  sent_at: string;
  delivery_count?: number;
}

export interface SupportTicketReply {
  sender_role: 'admin' | 'user';
  sender_email?: string;
  message: string;
  status?: string;
  created_at: string;
}

export interface SupportTicket {
  id: string;
  user_id: string;
  user_name?: string;
  user_phone?: string;
  subject: string;
  message: string;
  attachment_url?: string;
  priority: 'low' | 'medium' | 'high';
  status: 'open' | 'in_progress' | 'resolved';
  admin_reply?: string;
  reply_history?: SupportTicketReply[];
  assigned_admin?: string;
  replied_at?: string;
  created_at: string;
  updated_at?: string;
}

export interface AppSettings {
  id: string;
  seat_price: number; // e.g. 500
  total_seats: number; // 180
  event_status: 'open' | 'closed' | 'completed';
  draw_date?: string;
  min_deposit: number;
  max_deposit?: number;
  min_withdrawal: number;
  referral_bonus: number;
  support_whatsapp: string;
  support_phone: string;
  is_maintenance_mode: boolean;
}

export type QueryStatus = 'loading' | 'success' | 'empty' | 'error' | 'unconfigured';

export interface FeatureQueryResult<T> {
  data: T;
  status: QueryStatus;
  error: string | null;
  tableProbed: string;
  endpointProbed?: string;
  rowCount: number;
  detectedColumns: string[];
  httpStatus?: number;
  queryDurationMs?: number;
  diagnosticNote?: string;
}

export interface OpenApiTableSchema {
  name: string;
  columns: string[];
  requiredColumns: string[];
  rowCount?: number;
  accessible?: boolean;
  error?: string;
}

export interface SchemaRequirementCheck {
  table: string;
  purpose: string;
  status: 'exists' | 'partial' | 'missing' | 'rls_denied';
  existingColumns: string[];
  missingColumns: string[];
  rowCount: number;
  error?: string;
}

export interface FullSchemaInspectionReport {
  inspectedAt: string;
  projectUrl: string;
  projectRef: string;
  isConnected: boolean;
  openApiTableCount: number;
  requirements: SchemaRequirementCheck[];
  existingBuckets: string[];
  missingBuckets: string[];
  rpcChecks: {
    name: string;
    exists: boolean;
    note: string;
  }[];
  preservedMerchantUpi: string;
}

export type MarketDirection = 'UP' | 'DOWN' | 'SIDEWAYS' | 'AUTO';
export type MarketTrend = 'UP' | 'DOWN' | 'SIDEWAYS';
export type MarketSessionStatus =
  | 'draft'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'stopped'
  | 'completed';

export interface MarketSettings {
  id: string;
  is_enabled: boolean;
  starting_price: number;
  target_profit_offset: number;
  target_loss_offset: number;
  max_upward_movement: number;
  max_downward_movement: number;
  duration_seconds: number;
  movement_speed_ms: number;
  volatility: number;
  direction: MarketDirection;
  is_simulated: true;
  disclaimer_text: string;
  updated_at: string;
}

export interface MarketSession {
  id: string;
  session_code: string;
  title: string;
  status: MarketSessionStatus;
  is_enabled: boolean;
  is_simulated: true;
  starting_price: number;
  current_price: number;
  high_price: number;
  low_price: number;
  profit_loss_amount: number;
  profit_loss_percent: number;
  target_profit_offset: number;
  target_loss_offset: number;
  max_upward_movement: number;
  max_downward_movement: number;
  min_allowed_price: number;
  max_allowed_price: number;
  target_profit_price: number;
  target_loss_price: number;
  duration_seconds: number;
  elapsed_active_seconds: number;
  remaining_seconds: number;
  movement_speed_ms: number;
  volatility: number;
  direction: MarketDirection;
  actual_trend: MarketTrend;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  started_at: string | null;
  paused_at: string | null;
  ended_at: string | null;
  last_tick_at: string | null;
  sequence_number: number;
  disclaimer: string;
  created_at: string;
  updated_at: string;
}

export interface MarketPricePoint {
  session_id: string;
  sequence_number: number;
  price: number;
  delta: number;
  pct_change: number;
  direction: MarketDirection;
  actual_trend: MarketTrend;
  recorded_at: string;
  is_simulated: true;
}

export interface MarketEvent {
  id: number;
  session_id: string | null;
  event_type: string;
  actor_id: string;
  actor_email: string;
  actor_role: string;
  summary: string;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  created_at: string;
}

export interface LiveMarketSnapshot {
  is_simulated: true;
  disclaimer: string;
  market_enabled: boolean;
  settings_enabled: boolean;
  total_sessions: number;
  server_time: string;
  default_settings: Omit<MarketSettings, 'id' | 'is_simulated' | 'disclaimer_text'> | null;
  session: MarketSession | null;
}
