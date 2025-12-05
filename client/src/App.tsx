import { FormEvent, useEffect, useMemo, useState } from "react";
import { TelegramControlPanel } from "./TelegramControlPanel";

type StageName = "planner" | "writer" | "qa" | "seo" | "strapi";

type StageStatus = "pending" | "started" | "completed" | "error";

type StageEvent = {
  stage: StageName;
  status: Exclude<StageStatus, "pending">;
  timestamp: string;
  data?: Record<string, unknown>;
  message?: string;
  runId?: string;
};

type SseMessage = {
  event: string;
  data: unknown;
};

interface StageMeta {
  key: StageName;
  label: string;
  description: string;
}

interface ContentBlockBase {
  __component: string;
}

interface ContentBlockParagraph extends ContentBlockBase {
  __component: "story.paragraph";
  text: string;
}

interface ContentBlockQuote extends ContentBlockBase {
  __component: "story.quote";
  text: string;
  author: string;
  attribution?: string;
}

type ContentBlock =
  | ContentBlockParagraph
  | ContentBlockQuote
  | Record<string, unknown>;

interface ArticlePayload {
  data: {
    title: string;
    slug: string;
    description: string | null;
    contentType: string;
    publishDate: string;
    readingTime: number;
    featured: boolean;
    imageAlt: string | null;
    author?: { name?: string } | null;
    content: ContentBlock[];
    seo?: {
      metaTitle?: string;
      metaDescription?: string;
      keywords?: string;
      canonicalURL?: string | null;
    } | null;
  };
}

type GenerateResult = {
  success: boolean;
  articleId: number | null;
  slug: string;
  payload: ArticlePayload;
  strapiResponse: unknown;
  published: boolean;
  runId?: string;
};

type LengthPreset = "short" | "medium" | "detailed";

interface ProgressSnapshot {
  runId: string;
  topic: string;
  publish: boolean;
  startedAt: string;
  completedAt?: string;
  success?: boolean;
  error?: string;
  articleId?: number | null;
  slug?: string;
  published?: boolean;
  payload?: ArticlePayload;
  strapiResponse?: unknown;
  events: StageEvent[];
  lengthPreset?: LengthPreset;
}

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined) ??
  "http://localhost:4000";

const createClientRunId = (): string => {
  const globalCrypto = typeof crypto !== "undefined" ? crypto : null;
  if (globalCrypto && typeof globalCrypto.randomUUID === "function") {
    return globalCrypto.randomUUID();
  }

  return `run-${Date.now()}-${Math.random().toString(16).slice(2)}`;
};

const isParagraph = (block: ContentBlock): block is ContentBlockParagraph =>
  block.__component === "story.paragraph" && typeof (block as any).text === "string";

const isQuote = (block: ContentBlock): block is ContentBlockQuote =>
  block.__component === "story.quote" && typeof (block as any).text === "string";

