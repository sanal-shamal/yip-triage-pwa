"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

type ScreenKey = "overview" | "intake" | "queue" | "routing" | "detail";

type TriageRecord = {
  id: number;
  title: string;
  category: string;
  urgency: string;
  priority: string;
  routing: string;
  next_step: string;
  created_at: string;
  status: string;
};

type OfflineIntakeItem = {
  localId: string;
  title: string;
  category: string;
  urgency: string;
  createdAt: string;
};

const OFFLINE_QUEUE_KEY = "yip_triage_offline_queue_v1";

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000"
).replace(/\/$/, "");

const SCREENS: { key: ScreenKey; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "intake", label: "Intake" },
  { key: "queue", label: "Queue" },
  { key: "routing", label: "Routing" },
  { key: "detail", label: "Detail" },
];

function previewRouting(urgency: string) {
  const u = urgency.toLowerCase().trim();
  if (u === "high") {
    return {
      priority: "P1",
      routing: "Immediate Lead Review",
      nextStep: "Assign to triage lead and confirm owner within SLA.",
    };
  }
  if (u === "low") {
    return {
      priority: "P3",
      routing: "Backlog / Batch",
      nextStep: "Log for next scheduled review window.",
    };
  }
  return {
    priority: "P2",
    routing: "Active Queue",
    nextStep: "Verify scope and assign to a working track today.",
  };
}

function readOfflineQueue(): OfflineIntakeItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(queue: OfflineIntakeItem[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore storage quota errors
  }
}

