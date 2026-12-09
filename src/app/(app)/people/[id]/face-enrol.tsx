"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FaceCamera, type FaceCameraHandle } from "@/components/face-camera";

type L = Record<"start" | "capture" | "consent" | "saving" | "done" | "remove" | "noFace" | "error" | "starting" | "noCamera" | "ready" | "samples", string>;

/** HR takes three pictures with the employee present; only the averaged numbers are kept. */
export function FaceEnrol({ employeeId, enrolled, labels }: { employeeId: number; enrolled: boolean; labels: L }) {
  const cam = useRef<FaceCameraHandle>(null);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [samples, setSamples] = useState<number[][]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function take() {
    setBusy(true); setMsg("");
    const c = await cam.current?.capture();
    setBusy(false);
    if (!c?.descriptor) { setMsg(labels.noFace); return; }
    const next = [...samples, c.descriptor];
    setSamples(next);
    if (next.length >= 3) {
      setBusy(true); setMsg(labels.saving);
      const r = await fetch("/api/face/enrol", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ employeeId, samples: next, consent }) });
      setBusy(false);
      const j = await r.json().catch(() => ({}));
      if (r.ok) { setMsg(labels.done); setOpen(false); setSamples([]); router.refresh(); }
      else { setMsg(`${labels.error} (${j.error ?? r.status})`); setSamples([]); }
    }
  }

  async function remove() {
    await fetch(`/api/face/enrol?employeeId=${employeeId}`, { method: "DELETE" });
    router.refresh();
  }

  if (!open) return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => setOpen(true)} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink">{labels.start}</button>
      {enrolled && <button type="button" onClick={remove} className="rounded-md border border-rule px-3 py-1.5 text-sm">{labels.remove}</button>}
      {msg && <span className="text-sm">{msg}</span>}
    </div>
  );
  return (
    <div className="space-y-3">
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" />{labels.consent}</label>
      {consent && (<>
        <div className="max-w-sm overflow-hidden rounded-lg"><FaceCamera ref={cam} withFace labels={{ starting: labels.starting, noCamera: labels.noCamera, ready: labels.ready }} /></div>
        <div className="flex items-center gap-3">
          <button type="button" disabled={busy} onClick={take} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50">{labels.capture}</button>
          <span className="num text-sm">{labels.samples.replace("{n}", String(samples.length))}</span>
        </div>
      </>)}
      {msg && <p className="text-sm">{msg}</p>}
    </div>
  );
}
