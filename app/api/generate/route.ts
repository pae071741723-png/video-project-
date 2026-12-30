import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { saveJob, type JobStatus } from "@/lib/jobs";
import { asRecord, isAuthorized, missingEnvironment, providerFailure } from "@/lib/server";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_BODY_BYTES = 12_000;

function parseGeneratedText(value: unknown): { title: string; narration: string; visualPrompt: string } {
  const root = asRecord(value);
  const candidates = Array.isArray(root.candidates) ? root.candidates : [];
  const candidate = asRecord(candidates[0]);
  const content = asRecord(candidate.content);
  const parts = Array.isArray(content.parts) ? content.parts : [];
  const text = parts.map((part) => asRecord(part).text).find((part) => typeof part === "string");
  if (typeof text !== "string") throw new Error("Gemini returned no generated content.");

  const parsed = asRecord(JSON.parse(text));
  const title = parsed.title;
  const narration = parsed.narration;
  const visualPrompt = parsed.visualPrompt;
  if (
    typeof title !== "string" || !title.trim() || title.length > 120
    || typeof narration !== "string" || !narration.trim() || narration.length > 4000
    || typeof visualPrompt !== "string" || !visualPrompt.trim() || visualPrompt.length > 2000
  ) {
    throw new Error("Gemini returned content in an unexpected format.");
  }
  return { title: title.trim(), narration: narration.trim(), visualPrompt: visualPrompt.trim() };
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function parseHiggsfieldSubmission(value: unknown): { requestId: string; status: JobStatus; videoUrl?: string } {
  const root = asRecord(value);
  const requestId = root.request_id;
  const allowedStatuses: JobStatus[] = ["queued", "in_progress", "completed", "failed", "nsfw", "canceled"];
  const rawStatus = root.status === "cancelled" ? "canceled" : root.status;
  if (
    typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(requestId)
    || typeof rawStatus !== "string" || !allowedStatuses.includes(rawStatus as JobStatus)
  ) {
    throw new Error("Higgsfield returned an unexpected job response.");
  }
  const payload = asRecord(root.payload);
  const video = asRecord(root.video ?? payload.video);
  const directUrl = video.url;
  const videos = root.videos ?? payload.videos;
  const firstVideo = Array.isArray(videos) ? asRecord(videos[0]).url : undefined;
  const videoUrl = typeof directUrl === "string" ? directUrl : firstVideo;
  if (videoUrl !== undefined && (typeof videoUrl !== "string" || !isHttpsUrl(videoUrl))) {
    throw new Error("Higgsfield returned an invalid video URL.");
  }
  return { requestId, status: rawStatus as JobStatus, ...(videoUrl ? { videoUrl } : {}) };
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) return Response.json({ error: "รหัสผ่านแอปไม่ถูกต้อง" }, { status: 401 });

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ error: "อ่านข้อมูลคำขอไม่สำเร็จ" }, { status: 400 });
  }
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    return Response.json({ error: "คำขอมีขนาดใหญ่เกินไป" }, { status: 413 });
  }
  let input: unknown;
  try {
    input = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "รูปแบบคำขอไม่ถูกต้อง" }, { status: 400 });
  }
  const prompt = asRecord(input).prompt;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 2000) {
    return Response.json({ error: "กรุณาใส่หัวข้อวิดีโอไม่เกิน 2,000 ตัวอักษร" }, { status: 400 });
  }

  const missing = missingEnvironment(
    "APP_ACCESS_PASSWORD",
    "GEMINI_API_KEY",
    "GOOGLE_TTS_API_KEY",
    "HIGGSFIELD_KEY_ID",
    "HIGGSFIELD_KEY_SECRET",
    "HIGGSFIELD_MODEL",
  );
  if (missing.length) {
    return Response.json({ error: `ตั้งค่า environment variables ที่ขาดก่อน: ${missing.join(", ")}` }, { status: 503 });
  }

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  if (!/^gemini-[A-Za-z0-9._-]+$/.test(model)) {
    return Response.json({ error: "ค่า GEMINI_MODEL ไม่ถูกต้อง" }, { status: 500 });
  }
  const modelPath = process.env.HIGGSFIELD_MODEL!.trim();
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(modelPath) || modelPath.split("/").some((part) => part === "." || part === "..")) {
    return Response.json({ error: "ค่า HIGGSFIELD_MODEL ไม่ถูกต้อง" }, { status: 500 });
  }

  let stage = "Gemini";
  try {
    const geminiUrl = new URL(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
    geminiUrl.searchParams.set("key", process.env.GEMINI_API_KEY!);
    const geminiResponse = await fetch(geminiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [{
            text: `Create a short video package based on this user idea. Write the narration in Thai. Make the visualPrompt concise English suitable for a text-to-video model. Return JSON only with exactly these string fields: title, narration, visualPrompt. User idea: ${prompt.trim()}`,
          }],
        }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.7, maxOutputTokens: 1200 },
      }),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
    if (!geminiResponse.ok) {
      await geminiResponse.body?.cancel();
      return providerFailure("Gemini", geminiResponse.status);
    }
    const script = parseGeneratedText(await geminiResponse.json());

    stage = "Google Text-to-Speech";
    const ttsUrl = new URL("https://texttospeech.googleapis.com/v1/text:synthesize");
    ttsUrl.searchParams.set("key", process.env.GOOGLE_TTS_API_KEY!);
    const ttsResponse = await fetch(ttsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: { text: script.narration },
        voice: { languageCode: "th-TH", name: "th-TH-Standard-A" },
        audioConfig: { audioEncoding: "MP3" },
      }),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
    if (!ttsResponse.ok) {
      await ttsResponse.body?.cancel();
      return providerFailure("Google Text-to-Speech", ttsResponse.status);
    }
    const tts = asRecord(await ttsResponse.json());
    if (typeof tts.audioContent !== "string" || !tts.audioContent) {
      return Response.json({ error: "Google Text-to-Speech ไม่ได้ส่งไฟล์เสียงกลับมา" }, { status: 502 });
    }

    stage = "Higgsfield";
    const higgsfieldUrl = new URL(`https://api.higgsfield.ai/${modelPath}`);
    const submission = await fetch(higgsfieldUrl, {
      method: "POST",
      headers: {
        Authorization: `Key ${process.env.HIGGSFIELD_KEY_ID}:${process.env.HIGGSFIELD_KEY_SECRET}`,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ prompt: script.visualPrompt }),
      signal: AbortSignal.timeout(90_000),
      redirect: "error",
    });
    if (!submission.ok) {
      await submission.body?.cancel();
      return providerFailure("Higgsfield", submission.status);
    }
    const remoteJob = parseHiggsfieldSubmission(await submission.json());

    try {
      await saveJob({
        requestId: remoteJob.requestId,
        ...script,
        audioContent: tts.audioContent,
        status: remoteJob.status,
        ...(remoteJob.videoUrl ? { videoUrl: remoteJob.videoUrl } : {}),
      });
    } catch {
      return Response.json({
        error: "Higgsfield accepted the job, but the server could not save it. Check Higgsfield request history before retrying.",
        requestId: remoteJob.requestId,
      }, { status: 500 });
    }

    return Response.json({
      generation: {
        requestId: remoteJob.requestId,
        ...script,
        audioContent: tts.audioContent,
        status: remoteJob.status,
        ...(remoteJob.videoUrl ? { videoUrl: remoteJob.videoUrl } : {}),
      },
    });
  } catch {
    return Response.json({
      error: `${stage} returned an invalid response or could not be reached. Check the server configuration and provider request history before retrying.`,
    }, { status: 502 });
  }
}
