import { useState, useEffect, useRef } from 'react';
import { paymentsAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { subscribeToTable, unsubscribeFromTable } from '../services/supabase';

export interface UserPaymentInfo {
  userId: number;
  fullname: string;
  username: string;
  month: string;
  ordersCount: number;
  ordersTotal: number;
  paidCount: number;
  paidTotal: number;
  remainingCount: number;
  remainingTotal: number;
  overpaidTotal?: number;
}

export interface PaymentHistory {
  id: number;
  amount: number;
  paid_at: string;
  fullname: string;
  username: string;
  payerName?: string | null;
  payer_name?: string | null;
  transfer_description?: string | null;
  payment_code?: string | null;
  transaction_id?: string | null;
}

export interface PaginationInfo {
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  totalPages: number;
}

export interface AdminPaymentSummary {
  ordersCount: number;
  ordersTotal: number;
  paidCount: number;
  paidTotal: number;
  remainingCount: number;
  remainingTotal: number;
  overpaidTotal: number;
}

export interface AutoPaymentUsage {
  supported: boolean;
  month: string;
  used: number;
  recordedUsed: number;
  providerOffset: number;
  providerUsed: number | null;
  providerSynced: boolean;
  providerSyncStatus?: string;
  providerSyncError?: string | null;
  providerDiagnostics?: {
    hasToken?: boolean;
    baseUrl?: string;
    query?: string;
    httpStatus?: number;
    responseStatus?: string;
    responsePreview?: string;
    responseKeys?: string[];
    countMethod?: string;
    dataCount?: number | null;
  } | null;
  usageSource: 'sepay-api' | 'local-plus-offset' | 'local';
  limit: number | null;
  remaining: number | null;
  usagePercent: number | null;
  completed: number;
  failed: number;
  ignored: number;
  processing: number;
}

const toNumber = (value: unknown, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const normalizeUserPayment = (payment: any): UserPaymentInfo | null => {
  const nestedUser = payment?.user || payment?.users || payment?.receiver || {};
  const userId = toNumber(payment?.userId ?? payment?.user_id ?? payment?.userid ?? nestedUser?.id);

  if (!userId) {
    console.warn('Skipping payment row without user id:', payment);
    return null;
  }

  const fullname = String(
    payment?.fullname ??
    payment?.full_name ??
    payment?.name ??
    nestedUser?.fullname ??
    nestedUser?.full_name ??
    ''
  ).trim();
  const username = String(payment?.username ?? nestedUser?.username ?? '').trim();

  return {
    userId,
    fullname: fullname || username || `Người dùng #${userId}`,
    username,
    month: payment?.month || '',
    ordersCount: toNumber(payment?.ordersCount ?? payment?.orders_count),
    ordersTotal: toNumber(payment?.ordersTotal ?? payment?.orders_total),
    paidCount: toNumber(payment?.paidCount ?? payment?.paid_count),
    paidTotal: toNumber(payment?.paidTotal ?? payment?.paid_total),
    remainingCount: toNumber(payment?.remainingCount ?? payment?.remaining_count),
    remainingTotal: toNumber(payment?.remainingTotal ?? payment?.remaining_total),
    overpaidTotal: toNumber(payment?.overpaidTotal ?? payment?.overpaid_total)
  };
};

const getVietnamMonthStr = () => {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit'
  });
  const parts = formatter.formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')?.value || String(new Date().getFullYear());
  const m = parts.find(p => p.type === 'month')?.value || String(new Date().getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

export const useAdminPayments = (month?: string, enabled: boolean = true) => {
  const { user } = useAuth();
  const [userPayments, setUserPayments] = useState<UserPaymentInfo[]>([]);
  const [paymentHistory, setPaymentHistory] = useState<PaymentHistory[]>([]);
  const [autoPaymentUsage, setAutoPaymentUsage] = useState<AutoPaymentUsage | null>(null);
  const [pagination, setPagination] = useState<PaginationInfo | null>(null);
  const [paymentSummary, setPaymentSummary] = useState<AdminPaymentSummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastUpdateTimeRef = useRef<number>(0);
  const userPaymentsRef = useRef<UserPaymentInfo[]>([]);
  userPaymentsRef.current = userPayments;
  const [paymentPage, setPaymentPage] = useState(1);

  const currentMonth = month || getVietnamMonthStr();
  const paymentPageSize = 20;

  const fetchUserPayments = async (loadMore: boolean = false, skipDebounce: boolean = false, pageOverride?: number) => {
    try {
      // Debounce: don't fetch more than once per 1 second (unless skipDebounce is true)
      const now = Date.now();
      if (!skipDebounce && now - lastUpdateTimeRef.current < 1000) {
        console.log('⏱️  Debouncing payment fetch (too soon)');
        return;
      }
      lastUpdateTimeRef.current = now;

      if (loadMore) {
        setIsLoadingMore(true);
      } else if (userPaymentsRef.current.length === 0) {
        setIsLoading(true);
      } else {
        setIsUpdating(true);
      }
      setError(null);
      
      if (user?.role === 'admin') {
        const nextPage = pageOverride || (loadMore ? (pagination?.page || paymentPage) + 1 : paymentPage);
        const targetPage = Math.max(1, nextPage);
        const offset = (targetPage - 1) * paymentPageSize;
        console.log('📡 Fetching payments from API, offset:', offset, 'skipDebounce:', skipDebounce);
        const response = await paymentsAPI.getAll(currentMonth, paymentPageSize, offset);
        
        // Handle response with pagination
        const data = (response?.data || [])
          .map(normalizeUserPayment)
          .filter(Boolean) as UserPaymentInfo[];
        const paginationInfo = response?.pagination;
        const rawSummary = response?.summary;

        if (rawSummary && rawSummary.remainingTotal !== undefined) {
          setPaymentSummary({
            ordersCount: toNumber(rawSummary.ordersCount),
            ordersTotal: toNumber(rawSummary.ordersTotal),
            paidCount: toNumber(rawSummary.paidCount),
            paidTotal: toNumber(rawSummary.paidTotal),
            remainingCount: toNumber(rawSummary.remainingCount),
            remainingTotal: toNumber(rawSummary.remainingTotal),
            overpaidTotal: toNumber(rawSummary.overpaidTotal)
          });
        } else {
          setPaymentSummary(
            data.reduce<AdminPaymentSummary>(
              (acc, row) => ({
                ordersCount: acc.ordersCount + row.ordersCount,
                ordersTotal: acc.ordersTotal + row.ordersTotal,
                paidCount: acc.paidCount + row.paidCount,
                paidTotal: acc.paidTotal + row.paidTotal,
                remainingCount: acc.remainingCount + row.remainingCount,
                remainingTotal: acc.remainingTotal + row.remainingTotal,
                overpaidTotal: acc.overpaidTotal + (row.overpaidTotal || 0)
              }),
              { ordersCount: 0, ordersTotal: 0, paidCount: 0, paidTotal: 0, remainingCount: 0, remainingTotal: 0, overpaidTotal: 0 }
            )
          );
        }
        
        console.log('📊 Received', data.length, 'users with debt from API');
        
        userPaymentsRef.current = data;
        setUserPayments(data);
        
        if (paginationInfo) {
          setPagination(paginationInfo);
          setPaymentPage(paginationInfo.page);
        } else {
          setPaymentPage(targetPage);
        }
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Lỗi khi tải thông tin thanh toán';
      console.error('Fetch user payments error:', errorMsg);
      setError(errorMsg);
    } finally {
      setIsLoading(false);
      setIsUpdating(false);
      setIsLoadingMore(false);
    }
  };

  const fetchPaymentHistory = async () => {
    try {
      // Get full payment history (all months), not just current month
      const data = await paymentsAPI.getHistory();
      setPaymentHistory(data);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Lỗi khi tải lịch sử thanh toán';
      console.error('Fetch payment history error:', errorMsg);
    }
  };

  const fetchAutoPaymentUsage = async () => {
    try {
      if (user?.role !== 'admin') {
        setAutoPaymentUsage(null);
        return;
      }

      const data = await paymentsAPI.getAutoUsage(currentMonth);
      setAutoPaymentUsage(data);
    } catch (err) {
      console.error('Fetch auto payment usage error:', err);
      setAutoPaymentUsage(null);
    }
  };

  const markAsPaid = async (userId: number, amount: number) => {
    try {
      console.log('🔄 markAsPaid called for user:', userId, 'amount:', amount);
      setIsLoading(true);
      await paymentsAPI.markPaid(userId, currentMonth, amount);
      console.log('✅ Payment marked successfully, refreshing data...');
      // Refresh data in parallel after marking as paid - skip debounce to ensure immediate update
      await Promise.all([
        fetchUserPayments(false, true, 1),
        fetchPaymentHistory(),
        fetchAutoPaymentUsage()
      ]);
      console.log('✅ Data refreshed, new userPayments count:', userPaymentsRef.current.length);
      return true;
    } catch (err) {
      console.error('❌ Mark as paid error:', err);
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const loadMore = () => {
    if (pagination?.hasMore && !isLoadingMore) {
      fetchUserPayments(true, false, (pagination.page || paymentPage) + 1);
    }
  };

  const loadPrevious = () => {
    const currentPage = pagination?.page || paymentPage;
    if (currentPage > 1 && !isLoading && !isLoadingMore && !isUpdating) {
      fetchUserPayments(false, false, currentPage - 1);
    }
  };

  useEffect(() => {
    if (enabled && user?.role === 'admin') {
      fetchUserPayments(false, true, 1);
      fetchPaymentHistory();
      fetchAutoPaymentUsage();
      
      let orderTimer: ReturnType<typeof setTimeout> | null = null;
      let paymentTimer: ReturnType<typeof setTimeout> | null = null;

      const scheduleOrderRefresh = () => {
        if (orderTimer) clearTimeout(orderTimer);
        orderTimer = setTimeout(() => {
          fetchUserPayments(false, true, 1);
        }, 300);
      };

      const schedulePaymentRefresh = () => {
        if (paymentTimer) clearTimeout(paymentTimer);
        paymentTimer = setTimeout(() => {
          fetchUserPayments(false, true, 1);
          fetchPaymentHistory();
          fetchAutoPaymentUsage();
        }, 300);
      };

      window.addEventListener('app:order-update', scheduleOrderRefresh);
      window.addEventListener('app:payment-update', schedulePaymentRefresh);

      const ordersChannel = subscribeToTable('orders', scheduleOrderRefresh, 'admin_payments_orders_changes');
      const paymentsChannel = subscribeToTable('payments', schedulePaymentRefresh, 'admin_payments_payments_changes');

      return () => {
        if (orderTimer) clearTimeout(orderTimer);
        if (paymentTimer) clearTimeout(paymentTimer);
        window.removeEventListener('app:order-update', scheduleOrderRefresh);
        window.removeEventListener('app:payment-update', schedulePaymentRefresh);
        unsubscribeFromTable(ordersChannel);
        unsubscribeFromTable(paymentsChannel);
      };
    }
  }, [enabled, user?.role, currentMonth]);

  return {
    userPayments,
    paymentHistory,
    autoPaymentUsage,
    pagination,
    paymentSummary,
    isLoading,
    isUpdating,
    isLoadingMore,
    error,
    markAsPaid,
    loadMore,
    loadPrevious,
    paymentPage,
    refetch: () => {
      fetchUserPayments(false, true, 1);
      fetchPaymentHistory();
      fetchAutoPaymentUsage();
    }
  };
};
