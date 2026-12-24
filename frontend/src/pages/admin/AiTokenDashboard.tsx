import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Cpu,
  DollarSign,
  Gauge,
  RefreshCw,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  aiTokenUsageService,
  AiTokenLogsResponse,
  AiTokenSummaryResponse,
  LiveProviderQuotaResponse,
  QuotaPingHistoryResponse,
} from '../../services/admin/aiTokenUsage.service';

const PROVIDER_LABELS: Record<string, string> = {
  groq: 'Groq (Whisper + LLM)',
  gemini: 'Google Gemini',
  deepseek: 'DeepSeek',
  cohere: 'Cohere Embeddings',
  openrouter: 'OpenRouter',
};

const formatNumber = (val?: number | null) =>
  typeof val === 'number' ? val.toLocaleString('vi-VN') : '—';

const formatVnd = (val?: number | null) =>
  typeof val === 'number' ? `${val.toLocaleString('vi-VN')} ₫` : '0 ₫';

function PillProgress({ used, limit }: { used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const isHot = pct >= 80;
  return (
    <div className="flex items-center gap-3">
      <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full ${isHot ? 'bg-rose-500' : used > 0 ? 'bg-slate-700' : 'bg-slate-200'
            }`}
          style={{ width: `${used > 0 ? Math.max(6, pct) : 0}%` }}
        />
      </div>
      <span className="font-mono text-xs text-slate-700">
        {formatNumber(used)} / {formatNumber(limit)}
      </span>
    </div>
  );
}

export function AiTokenDashboard() {
  const [activeTab, setActiveTab] = useState<'usage' | 'ratelimit' | 'users'>('usage');
  const [days, setDays] = useState<number>(28);
  const [providerFilter, setProviderFilter] = useState<string>('');
  const [userFilter, setUserFilter] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [summary, setSummary] = useState<AiTokenSummaryResponse | null>(null);
  const [logs, setLogs] = useState<AiTokenLogsResponse | null>(null);
  const [liveQuota, setLiveQuota] = useState<LiveProviderQuotaResponse | null>(null);
  const [pingHistory, setPingHistory] = useState<QuotaPingHistoryResponse | null>(null);
  const [pinging, setPinging] = useState<boolean>(false);
  const [backfilling, setBackfilling] = useState<boolean>(false);
  const [backfillMsg, setBackfillMsg] = useState<string | null>(null);
  // Tắt tự động đồng bộ mặc định để tránh spam request; chỉ tải lại hoặc ping khi người dùng chủ động bấm
  const [realtimeEnabled, setRealtimeEnabled] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [sumData, logsData, pingHistData] = await Promise.all([
        aiTokenUsageService.getSummary(days),
        aiTokenUsageService.getLogs({
          page,
          limit: 20,
          provider: providerFilter || undefined,
          userId: userFilter || undefined,
        }),
        aiTokenUsageService.getPingHistory(1, 10),
      ]);
      setSummary(sumData);
      setLogs(logsData);
      setPingHistory(pingHistData);
      if (pingHistData?.items?.length) {
        setLiveQuota((prev) => prev ?? pingHistData.items[0]);
      }
      setLastSyncedAt(new Date());
    } catch (err: any) {
      setError(
        err?.response?.data?.message ||
        err?.message ||
        'Không thể tải dữ liệu thống kê Token AI từ máy chủ.',
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, [days, page, providerFilter, userFilter]);

  const handleBackfillHistory = useCallback(async () => {
    setBackfilling(true);
    setBackfillMsg(null);
    setError(null);
    try {
      const res = await aiTokenUsageService.backfillHistory();
      setBackfillMsg(
        `Đã quét ${res.scanned_messages} lượt AI cũ: thêm mới ${res.inserted} bản ghi (${res.distinct_users} user_id), bỏ qua ${res.skipped_existing} bản ghi đã có.`,
      );
      await loadData(false);
    } catch (err: any) {
      setError(
        err?.response?.data?.message ||
        err?.message ||
        'Không thể quét lịch sử AI cũ từ máy chủ.',
      );
    } finally {
      setBackfilling(false);
    }
  }, [loadData]);

  const handlePingQuota = useCallback(async () => {
    setPinging(true);
    setError(null);
    try {
      const data = await aiTokenUsageService.getLiveQuota();
      setLiveQuota(data);
      const hist = await aiTokenUsageService.getPingHistory(1, 10);
      setPingHistory(hist);
    } catch (err: any) {
      setError(
        err?.response?.data?.message ||
        err?.message ||
        'Không thể ping kiểm tra quota trực tiếp tới nhà cung cấp.',
      );
    } finally {
      setPinging(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Đồng bộ realtime mỗi 5 giây (chỉ đọc MongoDB nội bộ, 0 tốn token)
  useEffect(() => {
    if (!realtimeEnabled) return;
    const timer = window.setInterval(() => {
      loadData(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [realtimeEnabled, loadData]);

  const totals = summary?.totals;
  const selectedUserSummary = (summary?.by_user ?? []).find(
    (u) => u.user_id === userFilter,
  );
  const filteredUsers = userFilter
    ? (summary?.by_user ?? []).filter((u) => u.user_id === userFilter)
    : (summary?.by_user ?? []);

  return (
    <div className="space-y-6 p-6">
      {/* Header kiểu Google AI Studio */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">
              AI API Usage & Rate Limits
            </h1>
            <button
              type="button"
              onClick={() => setRealtimeEnabled((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${realtimeEnabled
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              title="Tự động đồng bộ dữ liệu mỗi 5 giây (không tốn token)"
            >
              <span
                className={`h-2 w-2 rounded-full ${realtimeEnabled ? 'animate-pulse bg-emerald-500' : 'bg-slate-400'
                  }`}
              />
              {realtimeEnabled ? 'Realtime 5s: BẬT' : 'Realtime: TẮT'}
            </button>
            {lastSyncedAt && (
              <span className="text-xs text-slate-400">
                Cập nhật: {lastSyncedAt.toLocaleTimeString('vi-VN')}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Theo dõi lưu lượng token, tỷ lệ lỗi, RPM/TPM/RPD theo từng model, lịch sử trừ token theo user_id và dự báo chi phí đầu tư.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={userFilter}
            onChange={(e) => {
              setUserFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm focus:border-blue-500 focus:outline-none"
          >
            <option value="">Tất cả người dùng (user_id)</option>
            {(summary?.by_user ?? []).map((u) => (
              <option key={u.user_id} value={u.user_id}>
                {u.user_name} ({u.user_id}) — {formatNumber(u.total_tokens)} tok
              </option>
            ))}
          </select>

          <select
            value={days}
            onChange={(e) => {
              setDays(Number(e.target.value));
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm focus:border-blue-500 focus:outline-none"
          >
            <option value={7}>Last 7 Days</option>
            <option value={28}>Last 28 Days</option>
            <option value={90}>Last 90 Days</option>
          </select>

          <button
            type="button"
            onClick={handleBackfillHistory}
            disabled={backfilling}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-600 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-700 shadow-sm hover:bg-emerald-100 disabled:opacity-50"
          >
            <Activity size={15} className={backfilling ? 'animate-spin' : ''} />
            {backfilling ? 'Đang quét...' : 'Quét lịch sử cũ'}
          </button>

          <button
            type="button"
            onClick={handlePingQuota}
            disabled={pinging}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-600 bg-blue-50 px-3.5 py-2 text-sm font-medium text-blue-700 shadow-sm hover:bg-blue-100 disabled:opacity-50"
          >
            <Gauge size={15} className={pinging ? 'animate-spin' : ''} />
            {pinging ? 'Đang ping server...' : 'Ping Quota Trực Tiếp'}
          </button>

          <button
            type="button"
            onClick={() => loadData(false)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            Làm mới
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('usage')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${activeTab === 'usage'
            ? 'bg-slate-900 text-white'
            : 'text-slate-600 hover:bg-slate-100'
            }`}
        >
          <BarChart3 size={16} />
          Usage & Overview
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('ratelimit')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${activeTab === 'ratelimit'
            ? 'bg-slate-900 text-white'
            : 'text-slate-600 hover:bg-slate-100'
            }`}
        >
          <Gauge size={16} />
          Rate Limits by Model
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('users')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${activeTab === 'users'
            ? 'bg-slate-900 text-white'
            : 'text-slate-600 hover:bg-slate-100'
            }`}
        >
          <Users size={16} />
          Theo user_id & Lịch sử trừ Token
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertTriangle size={18} />
          <span>{error}</span>
        </div>
      )}

      {backfillMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {backfillMsg}
        </div>
      )}

      {selectedUserSummary && (
        <div className="flex flex-col gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900 sm:flex-row sm:items-center sm:justify-between">
          <div>
            Đang lọc theo <strong>{selectedUserSummary.user_name}</strong> (
            <span className="font-mono text-xs">{selectedUserSummary.user_id}</span>
            ): <strong>{formatNumber(selectedUserSummary.total_tokens)} tokens</strong> (
            {formatNumber(selectedUserSummary.requests)} lượt gọi ·{' '}
            {formatVnd(selectedUserSummary.estimated_cost_vnd)})
          </div>
          <button
            type="button"
            onClick={() => {
              setUserFilter('');
              setPage(1);
            }}
            className="self-start rounded-md border border-blue-300 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 sm:self-auto"
          >
            Bỏ lọc user
          </button>
        </div>
      )}

      {/* TAB 1: USAGE & OVERVIEW */}
      {activeTab === 'usage' && (
        <>
          {liveQuota && (
        <div className="rounded-xl border border-blue-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Kết quả Ping Quota trực tiếp từ Server nhà cung cấp
            </h2>
            <span className="text-xs text-slate-400">
              Kiểm tra lúc: {new Date(liveQuota.checked_at).toLocaleString('vi-VN')}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {liveQuota.providers.map((p) => (
              <div
                key={p.provider}
                className={`rounded-lg border p-3.5 text-xs ${p.status === 'ok'
                  ? 'border-emerald-200 bg-emerald-50/40'
                  : p.status === 'unconfigured'
                    ? 'border-slate-200 bg-slate-50'
                    : 'border-red-200 bg-red-50/50'
                  }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold uppercase text-slate-900">
                    {p.provider}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${p.status === 'ok'
                      ? 'bg-emerald-100 text-emerald-800'
                      : p.status === 'unconfigured'
                        ? 'bg-slate-200 text-slate-600'
                        : 'bg-red-100 text-red-700'
                      }`}
                  >
                    {p.status === 'ok'
                      ? 'ONLINE'
                      : p.status === 'unconfigured'
                        ? 'CHƯA CẤU HÌNH'
                        : 'LỖI / HẾT QUOTA'}
                  </span>
                </div>

                {p.key_masked && (
                  <div className="mt-1 font-mono text-[11px] text-slate-500">
                    Key: {p.key_masked}
                  </div>
                )}

                <div className="mt-2 text-slate-700">{p.message}</div>

                {(p.remaining_tokens || p.remaining_requests || p.balance_display) && (
                  <div className="mt-2 space-y-1 border-t border-slate-200/70 pt-2 text-[11px] text-slate-600">
                    {p.remaining_tokens && (
                      <div>
                        Token còn lại:{' '}
                        <strong className="text-slate-900">
                          {p.remaining_tokens} / {p.limit_tokens || '—'}
                        </strong>
                        {p.reset_tokens ? ` (reset: ${p.reset_tokens})` : ''}
                      </div>
                    )}
                    {p.remaining_requests && (
                      <div>
                        Request còn lại:{' '}
                        <strong className="text-slate-900">
                          {p.remaining_requests} / {p.limit_requests || '—'}
                        </strong>
                        {p.reset_requests ? ` (reset: ${p.reset_requests})` : ''}
                      </div>
                    )}
                    {p.balance_display && (
                      <div>
                        Số dư: <strong className="text-emerald-700">{p.balance_display}</strong>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
          {/* 4 KPI Cards giống Google AI Studio */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-slate-500">
                <span className="text-xs font-medium uppercase tracking-wide">
                  Total input tokens
                </span>
                <Cpu size={17} className="text-slate-700" />
              </div>
              <div className="mt-2 text-3xl font-bold text-slate-900">
                {formatNumber(totals?.prompt_tokens ?? 0)}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Tổng cộng: {formatNumber(totals?.total_tokens ?? 0)} tokens
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-slate-500">
                <span className="text-xs font-medium uppercase tracking-wide">
                  Total output tokens
                </span>
                <Activity size={17} className="text-blue-600" />
              </div>
              <div className="mt-2 text-3xl font-bold text-slate-900">
                {formatNumber(totals?.completion_tokens ?? 0)}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Chi phí kỳ: {formatVnd(totals?.estimated_cost_vnd ?? 0)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-slate-500">
                <span className="text-xs font-medium uppercase tracking-wide">
                  Total requests
                </span>
                <DollarSign size={17} className="text-emerald-600" />
              </div>
              <div className="mt-2 text-3xl font-bold text-slate-900">
                {formatNumber(totals?.total_requests ?? 0)}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                {summary?.by_user?.length ?? 0} tài khoản phát sinh lượt gọi
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between text-slate-500">
                <span className="text-xs font-medium uppercase tracking-wide">
                  Dự báo số tiền dùng hằng tháng
                </span>
                <TrendingUp size={17} className="text-amber-600" />
              </div>
              <div className="mt-2 text-3xl font-bold text-amber-700">
                {formatVnd(totals?.projected_monthly_cost_vnd ?? 0)}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                ≈ ${(totals?.projected_monthly_cost_usd ?? 0).toFixed(4)} USD / 30 ngày
              </div>
            </div>
          </div>

          {/* Overview Charts: Total API Requests + Total API Errors */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-900">
                  Total API Requests & Success Rate
                </h2>
                <span className="text-xs text-slate-400">Theo ngày</span>
              </div>
              <div className="h-64 w-full">
                {(summary?.daily_trend ?? []).length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-slate-400">
                    Chưa có dữ liệu biểu đồ trong {days} ngày qua.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={summary?.daily_trend ?? []}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                      <YAxis yAxisId="left" tick={{ fontSize: 11 }} />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        domain={[0, 100]}
                        tickFormatter={(v) => `${v}%`}
                        tick={{ fontSize: 11 }}
                      />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar
                        yAxisId="left"
                        dataKey="requests"
                        name="Requests"
                        fill="#1e293b"
                        radius={[3, 3, 0, 0]}
                        barSize={18}
                      />
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="success_rate"
                        name="Success Rate (%)"
                        stroke="#16a34a"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-900">
                  Total API Errors (429 / 404 / 5xx)
                </h2>
                <span className="text-xs text-slate-400">Theo mã lỗi HTTP</span>
              </div>
              <div className="h-64 w-full">
                {(summary?.daily_trend ?? []).length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-slate-400">
                    Chưa ghi nhận lỗi API nào trong {days} ngày qua.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={summary?.daily_trend ?? []}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar
                        dataKey="error_429"
                        name="429 RateLimit"
                        stackId="err"
                        fill="#f59e0b"
                        barSize={18}
                      />
                      <Bar
                        dataKey="error_404"
                        name="404 NotFound"
                        stackId="err"
                        fill="#1e293b"
                        barSize={18}
                      />
                      <Bar
                        dataKey="error_5xx"
                        name="503/5xx Unavailable"
                        stackId="err"
                        fill="#2563eb"
                        barSize={18}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>


        </>
      )}

      {/* TAB 2: RATE LIMITS BY MODEL (giống Google AI Studio Rate Limit) */}
      {activeTab === 'ratelimit' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Rate limits by model
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Peak usage (RPM, TPM, RPD) của từng model so với trần giới hạn, kèm danh sách user_id đã sử dụng model đó.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Model</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">RPM (Peak/min)</th>
                  <th className="px-4 py-3">TPM (Peak/min)</th>
                  <th className="px-4 py-3">RPD (Peak/day)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(summary?.by_model ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      Chưa có lượt gọi model AI thực tế nào để đo RPM / TPM / RPD.
                    </td>
                  </tr>
                ) : (
                  (summary?.by_model ?? []).map((m, idx) => (
                    <tr key={`${m.provider}-${m.model}-${idx}`} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900">{m.model}</div>
                        <div className="text-xs uppercase text-slate-400">
                          {m.provider} · {formatNumber(m.requests)} calls
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-500">
                        {m.category || 'Text-out models'}
                      </td>
                      <td className="px-4 py-3.5">
                        <PillProgress
                          used={m.rpm_used ?? 0}
                          limit={m.rpm_limit ?? 30}
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <PillProgress
                          used={m.tpm_used ?? 0}
                          limit={m.tpm_limit ?? 100000}
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <PillProgress
                          used={m.rpd_used ?? 0}
                          limit={m.rpd_limit ?? 1000}
                        />
                      </td>

                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: THEO USER_ID & LỊCH SỬ TRỪ TOKEN */}
      {activeTab === 'users' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">
              Thống kê người dùng tiêu thụ Token
            </h2>
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-3">user_id / Người dùng</th>
                    <th className="px-4 py-3">Vai trò</th>
                    <th className="px-4 py-3">Models đã sử dụng</th>
                    <th className="px-4 py-3 text-right">Số lượt gọi</th>
                    <th className="px-4 py-3 text-right">Tổng Token</th>
                    <th className="px-4 py-3 text-right">Chi phí ước tính</th>
                    <th className="px-4 py-3">Gần nhất</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        Chưa có dữ liệu gọi API AI thực tế trong khoảng thời gian này.
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u, idx) => (
                      <tr
                        key={`${u.user_id}-${idx}`}
                        onClick={() => {
                          setUserFilter(userFilter === u.user_id ? '' : u.user_id);
                          setPage(1);
                        }}
                        className={`cursor-pointer hover:bg-slate-50 ${userFilter === u.user_id ? 'bg-blue-50/70' : ''
                          }`}
                      >
                        <td className="px-4 py-3 font-medium text-slate-900">
                          <div>{u.user_name}</div>
                          <div className="font-mono text-xs text-slate-400">
                            {u.user_id}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                            {u.user_role}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-xs font-semibold text-slate-800">
                            {u.model_count ?? u.models_used?.length ?? 0} model
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {(u.models_used ?? []).map((um, mIdx) => (
                              <span
                                key={`${um.provider}-${um.model}-${mIdx}`}
                                className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-700"
                              >
                                <strong className="uppercase">{um.provider}</strong>/{um.model}{' '}
                                <span className="text-slate-500">
                                  ({um.requests}x · {formatNumber(um.total_tokens)})
                                </span>
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-700">
                          {formatNumber(u.requests)}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900">
                          {formatNumber(u.total_tokens)}
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-emerald-700">
                          {formatVnd(u.estimated_cost_vnd)}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">
                          {u.last_used_at
                            ? new Date(u.last_used_at).toLocaleString('vi-VN')
                            : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-lg font-semibold text-slate-900">
                Lịch sử trừ Token từng lượt gọi
              </h2>
              <select
                value={providerFilter}
                onChange={(e) => {
                  setProviderFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700"
              >
                <option value="">Tất cả nhà cung cấp</option>
                <option value="groq">Groq</option>
                <option value="gemini">Google Gemini</option>
                <option value="deepseek">DeepSeek</option>
                <option value="cohere">Cohere</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs sm:text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Thời gian</th>
                    <th className="px-3 py-2.5">user_id / Người dùng</th>
                    <th className="px-3 py-2.5">Provider / Model</th>
                    <th className="px-3 py-2.5">Endpoint</th>
                    <th className="px-3 py-2.5 text-right">Input / Output</th>
                    <th className="px-3 py-2.5 text-right">Lịch sử trừ Token</th>
                    <th className="px-3 py-2.5 text-right">Chi phí (USD)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(logs?.items ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        Chưa có nhật ký gọi API nào.
                      </td>
                    </tr>
                  ) : (
                    (logs?.items ?? []).map((item, idx) => (
                      <tr key={`${item.created_at}-${idx}`} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-500">
                          {new Date(item.created_at).toLocaleString('vi-VN')}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono text-xs font-semibold text-slate-900">
                            {item.user_id}
                          </div>
                          <div className="text-xs text-slate-500">
                            {item.user_name} ({item.user_role})
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-semibold uppercase text-blue-700">
                            {item.provider}
                          </span>
                          <div className="text-xs text-slate-500">{item.model}</div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-600">
                          {item.endpoint}
                        </td>
                        <td className="px-3 py-2.5 text-right text-slate-600">
                          {formatNumber(item.prompt_tokens)} /{' '}
                          {formatNumber(item.completion_tokens)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {item.status === 'error' ? (
                            <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">
                              {item.error_type || `ERR ${item.error_code ?? ''}`}
                            </span>
                          ) : (
                            <>
                              <div className="font-semibold text-red-600">
                                -{formatNumber(item.tokens_deducted ?? item.total_tokens)} tok
                              </div>
                              {typeof item.tokens_before === 'number' &&
                                typeof item.tokens_after === 'number' && (
                                  <div className="text-[11px] text-slate-500">
                                    {formatNumber(item.tokens_before)} →{' '}
                                    <strong className="text-slate-700">
                                      {formatNumber(item.tokens_after)}
                                    </strong>
                                  </div>
                                )}
                            </>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right text-emerald-700">
                          ${item.estimated_cost_usd.toFixed(6)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {logs && logs.total_pages > 1 && (
              <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
                <span>
                  Trang {logs.page} / {logs.total_pages} (Tổng {logs.total} lượt)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-slate-200 px-3 py-1 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Trước
                  </button>
                  <button
                    type="button"
                    disabled={page >= logs.total_pages}
                    onClick={() => setPage((p) => p + 1)}
                    className="rounded border border-slate-200 px-3 py-1 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Sau
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
