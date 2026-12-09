// Copies the three face-api models the staff app uses into public/models (served statically).
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const src = new URL("../node_modules/@vladmandic/face-api/model/", import.meta.url).pathname;
const dst = new URL("../public/models/", import.meta.url).pathname;
const models = ["tiny_face_detector_model", "face_landmark_68_tiny_model", "face_recognition_model"];
if (!existsSync(src)) { console.warn("face-api models not found; skipping"); process.exit(0); }
mkdirSync(dst, { recursive: true });
for (const m of models) for (const ext of ["-weights_manifest.json", ".bin"]) copyFileSync(join(src, m + ext), join(dst, m + ext));
console.log(`face models copied to public/models (${models.length})`);
