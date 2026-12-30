import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export type JobStatus = "queued" | "in_progress" | "completed" | "failed" | "nsfw" | "canceled";

export interface VideoJob {
  requestId: string;
  title: string;
  narration: string;
  visualPrompt: string;
  audioContent: string;
  status: JobStatus;
  videoUrl?: string;
}

const jobsDirectory = path.join(process.cwd(), ".data", "jobs");
const requestIdPattern = /^[A-Za-z0-9_-]{1,200}$/;

function jobPath(requestId: string): string {
  if (!requestIdPattern.test(requestId)) throw new Error("Invalid request ID.");
  return path.join(jobsDirectory, `${requestId}.json`);
}

export function isValidRequestId(requestId: string): boolean {
  return requestIdPattern.test(requestId);
}

export async function saveJob(job: VideoJob): Promise<void> {
  await mkdir(jobsDirectory, { recursive: true, mode: 0o700 });
  const destination = jobPath(job.requestId);
  const temporary = path.join(jobsDirectory, `.job-${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(job), { encoding: "utf8", mode: 0o600, flag: "wx" });
  await rename(temporary, destination);
}

export async function loadJob(requestId: string): Promise<VideoJob> {
  return JSON.parse(await readFile(jobPath(requestId), "utf8")) as VideoJob;
}

export async function removeJob(requestId: string): Promise<void> {
  await rm(jobPath(requestId), { force: true });
}
