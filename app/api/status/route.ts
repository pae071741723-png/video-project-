import { NextRequest } from "next/server";
import { isValidRequestId, loadJob, saveJob } from "@/lib/jobs";
import { asRecord, isAuthorized, missingEnvironment, providerFailure } from "@/lib/server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) return Response.json({ error: "รหัสผ่านแอปไม่ถูกต้อง" }, { status: 401 });

  const requestId = request.nextUrl.searchParams.get("requestId") ?? "";
  if (!isValidRequestId(requestId)) return Response.json({ error: "รหัสคำขอไม่ถูกต้อง" }, { status: 400 });

  const missing = missingEnvironment("HIGGSFIELD_KEY_ID", "HIGGSFIELD_KEY_SECRET");
  if (missing.length) return Response.json({ error: `ตั้งค่า ${missing.join(", ")} ก่อน` }, { status: 503 });

  let job;
  try {
    job = await loadJob(requestId);
  } catch {
    return Response.json({ error: "ไม่พบงานนี้ในพื้นที่จัดเก็บของเซิร์ฟเวอร์" }, { status: 404 });
  }

  try {
    const statusResponse = await fetch(`https://api.higgsfield.ai/requests/${requestId}/status`, {
      headers: { Authorization: `Key ${process.env.HIGGSFIELD_KEY_ID}:${process.env.HIGGSFIELD_KEY_SECRET}` },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
      cache: "no-store",
    });
    if (!statusResponse.ok) {
      await statusResponse.body?.cancel();
      return providerFailure("Higgsfield status", statusResponse.status);
    }

    const response = asRecord(await statusResponse.json());
    if (response.request_id !== requestId) {
      return Response.json({ error: "Higgsfield ส่งรหัสคำขอที่ไม่ตรงกัน" }, { status: 502 });
    }
    const allowedStatuses = ["queued", "in_progress", "completed", "failed", "nsfw", "canceled", "cancelled"];
    if (typeof response.status !== "string" || !allowedStatuses.includes(response.status)) {
      return Response.json({ error: "Higgsfield ส่งสถานะงานที่ไม่รู้จัก" }, { status: 502 });
    }
    const status = response.status === "cancelled" ? "canceled" : response.status;
    const payload = asRecord(response.payload);
    const video = asRecord(response.video ?? payload.video);
    const videos = response.videos ?? payload.videos;
    const firstVideo = Array.isArray(videos) ? asRecord(videos[0]).url : undefined;
    const videoUrl = video.url !== undefined ? video.url : firstVideo;
    if (videoUrl !== undefined) {
      if (typeof videoUrl !== "string") {
        return Response.json({ error: "Higgsfield ส่งลิงก์วิดีโอที่ไม่ถูกต้อง" }, { status: 502 });
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(videoUrl);
      } catch {
        return Response.json({ error: "Higgsfield ส่งลิงก์วิดีโอที่ไม่ถูกต้อง" }, { status: 502 });
      }
      if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password) {
        return Response.json({ error: "Higgsfield ส่งลิงก์วิดีโอที่ไม่ปลอดภัย" }, { status: 502 });
      }
    }

    job.status = status as typeof job.status;
    if (typeof videoUrl === "string") job.videoUrl = videoUrl;
    if (status === "completed" && !job.videoUrl) {
      return Response.json({ error: "Higgsfield marked the job complete but did not return a video URL" }, { status: 502 });
    }
    await saveJob(job);
    return Response.json({ requestId, status, ...(job.videoUrl ? { videoUrl: job.videoUrl } : {}) });
  } catch {
    return Response.json({ error: "ตรวจสอบสถานะ Higgsfield ไม่สำเร็จ" }, { status: 502 });
  }
}