export default function HomePage() {
  const [screen, setScreen] = useState<ScreenKey>("overview");
  const [health, setHealth] = useState<string>("checking...");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("operations");
  const [urgency, setUrgency] = useState("medium");
  const [items, setItems] = useState<TriageRecord[]>([]);
  const [offlineQueue, setOfflineQueue] = useState<OfflineIntakeItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [queueFilter, setQueueFilter] = useState<"open" | "resolved" | "all">("open");
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadInitial = useCallback(async () => {
    try {
      const [healthRes, listRes] = await Promise.all([
        fetch(`${API_BASE}/health`),
        fetch(`${API_BASE}/triage`),
      ]);

      if (healthRes.ok) {
        const h = await healthRes.json();
        setHealth(h.status ?? "ok");
      } else {
        setHealth("error");
      }

      if (listRes.ok) {
        const rows: TriageRecord[] = await listRes.json();
        setItems(rows);
        if (rows.length > 0) {
          setSelectedId((prev) => prev ?? rows[0].id);
        }
      }
    } catch {
      setHealth("unreachable");
    }
  }, []);

  const syncOfflineQueue = useCallback(async () => {
    const pending = readOfflineQueue();
    if (pending.length === 0) return;

    setSyncing(true);
    setError(null);
    const remaining: OfflineIntakeItem[] = [];
    const synced: TriageRecord[] = [];

    for (const draft of pending) {
      try {
        const res = await fetch(`${API_BASE}/triage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: draft.title,
            category: draft.category,
            urgency: draft.urgency,
          }),
        });
        if (!res.ok) {
          remaining.push(draft);
          continue;
        }
        const created: TriageRecord = await res.json();
        synced.push(created);
      } catch {
        remaining.push(draft);
      }
    }

    writeOfflineQueue(remaining);
    setOfflineQueue(remaining);

    if (synced.length > 0) {
      setItems((prev) => [...synced.reverse(), ...prev]);
      setSelectedId((prev) => prev ?? synced[0].id);
      setNotice(`Synced ${synced.length} offline item(s) to the server.`);
      setHealth("ok");
    }
    if (remaining.length > 0) {
      setError(`${remaining.length} offline item(s) still waiting to sync.`);
    }
    setSyncing(false);
  }, []);

  useEffect(() => {
    const stored = readOfflineQueue();
    setOfflineQueue(stored);
    loadInitial().then(() => {
      if (stored.length > 0 && typeof navigator !== "undefined" && navigator.onLine) {
        syncOfflineQueue();
      }
    });
  }, [loadInitial, syncOfflineQueue]);

  useEffect(() => {
    const onOnline = () => {
      loadInitial();
      syncOfflineQueue();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [loadInitial, syncOfflineQueue]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      const res = await fetch(`${API_BASE}/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: cleanTitle, category, urgency }),
      });
      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }
      const created: TriageRecord = await res.json();
      setItems((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setTitle("");
      setHealth("ok");
      setScreen("queue");
    } catch {
      const draft: OfflineIntakeItem = {
        localId: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: cleanTitle,
        category,
        urgency,
        createdAt: new Date().toISOString(),
      };
      const nextQueue = [draft, ...readOfflineQueue()];
      writeOfflineQueue(nextQueue);
      setOfflineQueue(nextQueue);
      setTitle("");
      setHealth("unreachable");
      setNotice("Saved to Offline Intake Queue. It will sync once the API is reachable.");
      setScreen("queue");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResolve(id: number) {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/triage/${id}/resolve`, {
        method: "PATCH",
      });
      if (!res.ok) {
        throw new Error(`Resolve failed (${res.status})`);
      }
      const updated: TriageRecord = await res.json();
      setItems((prev) => prev.map((row) => (row.id === id ? updated : row)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resolve");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: number) {
    setDeletingId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/triage/${id}`, {
        method: "DELETE",
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Delete failed (${res.status})`);
      }
      setItems((prev) => {
        const next = prev.filter((row) => row.id !== id);
        if (selectedId === id) {
          setSelectedId(next[0]?.id ?? null);
        }
        return next;
      });
      setNotice(`Deleted item #${id}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete");
    } finally {
      setDeletingId(null);
    }
  }

  function handleRemoveOffline(localId: string) {
    const nextQueue = offlineQueue.filter((item) => item.localId !== localId);
    writeOfflineQueue(nextQueue);
    setOfflineQueue(nextQueue);
  }

  const stats = useMemo(() => {
    const openCount = items.filter((i) => i.status !== "resolved").length;
    const resolvedCount = items.filter((i) => i.status === "resolved").length;
    const p1Count = items.filter((i) => i.priority === "P1").length;
    return { total: items.length, openCount, resolvedCount, p1Count };
  }, [items]);

  const filteredQueue = useMemo(() => {
    if (queueFilter === "all") return items;
    if (queueFilter === "resolved") {
      return items.filter((i) => i.status === "resolved");
    }
    return items.filter((i) => i.status !== "resolved");
  }, [items, queueFilter]);

  const groupedByRouting = useMemo(() => {
    const map = new Map<string, TriageRecord[]>();
    for (const item of items) {
      const key = item.routing || "Unrouted";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [items]);

  const selectedItem =
    items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  const preview = previewRouting(urgency);

  function openDetail(id: number) {
    setSelectedId(id);
    setScreen("detail");
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col px-4 pb-24 pt-6 space-y-5">
      <header className="flex items-center justify-between gap-3 border-b pb-4">
        <div>
          <h1 className="text-xl font-semibold">YIP 9.0 Triage PWA</h1>
          <p className="text-xs text-neutral-500">
            Unified 5-screen triage &amp; patient flow workspace
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            loadInitial();
            syncOfflineQueue();
          }}
          className="rounded bg-neutral-100 px-3 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-200"
        >
          API: {health}
        </button>
      </header>

      <nav
        aria-label="Primary screens"
        className="grid grid-cols-5 gap-1 rounded-lg border bg-neutral-50 p-1 text-xs font-medium"
      >
        {SCREENS.map((tab) => {
          const active = screen === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setScreen(tab.key)}
              className={`rounded-md py-2 transition ${
                active
                  ? "bg-neutral-900 text-white"
                  : "text-neutral-700 hover:bg-neutral-200/70"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      {offlineQueue.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>
            <strong>{offlineQueue.length}</strong> offline intake item(s) waiting to sync.
          </span>
          <button
            type="button"
            disabled={syncing}
            onClick={syncOfflineQueue}
            className="rounded bg-amber-900 px-2.5 py-1 font-medium text-white disabled:opacity-50"
          >
            {syncing ? "Syncing..." : "Sync Now"}
          </button>
        </div>
      )}

      {notice && (
        <div className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {screen === "overview" && (
        <section className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded border p-3">
              <p className="text-xs text-neutral-500">Total</p>
              <p className="text-2xl font-semibold">{stats.total}</p>
            </div>
            <div className="rounded border p-3">
              <p className="text-xs text-neutral-500">Open</p>
              <p className="text-2xl font-semibold">{stats.openCount}</p>
            </div>
            <div className="rounded border p-3">
              <p className="text-xs text-neutral-500">Resolved</p>
              <p className="text-2xl font-semibold">{stats.resolvedCount}</p>
            </div>
            <div className="rounded border p-3">
              <p className="text-xs text-neutral-500">P1 Urgent</p>
              <p className="text-2xl font-semibold">{stats.p1Count}</p>
            </div>
          </div>

          <div className="rounded border p-4 space-y-3">
            <h2 className="text-sm font-semibold">Quick Actions</h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setScreen("intake")}
                className="rounded bg-black px-4 py-2 text-sm font-medium text-white"
              >
                New Guided Intake
              </button>
              <button
                type="button"
                onClick={() => {
                  setQueueFilter("open");
                  setScreen("queue");
                }}
                className="rounded border px-4 py-2 text-sm font-medium"
              >
                View Open Queue ({stats.openCount})
              </button>
            </div>
          </div>
        </section>
      )}

      {screen === "intake" && (
        <section className="space-y-4">
          <form onSubmit={handleSubmit} className="space-y-4 rounded border p-4">
            <div>
              <label className="mb-1 block text-sm font-medium">
                Issue / Intake Title
              </label>
              <input
                className="w-full rounded border px-3 py-2 text-sm"
                placeholder="e.g., Mentor check-in schedule conflict"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-sm font-medium">Category</label>
                <select
                  className="w-full rounded border px-3 py-2 text-sm"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <option value="operations">operations</option>
                  <option value="onboarding">onboarding</option>
                  <option value="support">support</option>
                  <option value="general">general</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium">Urgency</label>
                <select
                  className="w-full rounded border px-3 py-2 text-sm"
                  value={urgency}
                  onChange={(e) => setUrgency(e.target.value)}
                >
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
              </div>
            </div>

            <div className="rounded bg-neutral-50 p-3 text-xs text-neutral-700 space-y-1">
              <p className="font-medium">
                Predicted Triage: {preview.priority} · {preview.routing}
              </p>
              <p>{preview.nextStep}</p>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {submitting ? "Triaging..." : "Submit Triage"}
            </button>
          </form>
        </section>
      )}
      {screen === "queue" && (
        <section className="space-y-4">
          {offlineQueue.length > 0 && (
            <div className="space-y-2 rounded border border-amber-300 bg-amber-50/70 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-amber-900">
                  Offline Intake Queue ({offlineQueue.length})
                </h3>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={syncOfflineQueue}
                  className="rounded bg-amber-900 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                >
                  {syncing ? "Syncing..." : "Sync All"}
                </button>
              </div>
              <ul className="space-y-2">
                {offlineQueue.map((draft) => (
                  <li
                    key={draft.localId}
                    className="flex items-center justify-between gap-2 rounded border border-amber-200 bg-white p-2.5 text-sm"
                  >
                    <div>
                      <p className="font-medium">{draft.title}</p>
                      <p className="text-xs text-neutral-500">
                        {draft.category} · urgency: {draft.urgency} · queued offline
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveOffline(draft.localId)}
                      className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">
              Queue ({filteredQueue.length})
            </h2>
            <div className="flex gap-1 text-xs">
              {(["open", "resolved", "all"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setQueueFilter(mode)}
                  className={`rounded border px-2.5 py-1 capitalize ${
                    queueFilter === mode
                      ? "bg-neutral-900 text-white border-neutral-900"
                      : "bg-white text-neutral-700"
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {filteredQueue.length === 0 ? (
            <p className="rounded border p-4 text-sm text-neutral-500">
              No items in this filter.
            </p>
          ) : (
            <ul className="space-y-2">
              {filteredQueue.map((item) => (
                <li key={item.id} className="rounded border p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openDetail(item.id)}
                      className="text-left font-medium hover:underline"
                    >
                      {item.title}
                    </button>
                    <span className="shrink-0 rounded bg-neutral-100 px-2 py-0.5 text-xs font-semibold">
                      {item.priority} · {item.routing} · {item.status}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500">
                    {item.category} · urgency: {item.urgency}
                  </p>
                  <p className="text-sm text-neutral-700">{item.next_step}</p>
                  <div className="flex items-center gap-2">
                    {item.status !== "resolved" && (
                      <button
                        type="button"
                        disabled={busyId === item.id || deletingId === item.id}
                        onClick={() => handleResolve(item.id)}
                        className="rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                      >
                        {busyId === item.id ? "Resolving..." : "Resolve"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={deletingId === item.id || busyId === item.id}
                      onClick={() => handleDelete(item.id)}
                      className="rounded border border-red-200 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      {deletingId === item.id ? "Deleting..." : "Delete"}
                    </button>
                    <button
                      type="button"
                      onClick={() => openDetail(item.id)}
                      className="text-xs text-neutral-600 underline"
                    >
                      Inspect
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {screen === "routing" && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Routing &amp; Working Tracks</h2>
          {groupedByRouting.length === 0 ? (
            <p className="rounded border p-4 text-sm text-neutral-500">
              No routed items yet.
            </p>
          ) : (
            groupedByRouting.map(([track, rows]) => (
              <div key={track} className="rounded border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">{track}</h3>
                  <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs">
                    {rows.length}
                  </span>
                </div>
                <ul className="space-y-1 text-sm">
                  {rows.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-center justify-between border-t pt-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => openDetail(row.id)}
                        className="text-left hover:underline"
                      >
                        {row.title}
                      </button>
                      <span className="text-xs text-neutral-500">
                        {row.priority} · {row.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      )}

      {screen === "detail" && (
        <section className="space-y-4">
          {selectedItem ? (
            <div className="rounded border p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">{selectedItem.title}</h2>
                <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-semibold">
                  #{selectedItem.id} · {selectedItem.status}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <div>
                  <dt className="text-xs text-neutral-500">Priority</dt>
                  <dd className="font-medium">{selectedItem.priority}</dd>
                </div>
                <div>
                  <dt className="text-xs text-neutral-500">Urgency</dt>
                  <dd className="font-medium">{selectedItem.urgency}</dd>
                </div>
                <div>
                  <dt className="text-xs text-neutral-500">Category</dt>
                  <dd className="font-medium">{selectedItem.category}</dd>
                </div>
                <div>
                  <dt className="text-xs text-neutral-500">Routing</dt>
                  <dd className="font-medium">{selectedItem.routing}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-neutral-500">Next Step</dt>
                  <dd>{selectedItem.next_step}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-neutral-500">Created At (UTC)</dt>
                  <dd className="text-xs text-neutral-600">
                    {selectedItem.created_at}
                  </dd>
                </div>
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                {selectedItem.status !== "resolved" && (
                  <button
                    type="button"
                    disabled={busyId === selectedItem.id || deletingId === selectedItem.id}
                    onClick={() => handleResolve(selectedItem.id)}
                    className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    {busyId === selectedItem.id ? "Resolving..." : "Mark Resolved"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={deletingId === selectedItem.id || busyId === selectedItem.id}
                  onClick={() => handleDelete(selectedItem.id)}
                  className="rounded border border-red-200 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  {deletingId === selectedItem.id ? "Deleting..." : "Delete Item"}
                </button>
              </div>
            </div>
          ) : (
            <p className="rounded border p-4 text-sm text-neutral-500">
              Select a triage item from Queue or Routing to inspect it.
            </p>
          )}

          <div className="rounded border bg-neutral-50 p-3 text-xs text-neutral-600 space-y-1">
            <p className="font-medium text-neutral-800">PWA &amp; API Diagnostics</p>
            <p>API Base: {API_BASE}</p>
            <p>Manifest: /manifest.webmanifest (id: &quot;/&quot;, purpose: &quot;any&quot;)</p>
          </div>
        </section>
      )}
    </main>
  );
}