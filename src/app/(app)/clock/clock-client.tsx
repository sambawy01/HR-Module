"use client";

import { useRef, useState } from "react";
import { FaceCamera, type FaceCameraHandle } from "@/components/face-camera";

export interface ClockLabels {
  checkIn: string; checkOut: string; locating: string; sending: string; starting: string; noCamera: string; ready: string;
  accepted: string; flagged: string; rejected: string; noLocation: string; failed: string;
}

export function ClockClient({ needSelfie, withFace, labels, flagLabels }: {
  needSelfie: boolean; withFace: boolean; labels: ClockLabels; flagLabels: Record<string, string>;
}) {
  const cam = useRef<FaceCameraHandle>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ verdict: string; flags: string[]; at?: string } | null>(null);

  function locate(): Promise<GeolocationPosition | null> {
    return new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(res, () => res(null), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    });
  }

  async function punch(direction: "in" | "out") {
    setResult(null);
    setBusy(labels.locating);
    const pos = await locate();
    setBusy(labels.sending);
    const fd = new FormData();
    fd.set("direction", direction);
    if (pos) {
      fd.set("latitude", String(pos.coords.latitude));
      fd.set("longitude", String(pos.coords.longitude));
      fd.set("accuracy", String(Math.round(pos.coords.accuracy)));
    }
    if (needSelfie || withFace) {
      const shot = await cam.current?.capture();
      if (shot) {
        fd.set("selfie", new File([shot.selfie], "selfie.jpg", { type: "image/jpeg" }));
        if (shot.descriptor) fd.set("descriptor", JSON.stringify(shot.descriptor));
      }
    }
    try {
      const r = await fetch("/api/punch", { method: "POST", body: fd });
      const j = await r.json();
      setResult(r.ok || j.verdict ? j : { verdict: "rejected", flags: [j.error ?? "failed"] });
      if (j.verdict !== "rejected") setTimeout(() => location.reload(), 2500);
    } catch {
      setResult({ verdict: "rejected", flags: ["failed"] });
    } finally {
      setBusy(null);
    }
  }

  const tone = result?.verdict === "accepted" ? "bg-good-wash text-good" : result?.verdict === "flagged" ? "bg-warn-wash text-warn" : "bg-bad-wash text-bad";
  return (
    <div className="space-y-4">
      {(needSelfie || withFace) && (
        <FaceCamera ref={cam} withFace={withFace} labels={{ starting: labels.starting, noCamera: labels.noCamera, ready: labels.ready }} />
      )}
      <div className="grid grid-cols-2 gap-3">
        <button disabled={!!busy} onClick={() => punch("in")} className="rounded-lg bg-good py-4 text-lg font-semibold text-white disabled:opacity-50">
          {labels.checkIn}
        </button>
        <button disabled={!!busy} onClick={() => punch("out")} className="rounded-lg bg-accent py-4 text-lg font-semibold text-white disabled:opacity-50">
          {labels.checkOut}
        </button>
      </div>
      {busy && <p className="text-center text-ink-2" role="status">{busy}</p>}
      {result && (
        <div role="status" className={`rounded-md px-4 py-3 ${tone}`}>
          <div className="font-semibold">{labels[result.verdict as "accepted" | "flagged" | "rejected"] ?? labels.failed}</div>
          {result.flags.length > 0 && <ul className="mt-1 list-disc ps-5 text-sm">{result.flags.map((f) => <li key={f}>{flagLabels[f] ?? f}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}