function App() {
  const [topic, setTopic] = useState(
    "Prahlada and Narasimha: Faith and Protection"
  );
  const [autoPublish, setAutoPublish] = useState(false);
  const [lengthPreset, setLengthPreset] = useState<LengthPreset>("medium");
  const [loading, setLoading] = useState(false);
  const [publishLoading, setPublishLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [progressEvents, setProgressEvents] = useState<StageEvent[]>([]);
  const [runId, setRunId] = useState<string | null>(null);

  const statusLabel = useMemo(() => {
    if (publishLoading) return "Publishing";
    if (loading) return "Generating";
    if (error) return "Error";
    if (result) return result.published ? "Published" : "Ready";
    return "Idle";
  }, [loading, publishLoading, error, result]);

  const stageMeta: StageMeta[] = useMemo(
    () => [
      {
        key: "planner",
        label: "Outline planning",
        description: "Expands the topic into a narrative outline.",
      },
      {
        key: "writer",
        label: "Article drafting",
        description: "Writes devotional paragraphs and quote blocks.",
      },
      {
        key: "qa",
        label: "Quality review",
        description: "Validates structure, quote count, and paragraph depth.",
      },
      {
        key: "seo",
        label: "SEO metadata",
        description: "Generates slug and metadata for discoverability.",
      },
      {
        key: "strapi",
        label: "Strapi publish",
        description: "Creates the article entry when publication is enabled.",
      },
    ],
    []
  );

  const stageStatusMap = useMemo(() => {
    const defaults: Record<StageName, StageStatus> = {
      planner: "pending",
      writer: "pending",
      qa: "pending",
      seo: "pending",
      strapi: "pending",
    };

    progressEvents.forEach((event) => {
      defaults[event.stage] = event.status;
    });

    return defaults;
  }, [progressEvents]);

  const statusCopy: Record<StageStatus, string> = {
    pending: "Pending",
    started: "In progress",
    completed: "Completed",
    error: "Error",
  };

  const lengthOptions = useMemo(
    () => [
      {
        value: "short" as LengthPreset,
        label: "Short",
        helper: "4–6 paragraphs",
      },
      {
        value: "medium" as LengthPreset,
        label: "Medium",
        helper: "8–10 paragraphs",
      },
      {
        value: "detailed" as LengthPreset,
        label: "Detailed",
        helper: "12–16 paragraphs",
      },
    ],
    []
  );

  const formatDataKey = (key: string) =>
    key
      .replace(/([A-Z])/g, " $1")
      .replace(/[_-]/g, " ")
      .split(" ")
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");

  const formatDataValue = (value: unknown): string => {
    if (typeof value === "string") {
      return value;
    }

    if (typeof value === "number") {
      return value.toString();
    }

    if (typeof value === "boolean") {
      return value ? "Yes" : "No";
    }

    if (value == null) {
      return "-";
    }

    return JSON.stringify(value, null, 2);
  };

  const handleGenerate = async (event: FormEvent) => {
    event.preventDefault();

    if (!topic.trim()) {
      setError("Topic is required");
      return;
    }

    setLoading(true);
    setPublishError(null);
    setError(null);
    setResult(null);
    setProgressEvents([]);
    const clientRunId = createClientRunId();
    setRunId(clientRunId);

    try {
      const response = await fetch(`${apiBaseUrl}/api/articles/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          topic: topic.trim(),
          publish: autoPublish,
          runId: clientRunId,
          lengthPreset,
        }),
      });

      const contentType = response.headers.get("content-type") ?? "";

      if (!response.ok && !contentType.includes("text/event-stream")) {
        const raw = await response.text();
        let parsed: { error?: string; runId?: string } | null = null;

        try {
          parsed = JSON.parse(raw) as { error?: string; runId?: string };
        } catch {
          parsed = null;
        }

        if (parsed?.runId) {
          setRunId(parsed.runId);
        }

        throw new Error(parsed?.error || raw || "Request failed");
      }

      if (contentType.includes("text/event-stream")) {
        await consumeEventStream(response);
      } else {
        const data = (await response.json()) as GenerateResult & {
          progress?: StageEvent[];
        };
        if (!data.success) {
          throw new Error("Backend reported failure");
        }
        setResult({
          success: true,
          articleId: data.articleId,
          slug: data.slug,
          payload: data.payload,
          strapiResponse: data.strapiResponse,
          published: data.published,
          runId: data.runId,
        });
        setRunId(data.runId ?? clientRunId);
        if (Array.isArray(data.progress)) {
          setProgressEvents(data.progress);
        }
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to generate article";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handlePublish = async () => {
    if (!result) return;

    setPublishLoading(true);
    setPublishError(null);
    const startedAt = new Date().toISOString();
    setProgressEvents((prev) => [
      ...prev,
      { stage: "strapi", status: "started", timestamp: startedAt },
    ]);

    try {
      const response = await fetch(`${apiBaseUrl}/api/articles/publish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ payload: result.payload }),
      });

      const data = await response.json();

      if (!response.ok || !data?.success) {
        throw new Error(data?.error || "Failed to publish article");
      }

      setProgressEvents((prev) => [
        ...prev,
        {
          stage: "strapi",
          status: "completed",
          timestamp: new Date().toISOString(),
          data: { articleId: data.articleId ?? null },
        },
      ]);

      setResult((prev) =>
        prev
          ? {
              ...prev,
              published: true,
              articleId: data.articleId ?? prev.articleId,
              strapiResponse: data.strapiResponse ?? prev.strapiResponse,
            }
          : prev
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to publish article";
      setPublishError(message);
      setProgressEvents((prev) => [
        ...prev,
        {
          stage: "strapi",
          status: "error",
          timestamp: new Date().toISOString(),
          message,
        },
      ]);
    } finally {
      setPublishLoading(false);
    }
  };

  const consumeEventStream = async (response: Response) => {
    const reader = response.body?.getReader();

    if (!reader) {
      throw new Error("Streaming not supported in this browser");
    }

    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let finished = false;

    try {
      while (!finished) {
        const { done, value } = await reader.read();

        if (done) {
          if (buffer.trim()) {
            processChunk(buffer);
          }
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");

        while (boundary !== -1) {
          const rawEvent = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 2);

          if (rawEvent) {
            const parsed = parseSseMessage(rawEvent);

            if (parsed) {
              const shouldStop = handleSseMessage(parsed);
              if (shouldStop) {
                finished = true;
                break;
              }
            }
          }

          boundary = buffer.indexOf("\n\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  };

  const parseSseMessage = (chunk: string): SseMessage | null => {
    const lines = chunk.split("\n");
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }

    const dataPayload = dataLines.join("\n");

    if (!eventName && !dataPayload) {
      return null;
    }

    try {
      return {
        event: eventName || "message",
        data: dataPayload ? JSON.parse(dataPayload) : null,
      };
    } catch (error) {
      console.warn("Failed to parse SSE payload", error, dataPayload);
      return {
        event: eventName || "message",
        data: dataPayload,
      };
    }
  };

  const handleSseMessage = (message: SseMessage): boolean => {
    if (message.event === "metadata") {
      const info = message.data as { runId?: string } | null;
      if (info?.runId) {
        setRunId((prev) => {
          if (prev && prev !== info.runId) {
            return prev;
          }
          return info.runId ?? prev;
        });
      }
      return false;
    }

    if (message.event === "stage") {
      const eventData = message.data as StageEvent;
      if (eventData?.stage && eventData?.status) {
        if (eventData.runId && runId && eventData.runId !== runId) {
          console.debug(
            `[SSE] Ignoring stage ${eventData.stage} for stale run ${eventData.runId}`
          );
          return false;
        }
        console.debug(
          `[SSE] Stage ${eventData.stage} -> ${eventData.status}`,
          eventData.data ?? ""
        );
        if (eventData.runId && !runId) {
          setRunId(eventData.runId);
        }
        setProgressEvents((prev) => [...prev, eventData]);
      }
      return false;
    }

    if (message.event === "complete") {
      const data = message.data as Partial<GenerateResult> & {
        timestamp?: string;
        success?: boolean;
      };

      if (data.runId && runId && data.runId !== runId) {
        console.debug("[SSE] Ignoring completion for stale run", data.runId);
        return true;
      }

      console.debug("[SSE] Complete event received", data);

      if (data.runId) {
        setRunId((prev) => {
          if (prev && prev !== data.runId) {
            return prev;
          }
          return data.runId ?? prev;
        });
      }

      if (data?.success && data.payload) {
        setResult((prev) => {
          if (data.runId && runId && data.runId !== runId) {
            return prev;
          }
          return {
            success: true,
            articleId: data.articleId ?? null,
            slug: data.slug ?? "",
            payload: data.payload,
            strapiResponse: data.strapiResponse,
            published: Boolean(data.published),
            runId: data.runId,
          };
        });
      }
      return true;
    }

    if (message.event === "error") {
      const errorData = message.data as { message?: string; runId?: string } | null;
      if (errorData?.runId && runId && errorData.runId !== runId) {
        console.debug("[SSE] Ignoring error for stale run", errorData.runId);
        return true;
      }
      if (errorData?.runId) {
        setRunId((prev) => {
          if (prev && prev !== errorData.runId) {
            return prev;
          }
          return errorData.runId ?? prev;
        });
      }
      console.error("[SSE] Error event", errorData);
      setError(errorData?.message ?? "Failed to generate article");
      return true;
    }

    return false;
  };

  const processChunk = (chunk: string) => {
    const parsed = parseSseMessage(chunk);
    if (parsed) {
      handleSseMessage(parsed);
    }
  };

  useEffect(() => {
    if (!runId) {
      return;
    }

    let cancelled = false;

    const fetchSnapshot = async () => {
      try {
        const response = await fetch(
          `${apiBaseUrl}/api/articles/progress/latest?t=${Date.now()}`,
          {
            headers: {
              Accept: "application/json",
            },
            cache: "no-store",
          }
        );

        if (!response.ok) {
          return;
        }

        const snapshot = (await response.json()) as Partial<ProgressSnapshot> | null;

        if (!snapshot || snapshot.runId !== runId || cancelled) {
          return;
        }

        if (Array.isArray(snapshot.events)) {
          setProgressEvents((prev) =>
            snapshot.events.length > prev.length ? snapshot.events : prev
          );
        }

        if (snapshot.success === false && snapshot.error) {
          setError(snapshot.error);
        }

        if (snapshot.success && snapshot.payload) {
          setResult((prev) =>
            prev ?? {
              success: true,
              articleId: snapshot.articleId ?? null,
              slug: snapshot.slug ?? "",
              payload: snapshot.payload,
              strapiResponse: snapshot.strapiResponse ?? null,
              published: snapshot.published ?? false,
              runId: snapshot.runId,
            }
          );
        }
      } catch (err) {
        console.warn("[Progress] Failed to refresh snapshot", err);
      }
    };

    if (loading) {
      const interval = window.setInterval(fetchSnapshot, 2000);
      fetchSnapshot();
      return () => {
        cancelled = true;
        window.clearInterval(interval);
      };
    }

    fetchSnapshot();

    return () => {
      cancelled = true;
    };
  }, [runId, loading]);

  const renderPreview = () => {
    if (!result?.payload?.data) {
      return null;
    }

    const { data } = result.payload;

    return (
      <section className="preview">
        <h2>Article preview</h2>
        <article>
          <header>
            <h3>{data.title}</h3>
            <p className="preview-meta">
              {data.publishDate} • {data.readingTime} minute read
            </p>
            {data.description && (
              <p className="preview-description">{data.description}</p>
            )}
          </header>
          <div className="preview-body">
            {Array.isArray(data.content) && data.content.length > 0 ? (
              data.content.map((block, index) => {
                if (isParagraph(block)) {
                  return <p key={`paragraph-${index}`}>{block.text}</p>;
                }

                if (isQuote(block)) {
                  return (
                    <blockquote key={`quote-${index}`}>
                      <p>{block.text}</p>
                      <footer>— {block.author}</footer>
                    </blockquote>
                  );
                }

                return null;
              })
            ) : (
              <p className="preview-empty">No content blocks generated.</p>
            )}
          </div>
          {data.seo && (
            <div className="preview-seo">
              <h4>SEO metadata</h4>
              <ul>
                <li>
                  <strong>Meta title:</strong> {data.seo.metaTitle ?? "-"}
                </li>
                <li>
                  <strong>Description:</strong> {data.seo.metaDescription ?? "-"}
                </li>
                <li>
                  <strong>Keywords:</strong> {data.seo.keywords ?? "-"}
                </li>
                {data.seo.canonicalURL && (
                  <li>
                    <strong>Canonical URL:</strong> {data.seo.canonicalURL}
                  </li>
                )}
              </ul>
            </div>
          )}
        </article>
      </section>
    );
  };

  return (
    <div className="app-shell">
      <form className="card" onSubmit={handleGenerate}>
        <header>
          <h1>Jagannath Tales Publisher</h1>
          <p>
            Generate devotional articles with a local LLM, review the narrative,
            and publish to Strapi when ready.
          </p>
        </header>

        <label htmlFor="topic">Topic</label>
        <textarea
          id="topic"
          value={topic}
          onChange={(event) => setTopic(event.target.value)}
          placeholder="Enter a devotional topic"
          rows={3}
          disabled={loading || publishLoading}
        />

        <div className="form-options">
          <div className="length-selector">
            <label htmlFor="lengthPreset">Article length</label>
            <select
              id="lengthPreset"
              value={lengthPreset}
              onChange={(event) =>
                setLengthPreset(event.target.value as LengthPreset)
              }
              disabled={loading || publishLoading}
            >
              {lengthOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {`${option.label} (${option.helper})`}
                </option>
              ))}
            </select>
          </div>
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={autoPublish}
              onChange={(event) => setAutoPublish(event.target.checked)}
              disabled={loading || publishLoading}
            />
            <span>Publish automatically after generation</span>
          </label>
        </div>

        <button
          type="submit"
          disabled={loading || publishLoading || !topic.trim()}
        >
          {loading
            ? autoPublish
              ? "Generating & publishing..."
              : "Generating preview..."
            : autoPublish
            ? "Generate & publish"
            : "Generate preview"}
        </button>

        <section className="progress-panel">
          <h2>Workflow progress</h2>
          <ul className="stage-list">
            {stageMeta.map((stage) => {
              const status = stageStatusMap[stage.key];
              const latestEvent = [...progressEvents]
                .reverse()
                .find((event) => event.stage === stage.key);
              const skipped = Boolean(latestEvent?.data?.skipped);
              const statusClass = skipped ? "skipped" : status;
              const statusLabelCopy = skipped
                ? "Skipped"
                : statusCopy[status];

              return (
                <li key={stage.key} className={`stage-item ${statusClass}`}>
                  <div className="stage-indicator" />
                  <div className="stage-copy">
                    <div className="stage-header">
                      <span className="stage-label">{stage.label}</span>
                      <span className={`stage-status ${statusClass}`}>
                        {statusLabelCopy}
                      </span>
                    </div>
                    <p className="stage-description">{stage.description}</p>
                    {latestEvent?.data && (
                      <ul className="stage-data-list">
                        {Object.entries(latestEvent.data).map(([key, value]) => (
                          <li key={key}>
                            <span className="data-key">{formatDataKey(key)}</span>
                            <span className="data-value">
                              {formatDataValue(value)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {latestEvent?.message && (
                      <p className="stage-message">{latestEvent.message}</p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {progressEvents.length > 0 && (
            <details className="event-log">
              <summary>Event log</summary>
              <ul>
                {progressEvents.map((event, index) => (
                  <li key={`${event.stage}-${event.timestamp}-${index}`}>
                    <span className="log-time">
                      {new Date(event.timestamp).toLocaleTimeString()}
                    </span>
                    <span className="log-stage">
                      {stageMeta.find((meta) => meta.key === event.stage)?.label ??
                        event.stage}
                    </span>
                    <span className={`log-status ${event.status}`}>
                      {statusCopy[event.status]}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        <section className="status">
          <span className={`badge ${statusLabel.toLowerCase()}`}>
            {statusLabel}
          </span>
          {error && <p className="error">{error}</p>}
          {result && (
            <div className="success">
              <p>
                <strong>Status:</strong>{" "}
                {result.published ? "Published to Strapi" : "Awaiting approval"}
              </p>
              {result.published ? (
                <p>
                  <strong>Article ID:</strong> {result.articleId ?? "Unknown"}
                </p>
              ) : (
                <p>
                  <strong>Article ID:</strong> Not yet published
                </p>
              )}
              <p>
                <strong>Slug:</strong> {result.slug}
              </p>
              <p>
                <strong>Reading time:</strong> {result.payload.data.readingTime} minutes
              </p>
              {result.published && (
                <p>
                  <a
                    href="https://supreme-gem-31f8ab630c.strapiapp.com/admin"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open Strapi dashboard
                  </a>
                </p>
              )}
              {publishError && <p className="error">{publishError}</p>}
              {!result.published && !autoPublish && (
                <button
                  type="button"
                  className="secondary"
                  onClick={handlePublish}
                  disabled={publishLoading}
                >
                  {publishLoading ? "Publishing..." : "Publish to Strapi"}
                </button>
              )}
              <details>
                <summary>View payload</summary>
                <pre>{JSON.stringify(result.payload, null, 2)}</pre>
              </details>
            </div>
          )}
        </section>

        {renderPreview()}

        <TelegramControlPanel apiBaseUrl={apiBaseUrl} />
      </form>
    </div>
  );
}

export default App;
