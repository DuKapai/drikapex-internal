"use client";

import { useEffect, useRef, useState } from "react";
import "./confirm-dialog.css";

export type ConfirmOptions = {
  title: string;
  message?: string;
  subject?: string;
  notes?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
};

type Pending = ConfirmOptions & { resolve: (accepted: boolean) => void };

let presenter: ((request: Pending) => void) | null = null;

// Falls back to the browser dialog when no ConfirmHost is mounted.
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (!presenter) {
    const text = [options.title, options.subject, options.message, ...(options.notes ?? [])].filter(Boolean).join("\n\n");
    return Promise.resolve(window.confirm(text));
  }
  const show = presenter;
  return new Promise((resolve) => show({ ...options, resolve }));
}

export function ConfirmHost() {
  const [request, setRequest] = useState<Pending | null>(null);
  const [closing, setClosing] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    presenter = (next) => {
      setRequest((current) => {
        current?.resolve(false);
        return next;
      });
      setClosing(false);
    };
    return () => { presenter = null; };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (request && dialog && !dialog.open) dialog.showModal();
  }, [request]);

  function finish(accepted: boolean) {
    if (!request || closing) return;
    setClosing(true);
    window.setTimeout(() => {
      dialogRef.current?.close();
      request.resolve(accepted);
      setRequest(null);
      setClosing(false);
    }, 140);
  }

  const danger = request?.tone === "danger";
  return <dialog ref={dialogRef} className={`confirm${closing ? " confirm--closing" : ""}`}
    aria-labelledby="confirm-title" onCancel={(event) => { event.preventDefault(); finish(false); }}
    onClick={(event) => { if (event.target === dialogRef.current) finish(false); }}>
    {request && <>
      <div className="confirm__heading">
        <span className={`confirm__icon${danger ? " confirm__icon--danger" : ""}`} aria-hidden="true">{danger ? "!" : "?"}</span>
        <div><span className="confirm__eyebrow">XÁC NHẬN THAO TÁC</span><h2 id="confirm-title">{request.title}</h2></div>
      </div>
      {request.message && <p className="confirm__message">{request.message}</p>}
      {request.subject && <div className="confirm__subject">{request.subject}</div>}
      {request.notes?.map((note) => <p className="confirm__note" key={note}>{note}</p>)}
      <div className="confirm__actions">
        <button type="button" className="button" onClick={() => finish(false)}>{request.cancelLabel ?? "Hủy"}</button>
        <button type="button" autoFocus className={`confirm__ok${danger ? " confirm__ok--danger" : ""}`}
          onClick={() => finish(true)}>{request.confirmLabel ?? "Xác nhận"}</button>
      </div>
    </>}
  </dialog>;
}
