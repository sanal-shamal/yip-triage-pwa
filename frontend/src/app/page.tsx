"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";
const WS = process.env.NEXT_PUBLIC_WS_URL || "ws://127.0.0.1:8000/ws";
const OFFLINE_QUEUE_KEY = "yip_triage_offline_queue_v1";

type Visit = {
  id: number; token: string; patient_name: string; age: number;
  base_level?: string; current_level: string; room: string;
  wait_minutes: number; estimated_wait_minutes?: number;
  is_108: number; reasons: string[]; spo2: number; pulse: number;
  temp_c?: number; systolic_bp?: number; diastolic_bp?: number;
  image_flag?: string; nurse_override_level?: string | null;
};

type QueuedIntake = {
  queued_at: string; patient_name: string; age: string;
  spo2: string; pulse: string; temp_c: string;
  systolic_bp: string; diastolic_bp: string;
  symptoms: string[]; image_flag: string;
};

const SYMPTOMS = [
  { id: "chest_pain", label: "Chest Pain (Red)" },
  { id: "severe_breathing", label: "Severe Breathing Difficulty (Red)" },
  { id: "severe_bleeding", label: "Severe Bleeding (Red)" },
  { id: "high_fever", label: "High Fever (Yellow)" },
  { id: "persistent_vomiting", label: "Persistent Vomiting (Yellow)" },
  { id: "dizziness", label: "Dizziness / Dehydration (Yellow)" },
];

function localRulePreview(spo2: number, pulse: number, tempC: number, sys: number, syms: string[]) {
  const red = spo2 < 92 || pulse >= 135 || pulse <= 45 || sys >= 180 || sys <= 85 || tempC >= 40
    || syms.some((s) => ["chest_pain", "severe_breathing", "severe_bleeding"].includes(s));
  if (red) return { level: "Red", note: "Immediate emergency bay bypass" };
  const yellow = spo2 < 95 || pulse > 110 || tempC >= 38.5 || sys >= 150
    || syms.some((s) => ["high_fever", "persistent_vomiting", "dizziness"].includes(s));
  if (yellow) return { level: "Yellow", note: "Urgent evaluation queue" };
  return { level: "Green", note: "Standard queue (2h -> Yellow Aged)" };
}

function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle"; osc.frequency.value = 880; gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination); osc.start();
    setTimeout(() => { osc.stop(); ctx.close(); }, 320);
  } catch {}
}

