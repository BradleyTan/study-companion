"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Quota } from "@/lib/limits/ai";
import { PHOTO_PROBLEM, preparePicture, uploadPicture, type PhotoProblem } from "@/lib/scan/browser";
import { nextRotation, type Rotation } from "@/lib/scan/image";
import { MAX_PHOTOS, PHOTO_NAME_MAX } from "@/lib/scan/limits";
import { defaultPhotoName, moveItem, trayPrimary } from "@/lib/scan/run";
import { finishPhotoUpload, pageUploadTarget, startPhotoUpload, type UploadTarget } from "@/server/actions/scan";
import { useSound } from "../sound-provider";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ProgressBar } from "../ui/progress-bar";
import { QuotaChip } from "../ui/quota-chip";
import { useMedia } from "../ui/use-media";

type Photo = {
  key: string;
  file: File;
  url: string;
  rotation: Rotation;
  problem: PhotoProblem | null;
  /** Upload result: "done", or "failed" ("This one didn't upload."). */
  upload: "done" | "failed" | null;
};

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
export const isImageFile = (f: File) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|hei[cf])$/i.test(f.name);

/**
 * "New notes from photos" (scan-reading.md 3): pick, order, turn and name photos, then upload
 * them as one source and open its scan page with reading started.
 */
export function PhotoTray({ subjectId, files, onClose, quota, supabase }: {
  subjectId: string;
  /** The photos that opened the tray (chosen, taken or dropped). */
  files: File[];
  onClose: () => void;
  quota: Quota;
  supabase: { url: string; key: string } | null;
}) {
  const { play } = useSound();
  const router = useRouter();
  const uid = useId();
  const coarse = useMedia("(pointer: coarse)");
  const [name, setName] = useState(() => defaultPhotoName(new Date()));
  const [nameError, setNameError] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [tooMany, setTooMany] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState("");
  const [upload, setUpload] = useState<{ sourceId: string; targets: Map<string, UploadTarget> } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const takeRef = useRef<HTMLInputElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());
  const added = useRef(false);

  async function add(list: File[]) {
    const room = MAX_PHOTOS - photos.length;
    const take = list.slice(0, Math.max(0, room));
    setTooMany(list.length > take.length);
    const fresh: Photo[] = take.map((file) => ({ key: crypto.randomUUID(), file, url: URL.createObjectURL(file), rotation: 0, problem: null, upload: null }));
    setPhotos((p) => [...p, ...fresh]);
    // Check each photo opens (the problem shows on its row before anything uploads).
    for (const ph of fresh) {
      const out = await preparePicture(ph.file, 0);
      if ("problem" in out) {
        play("boop");
        setPhotos((p) => p.map((x) => (x.key === ph.key ? { ...x, problem: out.problem } : x)));
      }
    }
  }

  useEffect(() => {
    if (added.current) return;
    added.current = true;
    void add(files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Object URLs are freed when the tray closes.
  const urls = useRef<string[]>([]);
  useEffect(() => { urls.current = photos.map((p) => p.url); }, [photos]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const good = photos.filter((p) => !p.problem);
  const primary = trayPrimary(good.length, quota.left);
  const failed = photos.filter((p) => p.upload === "failed");
  const locked = busy !== null;

  const move = (i: number, dir: -1 | 1, which: "up" | "down") => {
    const key = photos[i].key;
    const next = moveItem(photos, i, dir);
    setPhotos(next);
    const at = next.findIndex((p) => p.key === key);
    setLive(`Page moved to ${at + 1} of ${next.length}.`);
    requestAnimationFrame(() => {
      const same = buttons.current.get(`${key}-${which}`);
      const other = buttons.current.get(`${key}-${which === "up" ? "down" : "up"}`);
      (same && !same.disabled ? same : other)?.focus();
    });
  };

  async function uploadAll() {
    setError(null);
    if (!name.trim()) {
      setNameError("Give your notes a name.");
      play("boop");
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    const list = good;
    if (!list.length) return;
    setBusy({ done: 0, total: list.length });
    setLive(`Uploading ${list.length} photo${list.length === 1 ? "" : "s"}.`);

    // Turned, scaled and re-saved as JPEG (drops camera metadata), in the order shown.
    const blobs: Blob[] = [];
    for (const p of list) {
      const out = await preparePicture(p.file, p.rotation);
      if ("problem" in out) {
        setPhotos((all) => all.map((x) => (x.key === p.key ? { ...x, problem: out.problem } : x)));
        setBusy(null);
        play("boop");
        return;
      }
      blobs.push(out.blob);
    }

    let current = upload;
    if (!current) {
      const started = await startPhotoUpload({ subjectId, name: name.trim(), photos: blobs.map((b) => b.size) }).catch(() => null);
      if (!started || !started.ok) {
        setBusy(null);
        setError(started ? started.error : "The upload stopped. Check your connection and try again.");
        play("boop");
        return;
      }
      current = { sourceId: started.sourceId, targets: new Map(list.map((p, i) => [p.key, started.targets[i]])) };
      setUpload(current);
    }

    let done = 0;
    let anyFailed = false;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.upload === "done") { done++; continue; }
      let target = current.targets.get(p.key)!;
      if (p.upload === "failed") {
        // A fresh one-path upload for a retry.
        const t = await pageUploadTarget({ sourceId: current.sourceId, page: target.page }).catch(() => null);
        if (t?.ok) target = t.target;
      }
      const ok = await uploadPicture(current.sourceId, target, blobs[i], supabase);
      if (ok) current.targets.set(p.key, target);
      anyFailed ||= !ok;
      setPhotos((all) => all.map((x) => (x.key === p.key ? { ...x, upload: ok ? "done" : "failed" } : x)));
      if (ok) done++;
      setBusy({ done, total: list.length });
    }
    if (anyFailed) {
      setBusy(null);
      setError(typeof navigator !== "undefined" && !navigator.onLine ? "The upload stopped. Check your connection and try again." : null);
      play("boop");
      return;
    }
    const finished = await finishPhotoUpload({ sourceId: current.sourceId }).catch(() => null);
    if (!finished || !finished.ok) {
      setBusy(null);
      setError(finished ? finished.error : "The upload stopped. Check your connection and try again.");
      play("boop");
      return;
    }
    if (finished.missing.length) {
      const missing = new Set(finished.missing);
      setPhotos((all) => all.map((x) => (missing.has(current.targets.get(x.key)?.page ?? -1) ? { ...x, upload: "failed" } : x)));
      setBusy(null);
      play("boop");
      return;
    }
    onClose();
    router.push(`/subjects/${subjectId}/sources/${current.sourceId}${primary.reads > 0 ? "?start=1" : ""}`);
  }

  const cancel = () => {
    if (photos.length && !leaving && !upload) { setLeaving(true); return; }
    onClose();
  };

  return (
    <Dialog open onClose={() => { if (!locked) onClose(); }} title="New notes from photos">
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); void uploadAll(); }}>
        <div className="field">
          <label htmlFor={`${uid}-name`}>Name</label>
          <input
            ref={nameRef} id={`${uid}-name`} className="input" required maxLength={PHOTO_NAME_MAX} value={name} disabled={locked || !!upload}
            aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? `${uid}-name-err` : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          {nameError && <p id={`${uid}-name-err`} role="alert" className="error-text w-fit">{nameError}</p>}
        </div>
        <p className="hint">Pages are read in this order. Turn any that are sideways.</p>
        <ol className="flex flex-col gap-3" aria-label="Pages">
          {photos.map((p, i) => (
            <li key={p.key} className={`flex flex-col gap-2 ${p.problem ? "shake" : ""}`}>
              <div className="flex items-center gap-2">
                <div className="tray-thumb">
                  {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable asset */}
                  <img src={p.url} alt={`Page ${i + 1}`} style={{ rotate: `${p.rotation}deg` }} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-bold">Page {i + 1}</p>
                  <p className="hint truncate">{p.file.name}</p>
                </div>
                <div className="flex flex-none gap-1">
                  <button ref={(el) => { buttons.current.set(`${p.key}-up`, el); }} type="button" className="btn btn-sm icon-btn min-h-11" disabled={locked || i === 0 || !!upload}
                    aria-label={`Move page ${i + 1} earlier`} onClick={() => { play("click"); move(i, -1, "up"); }}><span aria-hidden="true">↑</span></button>
                  <button ref={(el) => { buttons.current.set(`${p.key}-down`, el); }} type="button" className="btn btn-sm icon-btn min-h-11" disabled={locked || i === photos.length - 1 || !!upload}
                    aria-label={`Move page ${i + 1} later`} onClick={() => { play("click"); move(i, 1, "down"); }}><span aria-hidden="true">↓</span></button>
                  <button type="button" className="btn btn-sm icon-btn min-h-11" disabled={locked || !!upload} aria-label={`Turn page ${i + 1}`}
                    onClick={() => { play("click"); setPhotos((all) => all.map((x) => (x.key === p.key ? { ...x, rotation: nextRotation(x.rotation) } : x))); }}><span aria-hidden="true">⟳</span></button>
                  <button type="button" className="btn btn-sm icon-btn min-h-11" disabled={locked || !!upload} aria-label={`Remove page ${i + 1}`}
                    onClick={() => { play("click"); setPhotos((all) => all.filter((x) => x.key !== p.key)); setTooMany(false); }}><span aria-hidden="true">×</span></button>
                </div>
              </div>
              {p.problem && <p role="alert" className="error-text w-fit">{PHOTO_PROBLEM[p.problem]}</p>}
              {p.upload === "failed" && <p role="alert" className="error-text w-fit">This one didn&apos;t upload.</p>}
            </li>
          ))}
        </ol>
        <p className="sr-only" aria-live="polite">{live}</p>
        {tooMany && <p className="hint" role="status">Up to 20 pages per set of notes. Start a new set for the rest.</p>}
        {!upload && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={locked || photos.length >= MAX_PHOTOS} onClick={() => addRef.current?.click()}>+ Add more photos</Button>
            {coarse && <Button size="sm" disabled={locked || photos.length >= MAX_PHOTOS} onClick={() => takeRef.current?.click()}><span aria-hidden="true">📷</span> Take a photo</Button>}
            <input ref={addRef} type="file" accept={IMAGE_ACCEPT} multiple className="sr-only" tabIndex={-1} aria-hidden="true"
              onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <input ref={takeRef} type="file" accept={IMAGE_ACCEPT} capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true"
              onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <QuotaChip quota={quota} />
          <span className="hint">Each page we read uses one.</span>
        </div>
        {busy && (
          <div className="flex flex-col gap-1">
            <ProgressBar value={busy.total ? busy.done / busy.total : 0} />
            <p className="hint">Uploading {Math.min(busy.done + 1, busy.total)} of {busy.total}…</p>
          </div>
        )}
        {error && <p role="alert" className="error-text w-fit">{error}</p>}
        {primary.hint && !failed.length && <p className="hint">{primary.hint}</p>}
        {leaving ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto font-bold">Leave without uploading?</span>
            <Button size="sm" variant="ghost" onClick={() => setLeaving(false)}>Stay</Button>
            <Button size="sm" onClick={onClose}>Leave</Button>
          </div>
        ) : (
          <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 bg-card py-1">
            <Button variant="ghost" disabled={locked} onClick={cancel}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={locked || good.length === 0}>{failed.length ? "Try again" : primary.label}</Button>
          </div>
        )}
      </form>
    </Dialog>
  );
}
