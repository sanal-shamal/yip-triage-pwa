"use client";

import { FormEvent, useEffect, useState } from "react";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "");

type TriageRecord = {
  id: number;
  title: string;
  category: string;
  urgency: string;
  priority: string;
  routing: string;
  next_step: string;
  status: string;
  created_at: string;
};

export default function HomePage() {
  const [health, setHealth] = useState<string>("checking...");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("operations");
  const [urgency, setUrgency] = useState("medium");
  const [items, setItems] = useState<TriageRecord[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadInitial() {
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
        setItems(await listRes.json());
      }
    } catch {
      setHealth("unreachable");
    }
  }

  useEffect(() => {
    loadInitial();
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, category, urgency }),
      });
      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }
      const created: TriageRecord = await res.json();
      setItems((prev) => [created, ...prev]);
      setTitle("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResolve(id: number) {
    setBusyId(id);
    setError(null);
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

  return (
    <main className="mx-auto max-w-2xl p-6 space-y-6">
      <header className="flex items-center justify-between border-b pb-4">
        <div>
          <h1 className="text-2xl font-semibold">YIP 9.0 Triage</h1>
          <p className="text-sm text-neutral-500">Guided intake &amp; routing</p>
        </div>
        <span className="rounded bg-neutral-100 px-3 py-1 text-sm text-neutral-800">
          Backend health: {health}
        </span>
      </header>

      <form onSubmit={handleSubmit} className="space-y-4 rounded border p-4">
        <div>
          <label className="block text-sm font-medium mb-1">Issue / Intake Title</label>
          <input
            className="w-full rounded border px-3 py-2 text-neutral-900"
            placeholder="e.g., Mentor check-in schedule conflict"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium mb-1">Category</label>
            <select
              className="w-full rounded border px-3 py-2 text-neutral-900"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="operations">Operations</option>
              <option value="onboarding">Onboarding</option>
              <option value="support">Support</option>
              <option value="general">General</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Urgency</label>
            <select
              className="w-full rounded border px-3 py-2 text-neutral-900"
              value={urgency}
              onChange={(e) => setUrgency(e.target.value)}
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </div>
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Triaging..." : "Submit Triage"}
        </button>
      </form>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">Queue ({items.length})</h2>
        {items.length === 0 ? (
          <p className="text-sm text-neutral-500">No items triaged yet.</p>
        ) : (
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.id} className="rounded border p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{item.title}</span>
                  <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-semibold text-neutral-900">
                    {item.priority} · {item.routing} · {item.status}
                  </span>
                </div>
                <p className="text-xs text-neutral-500">
                  {item.category} · urgency: {item.urgency}
                </p>
                <p className="text-sm">{item.next_step}</p>
                {item.status !== "resolved" && (
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => handleResolve(item.id)}
                    className="rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                  >
                    {busyId === item.id ? "Resolving..." : "Resolve"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}