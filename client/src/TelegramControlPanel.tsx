import { useCallback, useEffect, useMemo, useState } from "react";

interface TelegramStatus {
  running: boolean;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
  lastHeartbeatAt: string | null;
  queueSize: number;
  awaitingApproval: number;
  totalRuns: number;
}

interface TelegramRunRecord {
  runId: string;
  topic: string;
  status: string;
  chatId: number;
  messageId?: number;
  approvalToken: string;
  publish: boolean;
  lengthPreset: string;
  updatedAt: string;
  createdAt: string;
  lastError?: string | null;
  metadata?: Record<string, unknown>;
}

interface RunsResponse {
  success: boolean;
  runs: TelegramRunRecord[];
  summary: TelegramStatus;
}

interface StatusResponse {
  success: boolean;
  status: TelegramStatus;
}

interface TelegramControlPanelProps {
  apiBaseUrl: string;
}

const CONTROL_SECRET_KEY = "telegram-control-secret";

const formatTimestamp = (iso: string | null): string => {
  if (!iso) return "–";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString();
};

const statusCopy: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  awaiting_approval: "Awaiting approval",
  publishing: "Publishing",
  approved: "Approved",
  rejected: "Rejected",
  retry_requested: "Retry requested",
  failed: "Failed",
  published: "Published",
  stopped: "Stopped",
};

export function TelegramControlPanel({ apiBaseUrl }: TelegramControlPanelProps) {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [runs, setRuns] = useState<TelegramRunRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [controlSecret, setControlSecret] = useState(() => {
    const fallback = (import.meta.env.VITE_TELEGRAM_CONTROL_SECRET as string | undefined) ?? "";
    if (typeof window === "undefined") {
      return fallback;
    }
    const stored = window.localStorage.getItem(CONTROL_SECRET_KEY);
    return stored ?? fallback;
  });
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(CONTROL_SECRET_KEY, controlSecret ?? "");
    }
  }, [controlSecret]);

  const headers = useMemo(() => {
    const base: HeadersInit = {
      "Content-Type": "application/json",
    };

    const trimmed = controlSecret.trim();
    if (trimmed) {
      base["x-control-secret"] = trimmed;
    }

    return base;
  }, [controlSecret]);

  const fetchStatus = useCallback(async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/api/telegram/status`, {
        headers,
      });

      if (!response.ok) {
        throw new Error(`Status request failed: ${response.status}`);
      }

      const data = (await response.json()) as StatusResponse;
      if (!data.success) {
        throw new Error("Unable to read Telegram status");
      }

      setStatus(data.status);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load status";
      setError(message);
    }
  }, [apiBaseUrl, headers]);

  const fetchRuns = useCallback(async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/api/telegram/runs?limit=12`, {
        headers,
      });

      if (!response.ok) {
        throw new Error(`Runs request failed: ${response.status}`);
      }

      const data = (await response.json()) as RunsResponse;
      if (!data.success) {
        throw new Error("Unable to load recent runs");
      }

      setRuns(data.runs);
      setStatus(data.summary);
      setError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load runs";
      setError(message);
    }
  }, [apiBaseUrl, headers]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([fetchStatus(), fetchRuns()]);
    } finally {
      setLoading(false);
    }
  }, [fetchStatus, fetchRuns]);

  useEffect(() => {
    void refreshAll();
    const interval = window.setInterval(() => {
      void refreshAll();
    }, 10_000);

    return () => {
      window.clearInterval(interval);
    };
  }, [refreshAll]);

  const triggerAction = useCallback(
    async (endpoint: "/start" | "/stop") => {
      setActionLoading(true);
      setActionMessage(null);
      try {
        const response = await fetch(`${apiBaseUrl}/api/telegram${endpoint}`, {
          method: "POST",
          headers,
        });

        const data = await response.json();
        if (!response.ok || !data?.success) {
          throw new Error(data?.error || "Action failed");
        }

        setStatus(data.status);
        setActionMessage(endpoint === "/start" ? "Bot started" : "Bot stopped");
        await refreshAll();
      } catch (err) {
        const message = err instanceof Error ? err.message : "Action failed";
        setActionMessage(message);
      } finally {
        setActionLoading(false);
      }
    },
    [apiBaseUrl, headers, refreshAll]
  );

  const statusBadge = useMemo(() => {
    if (!status) return "Unknown";
    return status.running ? "Running" : "Stopped";
  }, [status]);

  const hasRuns = runs.length > 0;

  return (
    <section className="telegram-panel">
      <header>
        <h2>Bot Control</h2>
        <span className={`badge ${status?.running ? "running" : "stopped"}`}>
          {statusBadge}
        </span>
      </header>

      <div className="control-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => triggerAction("/start")}
          disabled={actionLoading || status?.running}
        >
          {actionLoading && !status?.running ? "Starting..." : "Start Bot"}
        </button>
        <button
          type="button"
          onClick={() => triggerAction("/stop")}
          disabled={actionLoading || !status?.running}
        >
          {actionLoading && status?.running ? "Stopping..." : "Stop Bot"}
        </button>
        <button
          type="button"
          className="ghost"
          onClick={() => void refreshAll()}
          disabled={loading}
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      <label className="secret-input">
        Control secret
        <input
          type="password"
          value={controlSecret}
          onChange={(event) => setControlSecret(event.target.value)}
          placeholder="Optional shared secret"
        />
      </label>

      {status && (
        <dl className="status-grid">
          <div>
            <dt>Queue</dt>
            <dd>{status.queueSize}</dd>
          </div>
          <div>
            <dt>Awaiting approval</dt>
            <dd>{status.awaitingApproval}</dd>
          </div>
          <div>
            <dt>Total runs</dt>
            <dd>{status.totalRuns}</dd>
          </div>
          <div>
            <dt>Last started</dt>
            <dd>{formatTimestamp(status.lastStartedAt)}</dd>
          </div>
          <div>
            <dt>Last stopped</dt>
            <dd>{formatTimestamp(status.lastStoppedAt)}</dd>
          </div>
          <div>
            <dt>Heartbeat</dt>
            <dd>{formatTimestamp(status.lastHeartbeatAt)}</dd>
          </div>
        </dl>
      )}

      {actionMessage && <p className="action-message">{actionMessage}</p>}
      {error && <p className="error">{error}</p>}

      <div className="runs-panel">
        <div className="runs-header">
          <h3>Recent runs</h3>
          <span>{hasRuns ? `${runs.length} shown` : "No runs yet"}</span>
        </div>
        {hasRuns ? (
          <ul>
            {runs.map((run) => (
              <li key={run.runId}>
                <div className="run-title">
                  <span className={`status-chip status-${run.status}`}>
                    {statusCopy[run.status] ?? run.status}
                  </span>
                  <span className="run-topic">{run.topic}</span>
                </div>
                <div className="run-meta">
                  <span className="run-time">
                    Updated {formatTimestamp(run.updatedAt)}
                  </span>
                  <span className="run-length">Length: {run.lengthPreset}</span>
                  {run.lastError && (
                    <span className="run-error">{run.lastError}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">No Telegram runs recorded yet.</p>
        )}
      </div>
    </section>
  );
}
