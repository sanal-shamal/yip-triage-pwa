"use client";

import { useEffect, useState } from "react";

export default function HomePage() {
  const [apiStatus, setApiStatus] = useState<string>("Checking...");

  useEffect(() => {
    fetch("http://127.0.0.1:8000/health")
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((data) => setApiStatus(data.status ?? "ok"))
      .catch(() => setApiStatus("offline"));
  }, []);

  return (
    <main className="min-h-screen p-8 font-sans">
      <h1 className="text-2xl font-semibold">YIP 9.0 Triage &amp; Patient Flow PWA</h1>
      <p className="mt-3 text-sm">
        Backend health: <strong>{apiStatus}</strong>
      </p>
    </main>
  );
}
