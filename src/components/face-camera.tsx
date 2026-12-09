"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

/**
 * Front camera + on-device face recognition (face-api, models served from
 * /models). Nothing leaves the phone except what the caller sends: a JPEG
 * selfie and/or the 128-number face descriptor.
 */
export interface Capture { selfie: Blob; descriptor: number[] | null }
export interface FaceCameraHandle { capture(): Promise<Capture | null> }

type FaceApi = typeof import("@vladmandic/face-api");
let apiPromise: Promise<FaceApi> | null = null;

function loadApi(): Promise<FaceApi> {
  apiPromise ??= (async () => {
    const faceapi = (await import("@vladmandic/face-api/dist/face-api.esm.js")) as unknown as FaceApi;
    await (faceapi.tf as unknown as { ready(): Promise<void> }).ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri("/models"),
      faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
    ]);
    return faceapi;
  })();
  return apiPromise;
}

export const FaceCamera = forwardRef<FaceCameraHandle, { withFace: boolean; labels: { starting: string; noCamera: string; ready: string } }>(
  function FaceCamera({ withFace, labels }, ref) {
    const video = useRef<HTMLVideoElement>(null);
    const [state, setState] = useState<"starting" | "ready" | "error">("starting");

    useEffect(() => {
      let stream: MediaStream | null = null;
      let alive = true;
      (async () => {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 640, height: 480 }, audio: false });
          if (!alive || !video.current) return;
          video.current.srcObject = stream;
          await video.current.play();
          if (withFace) await loadApi();
          if (alive) setState("ready");
        } catch {
          if (alive) setState("error");
        }
      })();
      return () => {
        alive = false;
        stream?.getTracks().forEach((t) => t.stop());
      };
    }, [withFace]);

    useImperativeHandle(ref, () => ({
      async capture() {
        const v = video.current;
        if (!v || state !== "ready") return null;
        const canvas = document.createElement("canvas");
        canvas.width = v.videoWidth || 640;
        canvas.height = v.videoHeight || 480;
        canvas.getContext("2d")!.drawImage(v, 0, 0, canvas.width, canvas.height);
        const selfie = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), "image/jpeg", 0.8));
        let descriptor: number[] | null = null;
        if (withFace) {
          const faceapi = await loadApi();
          const det = await faceapi
            .detectSingleFace(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
            .withFaceLandmarks(true)
            .withFaceDescriptor();
          descriptor = det ? Array.from(det.descriptor) : null;
        }
        return { selfie, descriptor };
      },
    }), [state, withFace]);

    return (
      <div className="relative overflow-hidden rounded-lg bg-ink">
        <video ref={video} playsInline muted className="aspect-[4/3] w-full -scale-x-100 object-cover" />
        <div className="absolute inset-x-0 bottom-0 bg-black/50 px-3 py-1 text-center text-xs text-white">
          {state === "starting" ? labels.starting : state === "error" ? labels.noCamera : labels.ready}
        </div>
      </div>
    );
  },
);