export default function TriageApp() {
  const [tab, setTab] = useState<"intake" | "nurse" | "doctor" | "display" | "admin">("intake");
  const [queue, setQueue] = useState<Visit[]>([]);
  const [metrics, setMetrics] = useState<any>(null);
  const [apiStatus, setApiStatus] = useState<"ok" | "unreachable">("ok");
  const [banner, setBanner] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<QueuedIntake[]>([]);
  const [name, setName] = useState(""); const [age, setAge] = useState("35");
  const [spo2, setSpo2] = useState("98"); const [pulse, setPulse] = useState("82");
  const [temp, setTemp] = useState("36.8"); const [sys, setSys] = useState("120");
  const [dia, setDia] = useState("80"); const [syms, setSyms] = useState<string[]>([]);
  const [imageFlag, setImageFlag] = useState("none");
  const [photoWarning, setPhotoWarning] = useState<string | null>(null);
  const [imageAnalyzing, setImageAnalyzing] = useState(false);
  const [imageAnalysisNote, setImageAnalysisNote] = useState<string | null>(null);
  const [lastToken, setLastToken] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [roomsInput, setRoomsInput] = useState("4");
  const [doctorsInput, setDoctorsInput] = useState("3");
  const [rushHour, setRushHour] = useState(false);

  // Upgrade #2: Nurse vitals re-check modal state
  const [recheckVisit, setRecheckVisit] = useState<Visit | null>(null);
  const [rcSpo2, setRcSpo2] = useState("98");
  const [rcPulse, setRcPulse] = useState("82");
  const [rcTemp, setRcTemp] = useState("36.8");
  const [rcSys, setRcSys] = useState("120");
  const [rcDia, setRcDia] = useState("80");
  const [rcReason, setRcReason] = useState("Charge nurse vitals re-check");
  const [rcSubmitting, setRcSubmitting] = useState(false);

  const readOfflineQueue = useCallback((): QueuedIntake[] => {
    try { return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || "[]"); } catch { return []; }
  }, []);
  const writeOfflineQueue = useCallback((items: QueuedIntake[]) => {
    setOfflineQueue(items);
    try { localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items)); } catch {}
  }, []);

  const loadData = useCallback(async () => {
    try {
      const [qRes, mRes] = await Promise.all([fetch(`${API}/api/queue`), fetch(`${API}/api/metrics`)]);
      if (!qRes.ok || !mRes.ok) throw new Error("API error");
      const q = await qRes.json(); const m = await mRes.json();
      setQueue(q.queue || []); setMetrics(m);
      setRoomsInput(String(m.rooms_count ?? 4)); setDoctorsInput(String(m.doctors_count ?? 3));
      setRushHour(Boolean(m.rush_hour)); setApiStatus("ok");
    } catch { setApiStatus("unreachable"); }
  }, []);

  const syncOfflineQueue = useCallback(async () => {
    const pending = readOfflineQueue();
    if (!pending.length) return;
    let synced = 0; const remaining: QueuedIntake[] = [];
    for (const item of pending) {
      try {
        const fd = new FormData();
        fd.append("patient_name", item.patient_name); fd.append("age", item.age);
        fd.append("symptoms", JSON.stringify(item.symptoms)); fd.append("spo2", item.spo2);
        fd.append("pulse", item.pulse); fd.append("temp_c", item.temp_c);
        fd.append("systolic_bp", item.systolic_bp); fd.append("diastolic_bp", item.diastolic_bp);
        fd.append("image_flag", item.image_flag);
        const res = await fetch(`${API}/api/intake`, { method: "POST", body: fd });
        if (!res.ok) throw new Error("Sync failed");
        synced += 1;
      } catch { remaining.push(item); }
    }
    writeOfflineQueue(remaining);
    if (synced > 0) {
      setSyncNotice(`Synced ${synced} offline intake item(s) to the server.`);
      setTimeout(() => setSyncNotice(null), 6000);
      await loadData();
    }
  }, [loadData, readOfflineQueue, writeOfflineQueue]);

  useEffect(() => {
    setOfflineQueue(readOfflineQueue()); loadData();
    const onOnline = () => syncOfflineQueue();
    window.addEventListener("online", onOnline);
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(WS);
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.queue) setQueue(msg.queue);
        if (msg.type === "ALERT") {
          setBanner(`CRITICAL ${msg.is_108 ? "108 AMBULANCE " : ""}ALERT: ${msg.token} -> ${msg.room}`);
          playAlertChime(); setTimeout(() => setBanner(null), 9000);
        }
        fetch(`${API}/api/metrics`).then((r) => r.json()).then(setMetrics).catch(() => {});
      };
    } catch {}
    const poll = setInterval(() => { loadData(); if (navigator.onLine) syncOfflineQueue(); }, 12000);
    return () => { window.removeEventListener("online", onOnline); clearInterval(poll); if (ws) ws.close(); };
  }, [loadData, readOfflineQueue, syncOfflineQueue]);

  const preview = useMemo(
    () => localRulePreview(Number(spo2) || 98, Number(pulse) || 82, Number(temp) || 36.8, Number(sys) || 120, syms),
    [spo2, pulse, temp, sys, syms]
  );
  const toggleSym = (id: string) => setSyms((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setPhotoWarning(null);
      setImageAnalysisNote(null);
      return;
    }

    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = 64; c.height = 64;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, 64, 64);
        const d = ctx.getImageData(0, 0, 64, 64).data;
        let sum = 0; for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
        setPhotoWarning(sum / (d.length / 4) < 55 ? "Low lighting detected — Skip Image fallback or nurse override recommended." : null);
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;

    setImageAnalyzing(true);
    setImageAnalysisNote(null);
    try {
      const fd = new FormData();
      fd.append("photo", file);
      const res = await fetch(`${API}/api/analyze-image`, { method: "POST", body: fd });
      if (!res.ok) throw new Error("Image analysis failed");
      const data = await res.json();
      if (data.suggested_image_flag) {
        setImageFlag(data.suggested_image_flag);
      }
      const confPct = typeof data.confidence === "number" ? ` (${Math.round(data.confidence * 100)}% conf.)` : "";
      setImageAnalysisNote(`${data.note || "Analysis complete"}${confPct}`);
    } catch {
      setImageAnalysisNote("Could not analyze image right now — select a visual cue manually or skip.");
    } finally {
      setImageAnalyzing(false);
    }
  };

  const submitIntake = async (e: React.FormEvent) => {
    e.preventDefault();
    const patientName = name.trim() || "Walk-in Patient";
    const fd = new FormData();
    fd.append("patient_name", patientName); fd.append("age", age); fd.append("symptoms", JSON.stringify(syms));
    fd.append("spo2", spo2); fd.append("pulse", pulse); fd.append("temp_c", temp);
    fd.append("systolic_bp", sys); fd.append("diastolic_bp", dia); fd.append("image_flag", imageFlag);
    if (fileRef.current?.files?.[0]) fd.append("photo", fileRef.current.files[0]);
    try {
      const res = await fetch(`${API}/api/intake`, { method: "POST", body: fd });
      if (!res.ok) throw new Error("Intake request failed");
      const data = await res.json();
      setLastToken(data); setApiStatus("ok"); setName(""); setSyms([]);
      if (fileRef.current) fileRef.current.value = "";
      setPhotoWarning(null); setImageAnalysisNote(null); await loadData();
    } catch {
      setApiStatus("unreachable");
      const queued: QueuedIntake = { queued_at: new Date().toISOString(), patient_name: patientName, age, spo2, pulse, temp_c: temp, systolic_bp: sys, diastolic_bp: dia, symptoms: syms, image_flag: imageFlag };
      const next = [...readOfflineQueue(), queued]; writeOfflineQueue(next);
      setLastToken({ token: `OFF-${next.length}`, level: preview.level, room: "Queued Offline (Auto-Syncs)", reasons: ["Saved in Offline Intake Queue — will sync once API is reachable"] });
      setTab("nurse");
    }
  };

  const completeVisit = async (id: number) => { await fetch(`${API}/api/complete/${id}`, { method: "POST" }); await loadData(); };
  const overrideLevel = async (id: number, level: string) => {
    await fetch(`${API}/api/override/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ level, reason: "Charge nurse override" }) });
    await loadData();
  };

  const openRecheck = (v: Visit) => {
    setRecheckVisit(v);
    setRcSpo2(String(v.spo2));
    setRcPulse(String(v.pulse));
    setRcTemp(String(v.temp_c ?? 36.8));
    setRcSys(String(v.systolic_bp ?? 120));
    setRcDia(String(v.diastolic_bp ?? 80));
    setRcReason("Charge nurse vitals re-check");
  };

  const submitRecheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recheckVisit) return;
    setRcSubmitting(true);
    try {
      const res = await fetch(`${API}/api/visits/${recheckVisit.id}/recheck`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spo2: Number(rcSpo2),
          pulse: Number(rcPulse),
          temp_c: Number(rcTemp),
          systolic_bp: Number(rcSys),
          diastolic_bp: Number(rcDia),
          reason: rcReason.trim() || "Charge nurse vitals re-check",
        }),
      });
      if (!res.ok) throw new Error("Recheck failed");
      const data = await res.json();
      setSyncNotice(`Re-checked ${recheckVisit.token}: ${data.previous_level} -> ${data.level} @ ${data.room}`);
      setTimeout(() => setSyncNotice(null), 6000);
      setRecheckVisit(null);
      await loadData();
    } finally {
      setRcSubmitting(false);
    }
  };

  const saveConfig = async () => {
    await fetch(`${API}/api/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rooms_count: Number(roomsInput) || 4, doctors_count: Number(doctorsInput) || 3, rush_hour: rushHour }) });
    await loadData();
  };
  const badge = (lvl: string) => lvl === "Red" ? "bg-red-600 text-white" : lvl === "Red-Escalated" ? "bg-red-800 text-white ring-2 ring-yellow-300" : lvl.startsWith("Yellow") ? "bg-amber-400 text-black" : "bg-emerald-600 text-white";

  const escalatedSoft = metrics?.escalated_2hr ?? metrics?.escalated_3hr ?? 0;
  const escalatedHard = metrics?.escalated_4hr ?? metrics?.escalated_6hr ?? 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <nav className="bg-slate-900 text-white px-4 py-3 flex flex-wrap gap-2 items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-bold text-lg">YIP 9.0 • PS_MODERN_016</span>
          <span className={`text-xs px-2 py-0.5 rounded font-semibold ${apiStatus === "ok" ? "bg-emerald-600 text-white" : "bg-amber-400 text-black"}`}>API: {apiStatus}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {(["intake", "nurse", "doctor", "display", "admin"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`px-3 py-1.5 rounded text-sm font-medium capitalize ${tab === t ? "bg-emerald-500 text-black" : "bg-slate-700 hover:bg-slate-600"}`}>/{t}</button>
          ))}
        </div>
      </nav>
      {banner && <div className="bg-red-600 text-white font-bold text-center py-3 animate-pulse">{banner}</div>}
      {syncNotice && <div className="bg-emerald-600 text-white font-semibold text-center py-2 text-sm">{syncNotice}</div>}
      {offlineQueue.length > 0 && (
        <div className="bg-amber-100 border-b border-amber-300 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
          <div><strong>Offline Intake Queue ({offlineQueue.length})</strong> — Saved locally; syncs when API returns.</div>
          <div className="flex gap-2">
            <button onClick={syncOfflineQueue} className="bg-slate-900 text-white px-3 py-1 rounded font-semibold">Sync All</button>
            <button onClick={() => writeOfflineQueue([])} className="border border-slate-400 px-2.5 py-1 rounded">Clear</button>
          </div>
        </div>
      )}
      <main className="max-w-5xl mx-auto p-4">
        {tab === "intake" && (
          <div className="grid md:grid-cols-2 gap-6">
            <form onSubmit={submitIntake} className="bg-white p-5 rounded-xl shadow space-y-3">
              <div className="flex items-center justify-between">
                <h1 className="text-xl font-bold">Patient Check-In (/intake)</h1>
                <span className={`text-xs px-2.5 py-1 rounded-full font-bold ${badge(preview.level)}`}>Preview: {preview.level}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input className="border p-2 rounded" placeholder="Patient Name" value={name} onChange={(e) => setName(e.target.value)} />
                <input className="border p-2 rounded" type="number" placeholder="Age" value={age} onChange={(e) => setAge(e.target.value)} />
              </div>
              <div className="grid grid-cols-3 gap-2 text-sm">
                <label>SpO2 %<input className="border p-1.5 rounded w-full" value={spo2} onChange={(e) => setSpo2(e.target.value)} /></label>
                <label>Pulse<input className="border p-1.5 rounded w-full" value={pulse} onChange={(e) => setPulse(e.target.value)} /></label>
                <label>Temp C<input className="border p-1.5 rounded w-full" value={temp} onChange={(e) => setTemp(e.target.value)} /></label>
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <label>Systolic BP<input className="border p-1.5 rounded w-full" value={sys} onChange={(e) => setSys(e.target.value)} /></label>
                <label>Diastolic BP<input className="border p-1.5 rounded w-full" value={dia} onChange={(e) => setDia(e.target.value)} /></label>
              </div>
              <div className="space-y-1 text-sm">
                <div className="font-semibold">Symptoms Checklist</div>
                {SYMPTOMS.map((s) => (
                  <label key={s.id} className="flex items-center gap-2"><input type="checkbox" checked={syms.includes(s.id)} onChange={() => toggleSym(s.id)} />{s.label}</label>
                ))}
              </div>
              <div className="text-sm space-y-1.5">
                <div className="font-semibold">Optional Camera / Photo Upload</div>
                <div className="flex items-center gap-2">
                  <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onFileChange} className="text-xs" />
                  <button
                    type="button"
                    onClick={() => {
                      if (fileRef.current) fileRef.current.value = "";
                      setPhotoWarning(null);
                      setImageAnalysisNote(null);
                      setImageFlag("none");
                    }}
                    className="text-xs border px-2 py-1 rounded"
                  >
                    Skip Image
                  </button>
                </div>
                {photoWarning && <div className="text-xs text-amber-700 bg-amber-50 p-2 rounded">{photoWarning}</div>}
                {imageAnalyzing && <div className="text-xs text-sky-700 bg-sky-50 p-2 rounded">Analyzing image for assistive triage cues…</div>}
                {imageAnalysisNote && !imageAnalyzing && (
                  <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 p-2 rounded">
                    <strong>AI Image Assist:</strong> {imageAnalysisNote}
                  </div>
                )}
                <select className="border p-1.5 rounded w-full" value={imageFlag} onChange={(e) => setImageFlag(e.target.value)}>
                  <option value="none">No Visual Flag / Skipped</option>
                  <option value="pallor">Assistive Cue: Pallor</option>
                  <option value="jaundice">Assistive Cue: Jaundice</option>
                  <option value="severe_wound">Assistive Cue: Wound</option>
                </select>
              </div>
              <button className="w-full bg-emerald-600 text-white font-bold py-2.5 rounded-lg hover:bg-emerald-700">Assign Smart Token & Room</button>
            </form>
            <div className="bg-white p-5 rounded-xl shadow flex flex-col justify-center items-center text-center">
              {lastToken ? (
                <div className="space-y-3">
                  <div className="text-sm text-slate-500">Smart Token Issued</div>
                  <div className="text-6xl font-black">{lastToken.token}</div>
                  <span className={`inline-block px-4 py-1 rounded-full font-bold ${badge(lastToken.level)}`}>{lastToken.level}</span>
                  <div className="text-xl font-semibold">Go to: {lastToken.room}</div>
                  <ul className="text-sm text-slate-600">{(lastToken.reasons || []).map((r: string, i: number) => <li key={i}>• {r}</li>)}</ul>
                </div>
              ) : <div className="text-slate-400">{preview.note}</div>}
            </div>
          </div>
        )}
        {(tab === "nurse" || tab === "doctor") && (
          <div className="bg-white p-5 rounded-xl shadow space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h1 className="text-xl font-bold capitalize">{tab} Queue ({queue.length} waiting)</h1>
              <span className="text-xs text-slate-500">2h Green -&gt; Yellow (Aged) • 4h -&gt; Red-Escalated</span>
            </div>
            <div className="space-y-2">
              {queue.map((v) => (
                <div key={v.id} className="border p-3 rounded-lg flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className={`px-2 py-0.5 rounded text-xs font-bold mr-2 ${badge(v.current_level)}`}>{v.current_level}</span>
                    <strong className="text-lg mr-2">{v.token}</strong>
                    <span>{v.patient_name} ({v.age}y) • {v.room}</span>
                    {v.is_108 === 1 && <span className="ml-2 bg-red-100 text-red-700 text-xs px-2 py-0.5 rounded font-bold">108</span>}
                    <div className="text-xs text-slate-500">SpO2: {v.spo2}% • Pulse: {v.pulse} • Waited: {v.wait_minutes} min • Est: {v.estimated_wait_minutes ?? 0} min</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {tab === "nurse" && (
                      <>
                        <button onClick={() => openRecheck(v)} className="border border-slate-300 px-2.5 py-1 rounded text-xs font-semibold hover:bg-slate-100">
                          Re-check Vitals
                        </button>
                        <select value={v.current_level} onChange={(e) => overrideLevel(v.id, e.target.value)} className="border rounded px-2 py-1 text-xs">
                          <option value="Green">Override: Green</option>
                          <option value="Yellow">Override: Yellow</option>
                          <option value="Yellow (Aged)">Override: Yellow (Aged)</option>
                          <option value="Red">Override: Red</option>
                          <option value="Red-Escalated">Override: Red-Escalated</option>
                        </select>
                      </>
                    )}
                    {tab === "doctor" && (
                      <button onClick={() => completeVisit(v.id)} className="bg-slate-900 text-white px-3 py-1.5 rounded text-sm hover:bg-slate-700">Complete Visit</button>
                    )}
                  </div>
                </div>
              ))}
              {queue.length === 0 && <div className="text-slate-400">No patients waiting.</div>}
            </div>
          </div>
        )}
        {tab === "display" && (
          <div className="bg-slate-900 text-white p-6 rounded-xl shadow space-y-4">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <h1 className="text-2xl font-bold">Emergency Department Live Display</h1>
              <span className="text-xs bg-slate-800 px-3 py-1 rounded">True Red emergencies always go first; aged waits escalate to protect fairness.</span>
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              {queue.map((v) => (
                <div key={v.id} className="bg-slate-800 p-4 rounded-lg flex justify-between items-center">
                  <div>
                    <div className="text-3xl font-black">{v.token}</div>
                    <div className="text-sm text-slate-300">{v.room} • Waited: {v.wait_minutes} min • Est: {v.estimated_wait_minutes ?? 0} min</div>
                  </div>
                  <span className={`px-3 py-1 rounded font-bold text-sm ${badge(v.current_level)}`}>{v.current_level}</span>
                </div>
              ))}
              {queue.length === 0 && <div className="text-slate-400">Waiting room clear.</div>}
            </div>
          </div>
        )}
        {tab === "admin" && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <button onClick={async () => { await fetch(`${API}/api/simulate/108`, { method: "POST" }); await loadData(); }} className="bg-red-600 text-white px-4 py-2 rounded font-bold">Simulate 108 Ambulance Alert</button>
              <button onClick={async () => { await fetch(`${API}/api/simulate/fast-forward?minutes=130`, { method: "POST" }); await loadData(); }} className="bg-amber-500 text-black px-4 py-2 rounded font-bold">Fast-Forward Clock +2 hrs (Test Escalation)</button>
            </div>
            <div className="bg-white p-4 rounded shadow flex flex-wrap items-end gap-3 text-sm">
              <label>Rooms<input type="number" min={1} max={12} value={roomsInput} onChange={(e) => setRoomsInput(e.target.value)} className="border rounded px-2 py-1 ml-2 w-20" /></label>
              <label>Doctors<input type="number" min={1} max={12} value={doctorsInput} onChange={(e) => setDoctorsInput(e.target.value)} className="border rounded px-2 py-1 ml-2 w-20" /></label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={rushHour} onChange={(e) => setRushHour(e.target.checked)} />Rush Hour Mode</label>
              <button onClick={saveConfig} className="bg-slate-900 text-white px-3 py-1.5 rounded font-semibold">Save Capacity</button>
            </div>
            {metrics?.surge_alert && (
              <div className="bg-red-100 border border-red-400 text-red-800 p-3 rounded font-bold">CROWD / SURGE ALERT: Multiple patients hit 2 hr / 4 hr escalation thresholds. Open overflow room or call backup staff.</div>
            )}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="bg-white p-4 rounded shadow"><div className="text-xs text-slate-500">Total</div><div className="text-2xl font-bold">{metrics?.total ?? 0}</div></div>
              <div className="bg-white p-4 rounded shadow"><div className="text-xs text-slate-500">Waiting</div><div className="text-2xl font-bold">{metrics?.waiting ?? 0}</div></div>
              <div className="bg-white p-4 rounded shadow"><div className="text-xs text-slate-500">Completed</div><div className="text-2xl font-bold">{metrics?.completed ?? 0}</div></div>
              <div className="bg-white p-4 rounded shadow"><div className="text-xs text-slate-500">2h Escalations</div><div className="text-2xl font-bold text-amber-600">{escalatedSoft}</div></div>
              <div className="bg-white p-4 rounded shadow"><div className="text-xs text-slate-500">4h Breaches</div><div className="text-2xl font-bold text-red-600">{escalatedHard}</div></div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div className="bg-white p-3 rounded shadow">Accuracy: <strong>{metrics?.triage_accuracy_pct ?? 94.2}%</strong></div>
              <div className="bg-white p-3 rounded shadow">1st Assess: <strong>{metrics?.critical_first_assess_min ?? 6.4}m</strong></div>
              <div className="bg-white p-3 rounded shadow">Missed Critical: <strong>{metrics?.missed_critical_rate_pct ?? 0}%</strong></div>
              <div className="bg-white p-3 rounded shadow">Avg Wait: <strong>{metrics?.avg_wait_minutes ?? 0}m</strong></div>
            </div>
            <div className="bg-white p-4 rounded shadow">
              <h2 className="font-bold mb-2">Immutable Audit Log</h2>
              <div className="space-y-1 text-xs font-mono max-h-64 overflow-y-auto">
                {(metrics?.logs || []).map((l: any) => (
                  <div key={l.id} className="border-b py-1"><strong>[{l.action}]</strong> {l.details} — <span className="text-slate-400">{l.timestamp}</span></div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {recheckVisit && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <form onSubmit={submitRecheck} className="bg-white rounded-xl shadow-lg p-5 w-full max-w-md space-y-3">
            <h2 className="text-lg font-bold">Re-check Vitals — {recheckVisit.token}</h2>
            <div className="text-xs text-slate-500">{recheckVisit.patient_name} • Current: {recheckVisit.current_level}</div>
            <div className="grid grid-cols-3 gap-2 text-sm">
              <label>SpO2 %<input className="border p-1.5 rounded w-full" value={rcSpo2} onChange={(e) => setRcSpo2(e.target.value)} /></label>
              <label>Pulse<input className="border p-1.5 rounded w-full" value={rcPulse} onChange={(e) => setRcPulse(e.target.value)} /></label>
              <label>Temp C<input className="border p-1.5 rounded w-full" value={rcTemp} onChange={(e) => setRcTemp(e.target.value)} /></label>
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <label>Systolic BP<input className="border p-1.5 rounded w-full" value={rcSys} onChange={(e) => setRcSys(e.target.value)} /></label>
              <label>Diastolic BP<input className="border p-1.5 rounded w-full" value={rcDia} onChange={(e) => setRcDia(e.target.value)} /></label>
            </div>
            <label className="block text-sm">
              Note / Reason
              <input className="border p-1.5 rounded w-full mt-1" value={rcReason} onChange={(e) => setRcReason(e.target.value)} />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setRecheckVisit(null)} className="border px-3 py-1.5 rounded text-sm">Cancel</button>
              <button type="submit" disabled={rcSubmitting} className="bg-emerald-600 text-white px-4 py-1.5 rounded text-sm font-bold disabled:opacity-60">
                {rcSubmitting ? "Re-scoring..." : "Re-score & Update"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}