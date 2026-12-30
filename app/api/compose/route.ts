import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { isValidRequestId, loadJob, removeJob } from "@/lib/jobs";
import { asRecord, isAuthorized } from "@/lib/server";

export const runtime = "nodejs";
export const maxDuration = 600;

const MAX_VIDEO_BYTES = 150 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const octets = address.split(".").map(Number);
    const [a, b] = octets;
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
    );
  }
  const normalized = address.toLowerCase();
  return isIP(address) === 6
    && normalized !== "::"
    && normalized !== "::1"
    && !normalized.startsWith("::ffff:")
    && !normalized.startsWith("fc")
    && !normalized.startsWith("fd")
    && !normalized.startsWith("fe8")
    && !normalized.startsWith("fe9")
    && !normalized.startsWith("fea")
    && !normalized.startsWith("feb")
    && !normalized.startsWith("ff");
}

async function downloadVideo(videoUrl: string): Promise<Buffer> {
  const url = new URL(videoUrl);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || isIP(url.hostname)) {
    throw new Error("Video URL is not allowed.");
  }
  const addresses = await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("Video host is not public.");
  }

  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Video download failed.");
  }
  const contentType = response.headers.get("content-type")?.split(";")[0].trim() ?? "";
  if (!contentType.startsWith("video/") && contentType !== "application/octet-stream") {
    await response.body.cancel();
    throw new Error("Higgsfield did not return a video file.");
  }
  const advertisedSize = Number(response.headers.get("content-length") ?? 0);
  if (advertisedSize > MAX_VIDEO_BYTES) {
    await response.body.cancel();
    throw new Error("The generated video is larger than the 150 MB limit.");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_VIDEO_BYTES) {
      await reader.cancel();
      throw new Error("The generated video is larger than the 150 MB limit.");
    }
    chunks.push(value);
  }
  const video = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size);
  if (video.length < 12 || video.toString("ascii", 4, 8) !== "ftyp") {
    throw new Error("The generated file is not a valid MP4.");
  }
  return video;
}

function runFfmpeg(videoPath: string, audioPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const childProcess = spawn(/*turbopackIgnore: true*/ process.env.FFMPEG_PATH || "ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-stream_loop", "-1", "-i", videoPath,
      "-i", audioPath,
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart",
      outputPath,
    ], { stdio: ["ignore", "ignore", "pipe"] });

    const timeout = setTimeout(() => childProcess.kill("SIGKILL"), 8 * 60_000);
    childProcess.once("error", () => {
      clearTimeout(timeout);
      reject(new Error("FFmpeg could not be started."));
    });
    childProcess.once("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed with exit code ${code}.`));
    });
  });
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) return Response.json({ error: "รหัสผ่านแอปไม่ถูกต้อง" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "รูปแบบคำขอไม่ถูกต้อง" }, { status: 400 });
  }
  const requestId = asRecord(body).requestId;
  if (typeof requestId !== "string" || !isValidRequestId(requestId)) {
    return Response.json({ error: "รหัสคำขอไม่ถูกต้อง" }, { status: 400 });
  }

  let job;
  try {
    job = await loadJob(requestId);
  } catch {
    return Response.json({ error: "ไม่พบงานนี้ในพื้นที่จัดเก็บของเซิร์ฟเวอร์" }, { status: 404 });
  }
  if (job.status !== "completed" || !job.videoUrl) {
    return Response.json({ error: "วิดีโอยังสร้างไม่เสร็จ" }, { status: 409 });
  }

  const audio = Buffer.from(job.audioContent, "base64");
  if (!audio.length || audio.length > MAX_AUDIO_BYTES) {
    return Response.json({ error: "ไฟล์เสียงไม่ถูกต้องหรือใหญ่เกินไป" }, { status: 500 });
  }

  let temporaryDirectory: string | undefined;
  try {
    const video = await downloadVideo(job.videoUrl);
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "video-project-"));
    const videoPath = path.join(temporaryDirectory, "video.mp4");
    const audioPath = path.join(temporaryDirectory, "narration.mp3");
    const outputPath = path.join(temporaryDirectory, "composed.mp4");
    await Promise.all([
      writeFile(videoPath, video, { mode: 0o600 }),
      writeFile(audioPath, audio, { mode: 0o600 }),
    ]);
    await runFfmpeg(videoPath, audioPath, outputPath);
    if ((await stat(outputPath)).size > 300 * 1024 * 1024) {
      return Response.json({ error: "ไฟล์ MP4 ที่รวมแล้วมีขนาดใหญ่เกิน 300 MB" }, { status: 413 });
    }
    const output = await readFile(outputPath);
    await removeJob(requestId);
    return new Response(new Uint8Array(output), {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Disposition": `attachment; filename="${requestId}.mp4"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return Response.json({ error: "ดาวน์โหลดหรือรวมวิดีโอไม่สำเร็จ ตรวจสอบไฟล์ที่ Higgsfield ส่งกลับและการติดตั้ง FFmpeg" }, { status: 502 });
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
