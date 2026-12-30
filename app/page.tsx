"use client";

import { FormEvent, useEffect, useState } from "react";

interface Generation {
  requestId: string;
  title: string;
  narration: string;
  visualPrompt: string;
  audioContent: string;
  status: string;
  videoUrl?: string;
}

interface ApiResponse {
  error?: string;
  generation?: Generation;
  requestId?: string;
  status?: string;
  videoUrl?: string;
}

export default function Home() {
  const [password, setPassword] = useState("");
  const [prompt, setPrompt] = useState("");
  const [generation, setGeneration] = useState<Generation | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [acceptedCharges, setAcceptedCharges] = useState(false);
  const [composedUrl, setComposedUrl] = useState("");
  const [pollAttempt, setPollAttempt] = useState(0);

  useEffect(() => {
    if (!generation || ["completed", "failed", "nsfw", "canceled"].includes(status)) return;

    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/status?requestId=${encodeURIComponent(generation.requestId)}`, {
          headers: { "x-app-password": password },
        });
        const result = await response.json() as ApiResponse;
        if (!response.ok) throw new Error(result.error ?? "Could not check the Higgsfield job.");
        if (!active) return;
        setStatus(result.status ?? "in_progress");
        setGeneration((current) => current
          ? { ...current, videoUrl: result.videoUrl ?? current.videoUrl }
          : current);
      } catch (caught) {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Could not check job status.");
          setPollAttempt((attempt) => attempt + 1);
        }
      }
    }, 5000);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [generation, password, pollAttempt, status]);

  useEffect(() => () => {
    if (composedUrl) URL.revokeObjectURL(composedUrl);
  }, [composedUrl]);

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setComposedUrl("");

    if (!acceptedCharges) {
      setError("โปรดยืนยันว่าการสร้างวิดีโอผ่าน Higgsfield อาจมีค่าใช้จ่าย");
      return;
    }

    setIsGenerating(true);
    setGeneration(null);
    setStatus("");
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-app-password": password },
        body: JSON.stringify({ prompt }),
      });
      const result = await response.json() as ApiResponse;
      if (!response.ok || !result.generation) throw new Error(result.error ?? "Generation could not be started.");
      setGeneration(result.generation);
      setStatus(result.generation.status);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Generation could not be started.");
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleCompose() {
    if (!generation) return;
    setError("");
    setIsComposing(true);
    try {
      const response = await fetch("/api/compose", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-app-password": password },
        body: JSON.stringify({ requestId: generation.requestId }),
      });
      if (!response.ok) {
        const result = await response.json() as ApiResponse;
        throw new Error(result.error ?? "Could not compose the MP4.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      setComposedUrl(url);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${generation.requestId}.mp4`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not compose the MP4.");
    } finally {
      setIsComposing(false);
    }
  }

  return (
    <main className="shell">
      <header className="hero">
        <p className="eyebrow">GEMINI · GOOGLE TTS · HIGGSFIELD</p>
        <h1>สร้างวิดีโอพร้อมเสียงบรรยาย</h1>
        <p className="intro">ให้ Gemini ร่างสคริปต์ สร้างเสียงภาษาไทยด้วย Google TTS แล้วใช้ Higgsfield สร้างภาพเคลื่อนไหวและรวมเป็น MP4</p>
      </header>

      <form className="panel form" onSubmit={handleGenerate}>
        <label htmlFor="app-password">รหัสผ่านแอป</label>
        <input
          id="app-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
        <label htmlFor="prompt">ไอเดียหรือหัวข้อวิดีโอ</label>
        <textarea
          id="prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="เช่น วิดีโอสั้นแนะนำการปลูกต้นไม้ในพื้นที่เล็ก ๆ"
          maxLength={2000}
          rows={5}
          required
        />
        <label className="check-row">
          <input
            type="checkbox"
            checked={acceptedCharges}
            onChange={(event) => setAcceptedCharges(event.target.checked)}
          />
          <span>เข้าใจว่าการสร้างวิดีโอด้วย Higgsfield อาจมีค่าใช้จ่าย</span>
        </label>
        <button className="primary" type="submit" disabled={isGenerating || !password || !prompt.trim()}>
          {isGenerating ? "กำลังเริ่มสร้าง..." : "สร้างสคริปต์ เสียง และวิดีโอ"}
        </button>
      </form>

      {error && <p className="error" role="alert">{error}</p>}

      {generation && (
        <section className="panel results" aria-live="polite">
          <div className="status-row">
            <h2>{generation.title}</h2>
            <span className="badge">{status || "กำลังส่งคำขอ"}</span>
          </div>
          <h3>สคริปต์เสียงบรรยาย</h3>
          <p className="script">{generation.narration}</p>
          <audio controls src={`data:audio/mp3;base64,${generation.audioContent}`} />
          <h3>พรอมป์ต์ภาพ</h3>
          <p className="visual-prompt">{generation.visualPrompt}</p>
          {status === "completed" && generation.videoUrl && (
            <>
              <video className="preview" controls src={generation.videoUrl} />
              <button className="primary" type="button" onClick={handleCompose} disabled={isComposing}>
                {isComposing ? "กำลังรวมเสียงและวิดีโอ..." : "รวมเสียงและดาวน์โหลด MP4"}
              </button>
            </>
          )}
          {status && !["completed", "failed", "nsfw", "canceled"].includes(status) && (
            <p className="muted">Higgsfield กำลังสร้างวิดีโอ หน้านี้จะตรวจสอบสถานะให้อัตโนมัติ</p>
          )}
          {["failed", "nsfw", "canceled"].includes(status) && (
            <p className="error">Higgsfield จบคำขอด้วยสถานะ {status} โปรดตรวจสอบประวัติคำขอและสิทธิ์โมเดลก่อนเริ่มใหม่</p>
          )}
          {composedUrl && <video className="preview" controls src={composedUrl} />}
        </section>
      )}
    </main>
  );
}
